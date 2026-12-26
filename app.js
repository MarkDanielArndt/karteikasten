import * as K from './core.js';
import * as store from './store.js';
import { abgleich, pruefe, SyncFehler } from './sync.js';

const FASSUNG = 10; // gleiche Zahl wie VERSION in sw.js

/* ---------- Zustand ---------- */

let karten = {};
let stand = {};
let filter = { themen: {}, faecher: [] };
let konto = null;                 // { repo, token }
let gesichert = { karten: '', stand: '', zeit: null }; // letzter Stand, der auf GitHub liegt
let ansicht = { name: 'lernen' };
let runde = null;
let syncLaeuft = false, syncNochmal = false, syncProblem = null, syncTimer = 0, letzterVersuch = 0;
let suche = '', listeFach = 0, listeMax = 80;
let letzteTags = [], letzteBeidseitig = false;
let offeneThemen = null;

const app = document.getElementById('app');
const meldungEl = document.getElementById('meldung');

/* ---------- Kleine Helfer ---------- */

function h(tag, props, ...kinder) {
  const el = tag instanceof Element ? tag : document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') for (const [n, w] of Object.entries(v)) el.style.setProperty(n, w);
    else if (k in el && !['list', 'type', 'for', 'role'].includes(k) && !k.startsWith('aria')) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kinder.flat(Infinity).filter((x) => x != null && x !== false));
  return el;
}
const ICONS = {
  lernen: 'M4 9h16v11H4zM6 9V6h12v3M8 6V3h8v3',
  karten: 'M4 6h16M4 12h16M4 18h10',
  neu: 'M12 5v14M5 12h14',
  sichern: 'M20 11a8 8 0 0 0-14.3-4L3 10M3 5v5h5M4 13a8 8 0 0 0 14.3 4L21 14M21 19v-5h-5',
  zu: 'M6 6l12 12M18 6L6 18',
  zurueck: 'M9 7L4 12l5 5M4 12h11a5 5 0 0 1 0 10h-2',
  loeschen: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
  bild: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15.5 9.5h.01',
  pfeil: 'M6 9l6 6 6-6',
};
function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  s.classList.add('icon');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', ICONS[name]);
  s.append(p);
  return s;
}
let meldungTimer = 0;
function melde(text, aktion, tun) {
  clearTimeout(meldungTimer);
  const weg = () => meldungEl.replaceChildren();
  meldungEl.replaceChildren(h('div', { class: 'meldung' }, h('span', null, text),
    aktion && h('button', { type: 'button', onclick: () => { weg(); tun(); } }, aktion)));
  meldungTimer = setTimeout(weg, aktion ? 7000 : 4000);
}
const zahl = (n, eins, viele) => `${n} ${n === 1 ? eins : viele}`;
const FACHNAME = (n) => `Fach ${n}`;
const lebende = () => Object.values(karten).filter((k) => !k.geloescht);

/* ---------- Bilder ---------- */

const bildUrls = new Map();
async function bildUrl(pfad) {
  if (bildUrls.has(pfad)) return bildUrls.get(pfad);
  const e = await store.bild(pfad);
  if (!e) return null;
  const url = URL.createObjectURL(e.blob);
  bildUrls.set(pfad, url);
  return url;
}
function bildEl(pfad, alt = '') {
  const img = h('img', { alt, class: 'kartenbild', 'data-pfad': pfad, draggable: false });
  bildUrl(pfad).then((u) => { if (u) img.src = u; else img.classList.add('fehlt'); });
  return img;
}
function bildDa(pfad) {
  document.querySelectorAll('img.fehlt').forEach(async (img) => {
    if (img.getAttribute('data-pfad') === pfad) { img.src = await bildUrl(pfad); img.classList.remove('fehlt'); }
  });
}
// Verkleinert Fotos, damit sie wenig Platz brauchen. SVG und kleine Dateien bleiben, wie sie sind.
async function bildAufnehmen(datei) {
  let blob = datei, endung = { 'image/png': 'png', 'image/svg+xml': 'svg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/jpeg': 'jpg' }[datei.type];
  if (!endung || (endung !== 'svg' && datei.size > 150_000)) {
    const bmp = await createImageBitmap(datei);
    const f = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
    const c = h('canvas', { width: Math.round(bmp.width * f), height: Math.round(bmp.height * f) });
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    blob = await new Promise((ok) => c.toBlob(ok, 'image/webp', 0.85));
    if (!blob) throw new Error('Umwandeln fehlgeschlagen');
    endung = blob.type === 'image/webp' ? 'webp' : 'png';
  }
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
  const pfad = `bilder/${[...hash.slice(0, 10)].map((b) => b.toString(16).padStart(2, '0')).join('')}.${endung}`;
  if (!(await store.bild(pfad))) await store.bildSchreib(pfad, { blob });
  return pfad;
}

/* ---------- Speichern ---------- */

let speicherWarnung = false;
const speicherFehler = () => {
  if (speicherWarnung) return;
  speicherWarnung = true;
  melde('Das Gerät konnte nicht speichern. Prüfe, ob noch Speicherplatz frei ist.');
};
async function speicherKarten() {
  try { const g = await store.schreibKarten(karten); karten = K.mischeKarten(karten, g); } catch { speicherFehler(); }
  syncBald();
}
async function speicherStand() {
  try { const g = await store.schreibStand(stand); stand = K.mischeStand(stand, g); } catch { speicherFehler(); }
  syncBald();
}
function setzeFach(key, werte) {
  stand[key] = { ...werte, zeit: K.stempel(stand[key]?.zeit) };
}
function karteSpeichern(k) {
  const alt = karten[k.id];
  const neu = { ...k, erstellt: alt?.erstellt || new Date().toISOString(), geaendert: K.stempel(alt?.geaendert) };
  karten[k.id] = neu;
  return neu;
}

/* ---------- Abgleich mit GitHub ---------- */

const ungesichert = () => K.schreibeKarten(karten) !== gesichert.karten || K.schreibeStand(stand) !== gesichert.stand;

function syncBald(ms = 8000) {
  statusZeigen();
  if (!konto) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => sync(), ms);
}
async function sync({ laut = false } = {}) {
  if (!konto) return;
  if (syncLaeuft) { syncNochmal = true; return; }
  clearTimeout(syncTimer);
  syncLaeuft = true; letzterVersuch = Date.now();
  statusZeigen();
  const vorher = K.schreibeKarten(karten);
  try {
    const ergebnis = await abgleich(konto, {
      lies: () => ({ karten, stand }),
      aufnehmen: async (fern) => {
        karten = K.mischeKarten(karten, fern.karten);
        stand = K.mischeStand(stand, fern.stand);
        const [k, s] = await Promise.all([store.schreibKarten(karten), store.schreibStand(stand)]);
        karten = K.mischeKarten(karten, k);
        stand = K.mischeStand(stand, s);
      },
      bildDa,
    });
    gesichert = { ...ergebnis, zeit: new Date().toISOString() };
    await store.schreib('gesichert', gesichert);
    syncProblem = null;
    if (laut) melde('Alles gesichert.');
  } catch (e) {
    syncProblem = e instanceof SyncFehler ? { text: e.message, art: e.art } : { text: 'Der Abgleich hat nicht geklappt. Deine Daten auf dem Gerät sind sicher.', art: 'fehler' };
    if (!(e instanceof SyncFehler)) console.error(e);
    if (laut) melde(syncProblem.text);
  }
  syncLaeuft = false;
  if (syncNochmal) { syncNochmal = false; syncBald(1500); }
  else if (syncProblem?.art === 'spaeter') syncBald(60_000);
  const neueKarten = vorher !== K.schreibeKarten(karten);
  if (ansicht.name === 'lernen' || ansicht.name === 'sichern' || (ansicht.name === 'karten' && neueKarten)
    || (ansicht.name === 'ueben' && neueKarten && !runde?.offen)) zeichne();
  else statusZeigen();
}
function statusText() {
  if (store.fluechtig) return ['Vorschau, nichts wird gespeichert', 'warn'];
  if (!konto) return ['Nur auf diesem Gerät', 'warn'];
  if (syncLaeuft) return ['Gleicht ab', 'ruhig'];
  if (syncProblem && syncProblem.art !== 'offline' && syncProblem.art !== 'spaeter') return ['Abgleich gestoppt', 'fehler'];
  if (ungesichert()) return [navigator.onLine ? 'Wird gleich gesichert' : 'Offline, wird später gesichert', 'ruhig'];
  return ['Gesichert', 'gut'];
}
function statusZeigen() {
  const el = document.getElementById('status');
  if (!el) return;
  const [text, art] = statusText();
  el.className = `status ${art}`;
  el.querySelector('span').textContent = text;
}

/* ---------- Navigation ---------- */

function gehe(neu, { ersetzen = false } = {}) {
  ansicht = neu;
  try { history[ersetzen ? 'replaceState' : 'pushState'](neu, ''); } catch { /* Vorschau ohne Verlauf */ }
  zeichne();
  scrollTo(0, 0);
}
addEventListener('popstate', (e) => {
  document.querySelector('dialog[open]')?.close();
  if (ansicht.name === 'ueben') rundeEnde();
  ansicht = e.state || { name: 'lernen' };
  if (ansicht.name === 'ueben' && !runde) ansicht = { name: 'lernen' };
  zeichne();
});
const zurueck = () => { if (history.state && history.length > 1 && !store.fluechtig) history.back(); else gehe({ name: 'lernen' }, { ersetzen: true }); };

function rahmen(titel, ...inhalt) {
  const reiter = (name, text) => h('button', {
    type: 'button', class: 'reiter', 'aria-current': ansicht.name === name ? 'page' : null,
    onclick: () => { if (ansicht.name !== name) gehe({ name }); },
  }, icon(name), h('span', null, text));
  return [
    h('header', { class: 'kopf' }, h('h1', null, titel),
      h('button', { id: 'status', class: 'status', type: 'button', onclick: () => gehe({ name: 'sichern' }) }, h('span'))),
    h('main', null, inhalt),
    h('nav', { class: 'leiste', 'aria-label': 'Hauptmenü' },
      reiter('lernen', 'Lernen'), reiter('karten', 'Karten'), reiter('neu', 'Neu'), reiter('sichern', 'Sichern')),
  ];
}

function zeichne() {
  const seiten = { lernen: seiteLernen, karten: seiteKarten, neu: seiteNeu, karte: seiteKarte, sichern: seiteSichern, ueben: seiteUeben };
  document.body.dataset.ansicht = ansicht.name;
  app.replaceChildren(...[seiten[ansicht.name]()].flat());
  statusZeigen();
  vielleichtNeuLaden();
}

/* ---------- Lernen: der Kasten ---------- */

function filterSpeichern() { store.schreib('filter', filter).catch(() => {}); }

function seiteLernen() {
  if (!lebende().length) {
    return rahmen('Karteikasten', h('section', { class: 'leer' },
      h('h2', null, 'Dein Kasten ist noch leer'),
      h('p', null, 'Leg die erste Karte an. Sie startet in Fach 1.'),
      h('button', { type: 'button', class: 'knopf voll', onclick: () => gehe({ name: 'neu' }) }, 'Karte anlegen'),
      !konto && !store.fluechtig && h('button', { type: 'button', class: 'knopf', onclick: () => gehe({ name: 'sichern' }) }, 'Mit GitHub verbinden')));
  }
  // Themen, die es nicht mehr gibt, aus dem Filter nehmen
  const vorhanden = new Set(K.themenListe(karten).map((t) => t.pfad));
  for (const p of Object.keys(filter.themen)) if (!vorhanden.has(p)) delete filter.themen[p];

  const imThema = K.auswahl(karten, stand, { themen: filter.themen });
  const anzahl = Object.fromEntries(K.FAECHER.map((f) => [f, 0]));
  for (const a of imThema) anzahl[K.fachVon(stand, a.key)]++;
  const gewaehlt = new Set(filter.faecher);
  const bereit = gewaehlt.size ? filter.faecher.reduce((s, f) => s + anzahl[f], 0) : imThema.length;
  const groesstes = Math.max(1, ...Object.values(anzahl));

  const fach = (f) => {
    const an = !gewaehlt.size || gewaehlt.has(f);
    const dicke = anzahl[f] ? 5 + Math.round(23 * Math.sqrt(anzahl[f] / groesstes)) : 0;
    return h('button', {
      type: 'button', class: `fach f${f}${an ? '' : ' aus'}`, 'aria-pressed': gewaehlt.has(f) ? 'true' : 'false',
      'aria-label': `${FACHNAME(f)}, ${zahl(anzahl[f], 'Karte', 'Karten')}`,
      style: { '--stapel': `${dicke}px`, '--platz': f - 1 },
      onclick: () => {
        gewaehlt.has(f) ? gewaehlt.delete(f) : gewaehlt.add(f);
        filter.faecher = gewaehlt.size === K.MAX_FACH ? [] : [...gewaehlt].sort();
        filterSpeichern(); zeichne();
        document.querySelector(`.fach.f${f}`)?.focus({ preventScroll: true });
      },
    }, h('span', { class: 'stapel' }), h('span', { class: 'lasche' }, String(f)), h('span', { class: 'blatt' }, zahl(anzahl[f], 'Karte', 'Karten')));
  };
  const text = K.themenText(filter.themen);
  return rahmen('Karteikasten',
    h('button', { type: 'button', class: 'themenwahl', onclick: themenDialog, 'aria-haspopup': 'dialog' },
      h('span', { class: 'themenwahl-text' }, text), icon('pfeil')),
    h('section', { class: 'kasten', 'aria-label': 'Fächer' },
      h('div', { class: 'faecher' }, [...K.FAECHER].reverse().map(fach)),
      h('div', { class: 'front' },
        h('button', { type: 'button', class: 'schild', disabled: !bereit, onclick: starte },
          h('strong', null, bereit ? 'Lernen' : 'Keine Karten'),
          h('span', null, bereit ? `${zahl(bereit, 'Karte', 'Karten')} aus ${gewaehlt.size ? filter.faecher.map(FACHNAME).join(', ') : 'allen Fächern'}` : 'in dieser Auswahl')))),
    h('p', { class: 'hinweis' }, gewaehlt.size
      ? h('button', { type: 'button', class: 'textknopf', onclick: () => { filter.faecher = []; filterSpeichern(); zeichne(); } }, 'Wieder alle Fächer nehmen')
      : 'Tippe auf ein Fach, um nur daraus zu lernen.'));
}

function themenDialog() {
  const themen = { ...filter.themen };
  const liste = K.themenListe(karten);
  offeneThemen ??= new Set(liste.filter((t) => liste.length <= 14 || !t.tiefe).map((t) => t.pfad));
  for (const p of Object.keys(themen)) { // gewählte Unterthemen immer sichtbar machen
    const teile = p.split('/');
    for (let i = 1; i < teile.length; i++) offeneThemen.add(teile.slice(0, i).join('/'));
  }
  const koerper = h('div', { class: 'baum' });
  const fuss = h('button', { type: 'button', class: 'knopf voll' });
  const male = () => {
    const kinder = new Set(liste.filter((t) => t.tiefe).map((t) => t.pfad.split('/').slice(0, -1).join('/')));
    koerper.replaceChildren(...liste.filter((t) => {
      const teile = t.pfad.split('/');
      return teile.slice(0, -1).every((_, i) => offeneThemen.has(teile.slice(0, i + 1).join('/')));
    }).map((t) => {
      const z = K.zustand(t.pfad, themen);
      const taste = (wert, text) => h('button', {
        type: 'button', class: `wahl ${wert}`, 'aria-pressed': String(themen[t.pfad] === wert), 'aria-label': `${text} ${t.name}`,
        onclick: () => { if (themen[t.pfad] === wert) delete themen[t.pfad]; else themen[t.pfad] = wert; male(); },
      }, text);
      const nurAktiv = Object.values(themen).includes('nur');
      const dabei = z === 'nur' || (!z && !nurAktiv);
      return h('div', { class: `thema${dabei ? '' : ' raus'}`, style: { '--tiefe': t.tiefe } },
        kinder.has(t.pfad)
          ? h('button', { type: 'button', class: `klapp${offeneThemen.has(t.pfad) ? ' offen' : ''}`, 'aria-expanded': String(offeneThemen.has(t.pfad)), 'aria-label': `Unterthemen von ${t.name}`,
              onclick: () => { offeneThemen.has(t.pfad) ? offeneThemen.delete(t.pfad) : offeneThemen.add(t.pfad); male(); } }, icon('pfeil'))
          : h('span', { class: 'klapp' }),
        h('span', { class: 'thema-name' }, t.name, h('small', null, String(t.zahl))),
        taste('nur', 'Nur'), taste('ohne', 'Ohne'));
    }));
    const n = K.auswahl(karten, stand, { themen, faecher: filter.faecher }).length;
    fuss.textContent = `${zahl(n, 'Karte', 'Karten')} übernehmen`;
  };
  const d = h('dialog', { class: 'blatt-dialog', 'aria-label': 'Themen wählen', onclose: () => d.remove(), onclick: (e) => { if (e.target === d) d.close(); } },
    h('div', { class: 'dialog-innen' },
      h('div', { class: 'dialog-kopf' }, h('h2', null, 'Themen'),
        h('button', { type: 'button', class: 'textknopf', onclick: () => { for (const k in themen) delete themen[k]; male(); } }, 'Alle Themen')),
      liste.length ? koerper : h('p', null, 'Noch keine Karte hat ein Thema.'), fuss));
  fuss.onclick = () => { filter.themen = themen; filterSpeichern(); d.close(); zeichne(); };
  male();
  document.body.append(d);
  d.showModal();
}

/* ---------- Üben ---------- */

function starte() {
  runde = { zuletzt: [], verlauf: [], richtig: 0, falsch: 0, frage: null, offen: false };
  naechste();
  gehe({ name: 'ueben' });
}
function naechste() {
  const pool = K.auswahl(karten, stand, filter);
  runde.frage = K.ziehe(pool, stand, runde.zuletzt);
  runde.offen = false;
}
function rundeEnde() {
  if (!runde) return;
  const n = runde.richtig + runde.falsch;
  if (n) melde(`${zahl(n, 'Antwort', 'Antworten')}, davon ${runde.richtig} richtig.`);
  runde = null;
  syncBald(500);
}
function antworte(richtig) {
  const { key } = runde.frage;
  const alt = stand[key];
  const von = K.fachVon(stand, key);
  const nach = K.nachAntwort(von, richtig);
  setzeFach(key, { fach: nach, richtig: (alt?.richtig || 0) + (richtig ? 1 : 0), falsch: (alt?.falsch || 0) + (richtig ? 0 : 1) });
  speicherStand();
  runde.verlauf.push({ frage: runde.frage, alt, richtig });
  runde.zuletzt.push(key);
  runde[richtig ? 'richtig' : 'falsch']++;
  naechste();
  zeichne();
}
function rueckgaengig() {
  const v = runde.verlauf.pop();
  if (!v) return;
  const { fach = 1, richtig = 0, falsch = 0 } = v.alt || {};
  setzeFach(v.frage.key, { fach, richtig, falsch });
  speicherStand();
  runde.zuletzt.pop();
  runde[v.richtig ? 'richtig' : 'falsch']--;
  runde.frage = v.frage;
  runde.offen = true;
  zeichne();
}
function karteLoeschen(k) {
  karten[k.id] = { id: k.id, geloescht: true, erstellt: k.erstellt, geaendert: K.stempel(k.geaendert) };
  speicherKarten();
}
const geloeschtMelden = (k) => melde('Karte gelöscht.', 'Zurückholen', () => { karteSpeichern(k); speicherKarten(); if (ansicht.name === 'ueben' && runde && !runde.frage) naechste(); zeichne(); });
// Löschen beim Lernen: erst nachfragen, dann mit der nächsten Karte weiter
function loeschDialog() {
  const k = karten[runde?.frage?.id];
  if (!k || k.geloescht) return;
  const d = h('dialog', { class: 'blatt-dialog', 'aria-labelledby': 'loeschfrage', onclose: () => d.remove(), onclick: (e) => { if (e.target === d) d.close(); } },
    h('div', { class: 'dialog-innen' },
      h('h2', { id: 'loeschfrage' }, 'Diese Karte löschen?'),
      h('div', { class: 'loeschkarte' }, k.vorne?.bild && bildEl(k.vorne.bild), k.vorne?.text && h('p', null, k.vorne.text)),
      k.beidseitig && h('p', { class: 'hinweis links' }, 'Sie wird vorwärts und rückwärts nicht mehr abgefragt.'),
      h('div', { class: 'nebeneinander' },
        h('button', { type: 'button', class: 'knopf', autofocus: true, onclick: () => d.close() }, 'Behalten'),
        h('button', { type: 'button', class: 'knopf loeschen', onclick: () => {
          d.close();
          karteLoeschen(k);
          runde.verlauf = runde.verlauf.filter((v) => v.frage.id !== k.id); // „Zurücknehmen“ soll keine gelöschte Karte zeigen
          naechste();
          zeichne();
          geloeschtMelden(k);
        } }, 'Löschen'))));
  document.body.append(d);
  d.showModal();
}
function textGroesse(text) {
  const wort = Math.max(0, ...text.split(/\s+/).map((w) => w.length));
  if (text.length <= 28 && wort <= 12) return 'g1';
  if (text.length <= 60 && wort <= 17) return 'g2';
  return text.length <= 160 ? 'g3' : 'g4';
}
// Rangliste: ganze Liste zeigen, die gefragte Zeile eingekreist, darunter ein möglicher Hinweis
function ranglisteEl(s) {
  const hinweis = (s.text || '').split('\n').slice(1).join('\n');
  return [
    h('ol', { class: `rangliste${s.liste.length > 10 ? ' lang' : ''}` }, s.liste.map((x, i) => {
      const treffer = i + 1 === s.platz;
      return h('li', { class: treffer ? 'treffer' : null, 'aria-current': treffer ? 'true' : null }, h('span', null, `${i + 1}.`), h('span', null, x));
    })),
    hinweis && h('p', { class: 'ranghinweis' }, hinweis),
  ];
}
function seite(s, thema, fach, alsAntwort = false) {
  const text = s?.text || '';
  const rangliste = alsAntwort && s?.liste?.length > 1;
  return [
    h('div', { class: 'karten-kopf' }, h('span', null, thema), h('span', { class: `marke f${fach}` }, FACHNAME(fach))),
    h('div', { class: `karten-inhalt ${s?.bild ? 'mit-bild' : ''}` },
      s?.bild && bildEl(s.bild, text ? '' : 'Bild der Karte'),
      rangliste ? ranglisteEl(s) : text && h('p', { class: textGroesse(text) }, text)),
  ];
}
function umdrehen() {
  if (!runde?.frage || runde.offen) return;
  runde.offen = true;
  document.querySelector('.lernkarte')?.classList.add('gedreht');
  document.querySelector('.karte-hinten')?.removeAttribute('aria-hidden');
  document.querySelector('.karte-vorne')?.setAttribute('aria-hidden', 'true');
  document.querySelector('.antwort')?.replaceWith(antwortLeiste());
}
function antwortLeiste() {
  if (!runde.offen) return h('div', { class: 'antwort' }, h('button', { type: 'button', class: 'knopf voll', onclick: umdrehen }, 'Umdrehen'));
  const von = K.fachVon(stand, runde.frage.key);
  const taste = (richtig, text) => {
    const nach = K.nachAntwort(von, richtig);
    return h('button', { type: 'button', class: `urteil ${richtig ? 'richtig' : 'falsch'}`, onclick: () => antworte(richtig) },
      h('strong', null, text), h('span', null, nach === von ? `bleibt in ${FACHNAME(nach)}` : `in ${FACHNAME(nach)}`));
  };
  return h('div', { class: 'antwort zwei' }, taste(false, 'Falsch'), taste(true, 'Richtig'));
}
function seiteUeben() {
  const kopf = h('header', { class: 'ueben-kopf' },
    h('button', { type: 'button', class: 'rund', 'aria-label': 'Beenden', onclick: zurueck }, icon('zu')),
    h('p', { class: 'zaehler' }, h('span', null, `${runde.richtig} richtig`), h('span', null, `${runde.falsch} falsch`)),
    h('div', { class: 'ueben-rechts' },
      runde.frage && h('button', { type: 'button', class: 'rund', 'aria-label': 'Diese Karte löschen', onclick: loeschDialog }, icon('loeschen')),
      h('button', { type: 'button', class: 'rund', 'aria-label': 'Letzte Antwort zurücknehmen', disabled: !runde.verlauf.length, onclick: rueckgaengig }, icon('zurueck'))));
  if (!runde.frage) {
    return [kopf, h('main', { class: 'ueben fertig' }, h('h2', null, 'Alle Karten sind weitergewandert'),
      h('p', null, `In ${filter.faecher.length ? filter.faecher.map(FACHNAME).join(', ') : 'dieser Auswahl'} liegt gerade nichts mehr.`),
      h('button', { type: 'button', class: 'knopf voll', onclick: zurueck }, 'Zurück zum Kasten'))];
  }
  const { karte: gezogen, id, richtung, key } = runde.frage;
  const karte = karten[id] && !karten[id].geloescht ? karten[id] : gezogen;
  const fach = K.fachVon(stand, key);
  const thema = karte.tags?.[0]?.split('/')[0] || '';
  const [vorn, hinten] = richtung === 'v' ? [karte.vorne, karte.hinten] : [karte.hinten, karte.vorne];
  return [kopf, h('main', { class: 'ueben' },
    h('div', { class: `lernkarte${runde.offen ? ' gedreht' : ''}`, onclick: umdrehen },
      h('div', { class: 'dreh' },
        h('article', { class: 'karteikarte karte-vorne', 'aria-hidden': runde.offen ? 'true' : null }, seite(vorn, thema, fach)),
        h('article', { class: 'karteikarte karte-hinten', 'aria-hidden': runde.offen ? null : 'true' }, seite(hinten, thema, fach, true)))),
    antwortLeiste())];
}
addEventListener('keydown', (e) => {
  if (ansicht.name !== 'ueben' || !runde?.frage || e.metaKey || e.ctrlKey || document.querySelector('dialog[open]')) return;
  if (!runde.offen && (e.key === ' ' || e.key === 'Enter') && !e.target.closest('button')) { e.preventDefault(); umdrehen(); }
  else if (runde.offen && (e.key === 'ArrowRight' || e.key === '2')) antworte(true);
  else if (runde.offen && (e.key === 'ArrowLeft' || e.key === '1')) antworte(false);
  else if (e.key === 'Escape') zurueck();
});

/* ---------- Karten: Liste ---------- */

function seiteKarten() {
  const liste = h('div', { class: 'liste' });
  const info = h('p', { class: 'hinweis links' });
  const male = () => {
    const q = suche.trim().toLowerCase();
    const treffer = lebende().filter((k) => {
      if (listeFach && K.fachVon(stand, K.schluessel(k.id, 'v')) !== listeFach && !(k.beidseitig && K.fachVon(stand, K.schluessel(k.id, 'r')) === listeFach)) return false;
      return !q || [k.vorne?.text, k.hinten?.text, ...(k.tags || [])].some((t) => t?.toLowerCase().includes(q));
    }).sort((a, b) => (b.erstellt || '').localeCompare(a.erstellt || '') || (a.id < b.id ? -1 : 1));
    info.textContent = zahl(treffer.length, 'Karte', 'Karten');
    const kurz = (s) => h('span', { class: 'kurz' }, s?.bild && bildEl(s.bild), s?.text && h('span', null, s.text));
    liste.replaceChildren(...treffer.slice(0, listeMax).map((k) => {
      const f = K.fachVon(stand, K.schluessel(k.id, 'v'));
      const r = k.beidseitig && K.fachVon(stand, K.schluessel(k.id, 'r'));
      return h('button', { type: 'button', class: 'zeile', onclick: () => gehe({ name: 'karte', id: k.id }) },
        h('span', { class: 'zeile-text' }, kurz(k.vorne), kurz(k.hinten), k.tags?.length > 0 && h('small', null, k.tags.map((t) => t.split('/').join(' › ')).join(', '))),
        h('span', { class: 'marken' }, h('span', { class: `marke f${f}`, title: 'Fach' }, String(f)), r && h('span', { class: `marke f${r}`, title: 'Fach rückwärts' }, String(r))));
    }), ...(treffer.length > listeMax ? [h('button', { type: 'button', class: 'knopf', onclick: () => { listeMax += 200; male(); } }, 'Mehr anzeigen')] : []));
  };
  male();
  return rahmen('Karten',
    h('div', { class: 'suchzeile' },
      h('input', { type: 'search', placeholder: 'Suchen', 'aria-label': 'Karten durchsuchen', value: suche, oninput: (e) => { suche = e.target.value; listeMax = 80; male(); } }),
      h('select', { 'aria-label': 'Fach', onchange: (e) => { listeFach = +e.target.value; listeMax = 80; male(); } },
        h('option', { value: '0' }, 'Alle Fächer'), K.FAECHER.map((f) => h('option', { value: String(f), selected: f === listeFach }, FACHNAME(f))))),
    info, liste);
}

/* ---------- Karten: anlegen und ändern ---------- */

function themenFeld(anfang) {
  let tags = [...anfang];
  const alle = () => K.themenListe(karten).map((t) => t.pfad);
  const chips = h('div', { class: 'chips' });
  const vorschlaege = h('div', { class: 'chips vorschlaege' });
  const eingabe = h('input', { type: 'text', placeholder: 'z. B. Geografie / Hauptstädte', autocapitalize: 'words', 'aria-label': 'Thema hinzufügen',
    oninput: () => male(), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); nimm(eingabe.value); } }, onblur: () => {} });
  const nimm = (roh) => {
    let pfad = K.themaPfad(roh);
    if (!pfad) return;
    // gleiche Schreibweise wie vorhandene Themen verwenden
    const bekannt = alle();
    pfad = pfad.split('/').reduce((bisher, teil) => {
      const p = bisher ? `${bisher}/${teil}` : teil;
      return bekannt.find((b) => b.toLowerCase() === p.toLowerCase()) || p;
    }, '');
    if (!tags.includes(pfad)) tags.push(pfad);
    eingabe.value = '';
    male();
  };
  const name = (p) => p.split('/').join(' › ');
  const male = () => {
    chips.replaceChildren(...tags.map((t) => h('button', { type: 'button', class: 'chip an', 'aria-label': `${name(t)} entfernen`, onclick: () => { tags = tags.filter((x) => x !== t); male(); } }, name(t), icon('zu'))));
    const q = K.themaPfad(eingabe.value).toLowerCase();
    const v = alle().filter((p) => !tags.includes(p) && (!q || p.toLowerCase().includes(q))).slice(0, q ? 8 : 6);
    vorschlaege.replaceChildren(...v.map((p) => h('button', { type: 'button', class: 'chip', onclick: () => nimm(p) }, name(p))));
  };
  male();
  return {
    el: h('div', { class: 'feld' }, h('span', { class: 'feldname' }, 'Themen'), chips,
      h('div', { class: 'mit-knopf' }, eingabe, h('button', { type: 'button', class: 'knopf klein', onclick: () => nimm(eingabe.value) }, 'Dazu')), vorschlaege),
    wert: () => { nimm(eingabe.value); return [...tags]; },
  };
}
function seitenFeld(titel, anfang) {
  let bild = anfang?.bild || null;
  const text = h('textarea', { rows: 2, 'aria-label': titel, placeholder: 'Text oder Bild' });
  text.value = anfang?.text || '';
  const vorschau = h('div', { class: 'bildplatz' });
  // Rangliste beim Ändern behalten und die eigene Zeile mit dem Text mitziehen
  const rang = () => {
    const t = text.value.trim();
    if (!t || !anfang?.liste) return {};
    return { liste: anfang.liste.map((x, i) => (i + 1 === anfang.platz ? t.split('\n')[0].trim() : x)), platz: anfang.platz };
  };
  const listenplatz = h('div', { class: 'listenplatz' });
  const maleListe = () => { const l = rang(); listenplatz.replaceChildren(...(l.liste ? ranglisteEl(l).filter(Boolean) : [])); };
  text.addEventListener('input', maleListe);
  const nimm = async (datei) => {
    if (!datei) return;
    try { bild = await bildAufnehmen(datei); } catch { melde('Dieses Bild lässt sich nicht öffnen. Probier es als JPG oder PNG.'); }
    male();
  };
  const datei = h('input', { type: 'file', accept: 'image/*', class: 'unsichtbar', onchange: () => { nimm(datei.files[0]); datei.value = ''; } });
  const male = () => vorschau.replaceChildren(...(bild
    ? [bildEl(bild, 'Gewähltes Bild'), h('button', { type: 'button', class: 'textknopf', onclick: () => { bild = null; male(); } }, 'Bild entfernen')]
    : [h('label', { class: 'textknopf bildknopf' }, icon('bild'), 'Bild wählen', datei)]));
  text.addEventListener('paste', (e) => {
    const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith('image/'));
    if (f) { e.preventDefault(); nimm(f); }
  });
  male();
  maleListe();
  return {
    el: h('div', { class: 'karteikarte eingabekarte' }, h('div', { class: 'karten-kopf' }, h('span', null, titel)), text, listenplatz, vorschau),
    wert: () => {
      const t = text.value.trim();
      return { ...(t ? { text: t } : {}), ...(bild ? { bild } : {}), ...rang() };
    },
    text,
  };
}
const schalter = (text, an, klein) => {
  const box = h('input', { type: 'checkbox', checked: an, role: 'switch' });
  return { el: h('label', { class: 'schalter' }, h('span', null, text, klein && h('small', null, klein)), box), wert: () => box.checked };
};
const RUECK = 'Zählt dann als zwei Karten, jede mit eigenem Fach.';
const leereSeite = (s) => !s.text && !s.bild;
const gibtEs = (k) => { const x = K.inhaltKey(k); return lebende().some((o) => o.id !== k.id && K.inhaltKey(o) === x); };

function seiteNeu() {
  const mehrere = ansicht.art === 'mehrere';
  const wechsel = h('div', { class: 'umschalter' },
    h('button', { type: 'button', 'aria-pressed': String(!mehrere), onclick: () => gehe({ name: 'neu' }, { ersetzen: true }) }, 'Eine Karte'),
    h('button', { type: 'button', 'aria-pressed': String(mehrere), onclick: () => gehe({ name: 'neu', art: 'mehrere' }, { ersetzen: true }) }, 'Mehrere'));
  const themen = themenFeld(letzteTags);
  const beide = schalter('Auch rückwärts abfragen', letzteBeidseitig, RUECK);
  const merke = () => { letzteTags = themen.wert(); letzteBeidseitig = beide.wert(); return { tags: letzteTags, beidseitig: letzteBeidseitig }; };

  if (mehrere) {
    const feld = h('textarea', { rows: 9, class: 'viel', 'aria-label': 'Karten, eine pro Zeile', placeholder: 'Deutschland ; Berlin\nFrankreich ; Paris' });
    const knopf = h('button', { type: 'submit', class: 'knopf voll' }, 'Karten anlegen');
    feld.addEventListener('input', () => { const n = K.zeilenLesen(feld.value).karten.length; knopf.textContent = n ? `${zahl(n, 'Karte', 'Karten')} anlegen` : 'Karten anlegen'; });
    return rahmen('Neue Karten', wechsel, h('form', { class: 'formular', onsubmit: (e) => {
      e.preventDefault();
      const { karten: neue, fehler } = K.zeilenLesen(feld.value);
      if (fehler.length) return melde(`In Zeile ${fehler.slice(0, 5).join(', ')} fehlt das Semikolon oder eine Seite.`);
      if (!neue.length) return melde('Schreib pro Zeile eine Karte: Vorderseite ; Rückseite');
      const extra = merke();
      let doppelt = 0, da = 0;
      const bekannt = new Set(lebende().map(K.inhaltKey));
      for (const n of neue) {
        const k = { id: K.neueId(), vorne: { text: n.vorne }, hinten: { text: n.hinten }, ...extra };
        if (bekannt.has(K.inhaltKey(k))) { doppelt++; continue; }
        bekannt.add(K.inhaltKey(k)); karteSpeichern(k); da++;
      }
      speicherKarten();
      melde(`${zahl(da, 'Karte', 'Karten')} in Fach 1 gelegt.${doppelt ? ` ${doppelt} gab es schon.` : ''}`);
      zeichne();
    } }, h('p', { class: 'hinweis links' }, 'Eine Karte pro Zeile, Vorder- und Rückseite mit Semikolon getrennt.'), feld, themen.el, beide.el, knopf));
  }

  const v = seitenFeld('Vorderseite'), r = seitenFeld('Rückseite');
  return rahmen('Neue Karte', wechsel, h('form', { class: 'formular', onsubmit: (e) => {
    e.preventDefault();
    const k = { id: K.neueId(), vorne: v.wert(), hinten: r.wert() };
    if (leereSeite(k.vorne) || leereSeite(k.hinten)) return melde('Beide Seiten brauchen einen Text oder ein Bild.');
    if (gibtEs(k)) return melde('Diese Karte gibt es schon.');
    karteSpeichern({ ...k, ...merke() });
    speicherKarten();
    melde('Karte in Fach 1 gelegt.');
    zeichne();
    document.querySelector('.eingabekarte textarea')?.focus();
  } }, v.el, r.el, themen.el, beide.el, h('button', { type: 'submit', class: 'knopf voll' }, 'Karte anlegen')));
}

function seiteKarte() {
  const k = karten[ansicht.id];
  if (!k || k.geloescht) return rahmen('Karte', h('p', null, 'Diese Karte gibt es nicht mehr.'));
  const v = seitenFeld('Vorderseite', k.vorne), r = seitenFeld('Rückseite', k.hinten);
  const themen = themenFeld(k.tags || []);
  const beide = schalter('Auch rückwärts abfragen', !!k.beidseitig, RUECK);
  const fachwahl = (richtung, text) => {
    const key = K.schluessel(k.id, richtung), f = K.fachVon(stand, key), s = stand[key];
    const el = h('select', null, K.FAECHER.map((n) => h('option', { value: String(n), selected: n === f }, FACHNAME(n))));
    return { el: h('label', { class: 'schalter' }, h('span', null, text, s && h('small', null, `${s.richtig || 0} richtig, ${s.falsch || 0} falsch`)), el),
      sichern: () => { if (+el.value !== f) { setzeFach(key, { fach: +el.value, richtig: s?.richtig || 0, falsch: s?.falsch || 0 }); return true; } return false; } };
  };
  const faecher = [fachwahl('v', k.beidseitig ? 'Vorwärts in' : 'Liegt in'), ...(k.beidseitig ? [fachwahl('r', 'Rückwärts in')] : [])];
  return rahmen('Karte ändern', h('form', { class: 'formular', onsubmit: (e) => {
    e.preventDefault();
    const neu = { ...k, vorne: v.wert(), hinten: r.wert(), tags: themen.wert(), beidseitig: beide.wert() };
    if (leereSeite(neu.vorne) || leereSeite(neu.hinten)) return melde('Beide Seiten brauchen einen Text oder ein Bild.');
    karteSpeichern(neu); speicherKarten();
    if (faecher.map((f) => f.sichern()).some(Boolean)) speicherStand();
    melde('Änderungen gespeichert.');
    zurueck();
  } }, v.el, r.el, themen.el, beide.el, faecher.map((f) => f.el),
    h('button', { type: 'submit', class: 'knopf voll' }, 'Änderungen speichern'),
    h('button', { type: 'button', class: 'textknopf rot', onclick: () => {
      karteLoeschen(k);
      zurueck();
      geloeschtMelden(k);
    } }, 'Karte löschen')));
}

/* ---------- Sichern ---------- */

const alsDataUrl = (blob) => new Promise((ok, nein) => { const l = new FileReader(); l.onload = () => ok(l.result); l.onerror = nein; l.readAsDataURL(blob); });

async function kopieLaden() {
  const bilder = {};
  for (const p of await store.bildPfade()) bilder[p] = await alsDataUrl((await store.bild(p)).blob);
  const blob = new Blob([JSON.stringify({ version: 1, karten: Object.values(karten), stand, bilder })], { type: 'application/json' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `karteikasten-${new Date().toISOString().slice(0, 10)}.json` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
function dataUrlBlob(u) {
  const m = /^data:([\w/+.-]+);base64,(.*)$/.exec(u);
  if (!m) throw new Error('Bild unlesbar');
  return new Blob([Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0))], { type: m[1] });
}
async function kopieEinlesen(datei) {
  try {
    const d = JSON.parse(await datei.text());
    const neu = K.leseKarten(JSON.stringify({ karten: d.karten }));
    for (const [p, u] of Object.entries(d.bilder || {})) if (!(await store.bild(p))) await store.bildSchreib(p, { blob: dataUrlBlob(u) });
    const vorher = lebende().length;
    karten = K.mischeKarten(karten, neu);
    stand = K.mischeStand(stand, d.stand || {});
    await speicherKarten(); await speicherStand();
    melde(`${zahl(lebende().length - vorher, 'neue Karte', 'neue Karten')} eingelesen.`);
    zeichne();
  } catch { melde('Diese Datei ist keine Karteikasten-Kopie.'); }
}

function seiteSichern() {
  const [text] = statusText();
  const wann = gesichert.zeit && new Date(gesichert.zeit).toLocaleString('de-DE', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  const einlesen = h('input', { type: 'file', accept: '.json,application/json', class: 'unsichtbar', onchange: () => { if (einlesen.files[0]) kopieEinlesen(einlesen.files[0]); } });
  const kopie = h('section', { class: 'abschnitt' }, h('h2', null, 'Kopie als Datei'),
    h('p', null, 'Enthält alle Karten, Fächer und Bilder. Beim Einlesen geht nichts Vorhandenes verloren.'),
    h('div', { class: 'nebeneinander' }, h('button', { type: 'button', class: 'knopf', onclick: kopieLaden }, 'Kopie speichern'),
      h('label', { class: 'knopf' }, 'Kopie einlesen', einlesen)));

  const fassung = h('p', { class: 'hinweis' }, `App-Fassung ${FASSUNG}`);

  if (konto) {
    return rahmen('Sichern', h('section', { class: 'abschnitt' },
      h('h2', null, text),
      syncProblem && h('p', { class: 'problem' }, syncProblem.text),
      h('p', null, wann ? `Zuletzt gesichert am ${wann} in ${konto.repo}.` : `Verbunden mit ${konto.repo}.`),
      h('button', { type: 'button', class: 'knopf voll', disabled: syncLaeuft, onclick: () => sync({ laut: true }) }, 'Jetzt abgleichen')),
    kopie,
    h('section', { class: 'abschnitt' }, h('h2', null, 'Verbindung'),
      h('p', null, 'Beim Trennen bleiben alle Karten auf diesem Gerät und auf GitHub erhalten.'),
      h('div', { class: 'nebeneinander' },
        h('button', { type: 'button', class: 'knopf', onclick: () => { ansicht = { name: 'sichern', neuerSchluessel: true }; zeichne(); } }, 'Schlüssel ersetzen'),
        h('button', { type: 'button', class: 'textknopf rot', onclick: async () => { konto = null; syncProblem = null; await store.schreib('konto', null); zeichne(); melde('Verbindung getrennt.'); } }, 'Trennen'))),
    ansicht.neuerSchluessel && verbinden(), fassung);
  }
  return rahmen('Sichern', verbinden(), kopie, fassung);
}
function verbinden() {
  const repo = h('input', { type: 'text', name: 'repo', placeholder: 'dein-name/karteikasten-daten', autocapitalize: 'none', autocomplete: 'off', spellcheck: false, value: konto?.repo || '' });
  const token = h('input', { type: 'password', name: 'schluessel', placeholder: 'github_pat_…', autocomplete: 'off' });
  const knopf = h('button', { type: 'submit', class: 'knopf voll' }, 'Verbinden');
  const fehler = h('p', { class: 'problem', hidden: true });
  const link = 'https://github.com/settings/personal-access-tokens/new?name=Karteikasten&description=Nur+fuer+karteikasten-daten&expires_in=365&contents=write';
  return h('form', { class: 'abschnitt formular', onsubmit: async (e) => {
    e.preventDefault();
    const neu = { repo: repo.value.trim().replace(/^https:\/\/github\.com\//, '').replace(/(\.git|\/)+$/, ''), token: token.value.trim() };
    fehler.hidden = true;
    const zeige = (t) => { fehler.textContent = t; fehler.hidden = false; };
    if (!/^[\w.-]+\/[\w.-]+$/.test(neu.repo)) return zeige('Schreib das Repo als name/repo.');
    if (!neu.token) return zeige('Der Schlüssel fehlt noch.');
    knopf.disabled = true;
    try {
      await pruefe(neu);
      konto = neu; syncProblem = null;
      await store.schreib('konto', konto);
      gehe({ name: 'sichern' }, { ersetzen: true });
      await sync({ laut: true });
    } catch (f) { zeige(f.message); knopf.disabled = false; }
  } },
    h('h2', null, 'Mit GitHub verbinden'),
    h('p', null, 'Dann liegen Karten und Fächer in deinem privaten Repo, und du kannst sie auf mehreren Geräten nutzen. Lernen geht auch ohne Netz.'),
    h('ol', { class: 'schritte' },
      h('li', null, h('a', { href: link, target: '_blank', rel: 'noopener' }, 'Schlüssel auf GitHub erstellen')),
      h('li', null, 'Bei Repository access „Only select repositories“ und dein Daten-Repo wählen'),
      h('li', null, 'Schlüssel erzeugen, kopieren und hier einfügen')),
    h('label', { class: 'feld' }, h('span', { class: 'feldname' }, 'Privates Repo'), repo),
    h('label', { class: 'feld' }, h('span', { class: 'feldname' }, 'Schlüssel'), token),
    h('p', { class: 'hinweis links' }, 'Der Schlüssel bleibt auf diesem Gerät und geht nur an GitHub.'),
    fehler, knopf);
}

/* ---------- Neue Fassung der App ---------- */

let neueFassung = false, anmeldung = null;
// Lädt neu, sobald der Kasten zu sehen ist, nie mitten in einer Lernrunde oder Eingabe.
function vielleichtNeuLaden() {
  if (!neueFassung) return;
  setTimeout(() => { if (ansicht.name === 'lernen' && !document.querySelector('dialog[open]')) location.reload(); }, 400);
}
function aktuellHalten() {
  const sw = navigator.serviceWorker;
  if (!sw) return;
  let lief = !!sw.controller; // beim allerersten Start gibt es nichts neu zu laden
  sw.addEventListener('controllerchange', () => { if (lief) { neueFassung = true; vielleichtNeuLaden(); } lief = true; });
  sw.register('sw.js', { updateViaCache: 'none' }).then((r) => { anmeldung = r; }).catch(() => {});
}

/* ---------- Start ---------- */

async function start() {
  await store.oeffne();
  const beispiel = globalThis.KARTEIKASTEN_BEISPIEL; // nur in der Vorschau gesetzt
  [karten, stand, filter, konto, gesichert] = await Promise.all([
    store.lies('karten').then((x) => x || {}), store.lies('stand').then((x) => x || {}),
    store.lies('filter').then((x) => x || filter), store.lies('konto').then((x) => x || null),
    store.lies('gesichert').then((x) => x || gesichert),
  ]);
  if (beispiel && !lebende().length) {
    for (const [p, u] of Object.entries(beispiel.bilder || {})) await store.bildSchreib(p, { blob: dataUrlBlob(u) });
    karten = K.leseKarten(JSON.stringify(beispiel)); stand = beispiel.stand || {};
  }
  try { history.replaceState(ansicht, ''); } catch { /* Vorschau */ }
  zeichne();
  if (!beispiel) aktuellHalten();
  sync();
}
addEventListener('online', () => { statusZeigen(); sync(); });
addEventListener('offline', statusZeigen);
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'hidden') { if (konto && ungesichert()) sync(); return; }
  anmeldung?.update().catch(() => {});
  // Vielleicht hat ein zweiter Tab weitergelernt
  const [k, s] = await Promise.all([store.lies('karten'), store.lies('stand')]);
  if (k) karten = K.mischeKarten(karten, k);
  if (s) stand = K.mischeStand(stand, s);
  if (ansicht.name === 'lernen') zeichne();
  if (Date.now() - letzterVersuch > 60_000) sync();
});
start();
