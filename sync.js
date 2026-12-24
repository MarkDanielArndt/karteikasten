// Abgleich mit dem privaten GitHub-Repo. Grundregeln:
// 1. Erst holen, dann zusammenführen, dann hochladen. Nie den Server-Stand überschreiben.
// 2. Alles landet in einem einzigen Commit. Kommt etwas dazwischen, beginnt der Abgleich von vorn.
// 3. Ist eine Datei auf dem Server unlesbar, wird abgebrochen statt etwas zu ersetzen.
import { leseKarten, schreibeKarten, leseStand, schreibeStand } from './core.js';
import * as store from './store.js';

const API = 'https://api.github.com';
export const F_KARTEN = 'karten.json';
export const F_STAND = 'lernstand.json';

export class SyncFehler extends Error {
  constructor(text, art = 'fehler') { super(text); this.art = art; }
}

async function api(konto, pfad, { method = 'GET', body, roh = false, ok = [] } = {}) {
  let res;
  try {
    res = await fetch(`${API}/repos/${konto.repo}${pfad}`, {
      method, cache: 'no-store',
      headers: {
        Accept: roh ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
        Authorization: `Bearer ${konto.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new SyncFehler('Keine Verbindung. Alles ist auf dem Gerät gespeichert und wird später abgeglichen.', 'offline');
  }
  if (res.ok) return roh ? res : res.json();
  if (ok.includes(res.status)) return { status: res.status };
  if (res.status === 401) throw new SyncFehler('GitHub akzeptiert den Schlüssel nicht mehr. Erstelle einen neuen und trage ihn unter Sichern ein.', 'schluessel');
  if ((res.status === 403 || res.status === 429) && (res.headers.get('x-ratelimit-remaining') === '0' || res.headers.get('retry-after'))) {
    throw new SyncFehler('GitHub bremst gerade. Der Abgleich läuft später weiter.', 'spaeter');
  }
  if (res.status === 403) throw new SyncFehler('Der Schlüssel darf nicht schreiben. Er braucht die Berechtigung Contents: Read and write.', 'schluessel');
  if (res.status === 404) throw new SyncFehler('Repo nicht gefunden. Prüfe den Namen und ob der Schlüssel für dieses Repo gilt.', 'schluessel');
  throw new SyncFehler(`GitHub meldet Fehler ${res.status}. Deine Daten auf dem Gerät sind sicher.`, 'spaeter');
}

const base64 = async (blob) => {
  const b = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};
const TYP = { svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
const typVon = (p) => TYP[p.split('.').pop().toLowerCase()] || 'application/octet-stream';

export async function pruefe(konto) {
  const r = await api(konto, '');
  if (!r.private) throw new SyncFehler('Dieses Repo ist öffentlich. Deine Karten sollen privat bleiben, also wähle ein privates Repo.', 'schluessel');
  return r.default_branch;
}

async function parallel(liste, n, fn) {
  const rest = [...liste];
  await Promise.all(Array.from({ length: Math.min(n, rest.length) }, async () => {
    while (rest.length) await fn(rest.shift());
  }));
}

// zugriff.lies() -> { karten, stand } · zugriff.aufnehmen({ karten, stand }) führt zusammen und speichert
export async function abgleich(konto, zugriff) {
  const zweig = await pruefe(konto);
  for (let versuch = 0; versuch < 6; versuch++) {
    const ref = await api(konto, `/git/ref/heads/${zweig}`, { ok: [404, 409] });
    if (ref.status) { // Repo ist noch ganz leer
      await api(konto, '/contents/README.md', { method: 'PUT', ok: [409, 422], body: {
        message: 'Karteikasten angelegt', content: await base64(new Blob(['# Karteikasten: Daten\n\nKarten, Lernstand und Bilder. Bitte privat lassen.\n'])),
      } });
      continue;
    }
    const kopf = ref.object.sha;
    const commit = await api(konto, `/git/commits/${kopf}`);
    const baum = await api(konto, `/git/trees/${commit.tree.sha}?recursive=1`);
    const dateien = new Map(baum.tree.filter((e) => e.type === 'blob').map((e) => [e.path, e.sha]));

    const holText = async (p) => dateien.has(p) ? (await api(konto, `/git/blobs/${dateien.get(p)}`, { roh: true })).text() : null;
    const [tKarten, tStand] = await Promise.all([holText(F_KARTEN), holText(F_STAND)]);
    let fern;
    try {
      fern = { karten: tKarten ? leseKarten(tKarten) : {}, stand: tStand ? leseStand(tStand) : {} };
    } catch (e) {
      throw new SyncFehler(`Eine Datei auf GitHub ist beschädigt (${e.message}). Es wurde nichts überschrieben.`, 'fehler');
    }
    await zugriff.aufnehmen(fern);

    const jetzt = zugriff.lies();
    const neuKarten = schreibeKarten(jetzt.karten), neuStand = schreibeStand(jetzt.stand);
    const eintraege = [];
    if (neuKarten !== schreibeKarten(fern.karten)) eintraege.push({ path: F_KARTEN, content: neuKarten });
    if (neuStand !== schreibeStand(fern.stand)) eintraege.push({ path: F_STAND, content: neuStand });

    const gebraucht = new Set(Object.values(jetzt.karten).filter((k) => !k.geloescht).flatMap((k) => [k.vorne?.bild, k.hinten?.bild]).filter(Boolean));
    const holen = [], hochgeladen = [];
    for (const p of gebraucht) {
      const lokal = await store.bild(p);
      const sha = dateien.get(p);
      if (!lokal && sha) holen.push(p);
      else if (lokal && !sha) {
        const b = await api(konto, '/git/blobs', { method: 'POST', body: { content: await base64(lokal.blob), encoding: 'base64' } });
        eintraege.push({ path: p, sha: b.sha });
        hochgeladen.push([p, { blob: lokal.blob, sha: b.sha }]);
      } else if (lokal && lokal.sha !== sha) {
        if (lokal.sha) holen.push(p); else await store.bildSchreib(p, { blob: lokal.blob, sha });
      }
    }

    if (eintraege.length) {
      const neuBaum = await api(konto, '/git/trees', { method: 'POST', body: {
        base_tree: commit.tree.sha, tree: eintraege.map((e) => ({ mode: '100644', type: 'blob', ...e })),
      } });
      const neuCommit = await api(konto, '/git/commits', { method: 'POST', body: {
        message: eintraege.some((e) => e.path !== F_STAND) ? 'Karten und Lernstand' : 'Lernstand', tree: neuBaum.sha, parents: [kopf],
      } });
      const gesetzt = await api(konto, `/git/refs/heads/${zweig}`, { method: 'PATCH', ok: [409, 422], body: { sha: neuCommit.sha, force: false } });
      if (gesetzt.status) { // jemand war schneller: neu holen und zusammenführen
        await new Promise((r) => setTimeout(r, 300 * (versuch + 1)));
        continue;
      }
      for (const [p, e] of hochgeladen) await store.bildSchreib(p, e);
    }

    await parallel(holen, 6, async (p) => {
      const sha = dateien.get(p);
      const roh = await (await api(konto, `/git/blobs/${sha}`, { roh: true })).arrayBuffer();
      await store.bildSchreib(p, { blob: new Blob([roh], { type: typVon(p) }), sha });
      zugriff.bildDa?.(p);
    });
    return { karten: neuKarten, stand: neuStand };
  }
  throw new SyncFehler('Der Stand auf GitHub ändert sich gerade ständig. Der Abgleich läuft später weiter.', 'spaeter');
}
