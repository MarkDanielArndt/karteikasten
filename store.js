// Speicher auf dem Gerät (IndexedDB). Jede Antwort wird sofort geschrieben.
import { mischeKarten, mischeStand } from './core.js';

const DB = 'karteikasten';
let db = null;
export let fluechtig = false; // true, wenn der Browser keinen dauerhaften Speicher erlaubt
const ersatz = { daten: new Map(), bilder: new Map() };

const warte = (req) => new Promise((ok, nein) => {
  req.onsuccess = () => ok(req.result);
  req.onerror = () => nein(req.error);
});
const fertig = (tx) => new Promise((ok, nein) => {
  tx.oncomplete = () => ok();
  tx.onerror = tx.onabort = () => nein(tx.error || new Error('Speichern abgebrochen'));
});

export async function oeffne() {
  try {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('daten');
      req.result.createObjectStore('bilder');
    };
    db = await warte(req);
    db.onversionchange = () => db.close();
    navigator.storage?.persist?.().catch(() => {});
  } catch {
    fluechtig = true;
  }
}

export async function lies(name) {
  if (!db) return ersatz.daten.get(name);
  return warte(db.transaction('daten').objectStore('daten').get(name));
}
export async function schreib(name, wert) {
  if (!db) return void ersatz.daten.set(name, wert);
  const tx = db.transaction('daten', 'readwrite');
  tx.objectStore('daten').put(wert, name);
  return fertig(tx);
}

// Karten und Lernstand nie blind überschreiben: Ein zweiter offener Tab könnte Neueres haben.
async function mischSchreib(name, wert, misch) {
  if (!db) { ersatz.daten.set(name, wert); return wert; }
  const tx = db.transaction('daten', 'readwrite');
  const ende = fertig(tx);
  const s = tx.objectStore('daten');
  const zusammen = misch((await warte(s.get(name))) || {}, wert);
  s.put(zusammen, name);
  await ende;
  return zusammen;
}
export const schreibKarten = (k) => mischSchreib('karten', k, mischeKarten);
export const schreibStand = (s) => mischSchreib('stand', s, mischeStand);

/* Bilder: Pfad -> { blob, sha }. Ohne sha ist das Bild noch nicht auf GitHub. */
export async function bild(pfad) {
  if (!db) return ersatz.bilder.get(pfad);
  return warte(db.transaction('bilder').objectStore('bilder').get(pfad));
}
export async function bildSchreib(pfad, eintrag) {
  if (!db) return void ersatz.bilder.set(pfad, eintrag);
  const tx = db.transaction('bilder', 'readwrite');
  tx.objectStore('bilder').put(eintrag, pfad);
  return fertig(tx);
}
export async function bildPfade() {
  if (!db) return [...ersatz.bilder.keys()];
  return warte(db.transaction('bilder').objectStore('bilder').getAllKeys());
}
