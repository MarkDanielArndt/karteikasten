// Reine Logik ohne Browser-Abhängigkeiten: Fächer, Ziehung, Themen, Zusammenführen.

export const FAECHER = [1, 2, 3, 4, 5, 6];
export const MAX_FACH = 6;
const RUECKSCHRITT = 2;

// Fach 1 kommt pro Karte 32-mal so oft wie Fach 6. Neue Karten haben keinen Sonderstatus.
export const gewicht = (fach) => 2 ** (MAX_FACH - fach);

export const nachAntwort = (fach, richtig) =>
  richtig ? Math.min(MAX_FACH, fach + 1) : Math.max(1, fach - RUECKSCHRITT);

export const neueId = () => {
  const zeichen = 'abcdefghijkmnpqrstuvwxyz23456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => zeichen[b % 32]).join('');
};

// Zeitstempel, der immer nach dem vorherigen liegt, auch wenn die Uhr verstellt wurde.
export const stempel = (vorher) => {
  const jetzt = Date.now();
  const alt = vorher ? Date.parse(vorher) : 0;
  return new Date(Math.max(jetzt, (alt || 0) + 1)).toISOString();
};

/* ---------- Abfragen (Karte + Richtung) ---------- */

export const schluessel = (id, richtung) => `${id}:${richtung}`;

export const fachVon = (stand, key) => {
  const f = stand[key]?.fach;
  return Number.isInteger(f) && f >= 1 && f <= MAX_FACH ? f : 1;
};

export function abfragen(karten) {
  const liste = [];
  for (const k of Object.values(karten)) {
    if (k.geloescht) continue;
    liste.push({ key: schluessel(k.id, 'v'), id: k.id, richtung: 'v', karte: k });
    if (k.beidseitig) liste.push({ key: schluessel(k.id, 'r'), id: k.id, richtung: 'r', karte: k });
  }
  return liste;
}

export function auswahl(karten, stand, filter) {
  const faecher = filter.faecher?.length ? new Set(filter.faecher) : null;
  return abfragen(karten).filter(
    (a) => passtThema(a.karte.tags, filter.themen || {}) && (!faecher || faecher.has(fachVon(stand, a.key)))
  );
}

// Karten ab Fach 2 pausieren nach einer Antwort, bis PAUSE andere Antworten gefallen sind.
// Das ergibt sich aus den gespeicherten Zeiten und gilt deshalb auch nach Beenden und auf anderen Geräten.
export const PAUSE = 50;
export function pausierte(pool, stand) {
  const letzte = Object.keys(stand).filter((k) => stand[k].zeit)
    .sort((a, b) => (stand[a].zeit < stand[b].zeit ? 1 : -1)).slice(0, PAUSE);
  const imPool = new Set(pool.map((a) => a.key));
  // Erst auf das halbe Thema kürzen, dann nach Fach filtern: sonst kommen Karten in kleinen Themen nie aus der Pause.
  return new Set(letzte.filter((k) => imPool.has(k)).slice(0, Math.floor(pool.length / 2)).filter((k) => fachVon(stand, k) > 1));
}

// Gewichtete Zufallsziehung. Zuletzt gezeigte und pausierte Karten setzen aus.
export function ziehe(pool, stand, zuletzt = [], zufall = Math.random) {
  if (!pool.length) return null;
  const sperre = Math.min(6, Math.floor(pool.length / 2));
  const gesperrt = new Set(sperre ? zuletzt.slice(-sperre) : []);
  const pause = pausierte(pool, stand);
  const frei = pool.filter((a) => !gesperrt.has(a.key));
  let kandidaten = frei.filter((a) => !pause.has(a.key));
  if (!kandidaten.length) kandidaten = frei.length ? frei : pool;
  const summe = kandidaten.reduce((s, a) => s + gewicht(fachVon(stand, a.key)), 0);
  let r = zufall() * summe;
  for (const a of kandidaten) {
    r -= gewicht(fachVon(stand, a.key));
    if (r < 0) return a;
  }
  return kandidaten[kandidaten.length - 1];
}

/* ---------- Themen ("Geografie/Hauptstädte") ---------- */

export const themaPfad = (text) =>
  String(text).split(/[/>]/).map((t) => t.trim().replace(/\s+/g, ' ')).filter(Boolean).join('/');

const vorfahren = (pfad) => {
  const teile = pfad.split('/');
  return teile.map((_, i) => teile.slice(0, i + 1).join('/'));
};

// Die genaueste Angabe gewinnt: "Geografie: nur" plus "Geografie/Hauptstädte: ohne".
export function zustand(pfad, themen) {
  let z = null;
  for (const p of vorfahren(pfad)) if (themen[p]) z = themen[p];
  return z;
}

export function passtThema(tags = [], themen) {
  const gewaehlt = Object.values(themen);
  if (!gewaehlt.length) return true;
  const z = tags.map((t) => zustand(t, themen));
  if (z.includes('ohne')) return false;
  return gewaehlt.includes('nur') ? z.includes('nur') : true;
}

// Alle Themen samt Oberthemen, mit Kartenzahl, in Baumreihenfolge.
export function themenListe(karten) {
  const zahl = new Map();
  for (const k of Object.values(karten)) {
    if (k.geloescht) continue;
    const eigene = new Set((k.tags || []).flatMap(vorfahren));
    for (const p of eigene) zahl.set(p, (zahl.get(p) || 0) + 1);
  }
  const vergleich = (a, b) => {
    const x = a.split('/'), y = b.split('/');
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
      const c = x[i].localeCompare(y[i], 'de');
      if (c) return c;
    }
    return x.length - y.length;
  };
  return [...zahl.keys()].sort(vergleich).map((pfad) => ({
    pfad, name: pfad.split('/').pop(), tiefe: pfad.split('/').length - 1, zahl: zahl.get(pfad),
  }));
}

export function themenText(themen) {
  const name = (p) => p.split('/').pop();
  const nur = Object.keys(themen).filter((p) => themen[p] === 'nur').map(name);
  const ohne = Object.keys(themen).filter((p) => themen[p] === 'ohne').map(name);
  if (!nur.length && !ohne.length) return 'Alle Themen';
  return [nur.length ? nur.join(', ') : 'Alles', ohne.length ? `ohne ${ohne.join(', ')}` : ''].filter(Boolean).join(' ');
}

/* ---------- Mehrere Karten auf einmal ---------- */

export function zeilenLesen(text) {
  const karten = [], fehler = [];
  text.split(/\r?\n/).forEach((zeile, i) => {
    if (!zeile.trim()) return;
    const m = zeile.match(/^(.*?)(?:\t|;|\s=\s)(.*)$/);
    const v = m?.[1].trim(), h = m?.[2].trim();
    if (v && h) karten.push({ vorne: v, hinten: h });
    else fehler.push(i + 1);
  });
  return { karten, fehler };
}

const seiteKey = (s) => `${(s?.text || '').trim().toLowerCase()}|${s?.bild || ''}`;
export const inhaltKey = (k) => `${seiteKey(k.vorne)}||${seiteKey(k.hinten)}`;

/* ---------- Zusammenführen: pro Karte und pro Abfrage gewinnt die neueste Änderung ---------- */

const neuer = (a, b, zeit) => {
  if (!a) return b;
  if (!b) return a;
  const ta = a[zeit] || '', tb = b[zeit] || '';
  if (ta !== tb) return ta > tb ? a : b;
  return JSON.stringify(a) >= JSON.stringify(b) ? a : b;
};

export function mische(a, b, zeit) {
  const aus = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) aus[k] = neuer(a[k], b[k], zeit);
  return aus;
}
export const mischeKarten = (a, b) => mische(a, b, 'geaendert');
export const mischeStand = (a, b) => mische(a, b, 'zeit');

/* ---------- Dateiformat: eine Karte pro Zeile, damit der Verlauf auf GitHub lesbar bleibt ---------- */

export function schreibeKarten(karten) {
  const liste = Object.values(karten).sort(
    (a, b) => (a.erstellt || '').localeCompare(b.erstellt || '') || (a.id < b.id ? -1 : 1)
  );
  return `{"version":1,"karten":[\n${liste.map((k) => JSON.stringify(k)).join(',\n')}\n]}\n`;
}
export function leseKarten(text) {
  const daten = JSON.parse(text);
  if (!Array.isArray(daten.karten)) throw new Error('karten.json hat ein unbekanntes Format');
  const aus = {};
  for (const k of daten.karten) if (k && k.id) aus[k.id] = neuer(aus[k.id], k, 'geaendert');
  return aus;
}
export function schreibeStand(stand) {
  const zeilen = Object.keys(stand).sort().map((k) => `${JSON.stringify(k)}:${JSON.stringify(stand[k])}`);
  return `{"version":1,"stand":{\n${zeilen.join(',\n')}\n}}\n`;
}
export function leseStand(text) {
  const daten = JSON.parse(text);
  if (!daten.stand || typeof daten.stand !== 'object') throw new Error('lernstand.json hat ein unbekanntes Format');
  return daten.stand;
}
