# Karteikasten

Karteikarten lernen mit sechs Fächern, auch ohne Netz. Läuft als Web-App ohne Build-Schritt auf GitHub Pages.

- Richtig: ein Fach weiter. Falsch: zwei Fächer zurück. Neue Karten starten in Fach 1.
- Pro Karte ist jedes Fach doppelt so wahrscheinlich wie das nächsthöhere (`gewicht` in `core.js`).
- Karten ab Fach 2 pausieren nach einer Antwort für die nächsten 50 Antworten (`PAUSE` in `core.js`), in kleinen Themen kürzer: bis das halbe Thema dran war.
- Dieses Repo enthält nur die App. Karten, Bilder und Lernstand liegen in einem privaten Repo, das man in der App unter „Sichern“ verbindet.

| Datei | Aufgabe |
|---|---|
| `core.js` | Fächer, Ziehung, Themen, Zusammenführen |
| `store.js` | Speicher auf dem Gerät (IndexedDB) |
| `sync.js` | Abgleich mit dem privaten GitHub-Repo |
| `app.js`, `style.css` | Oberfläche |
| `sw.js` | hält die App offline bereit. **Bei jeder Änderung `VERSION` und in `app.js` `FASSUNG` erhöhen**, sonst bleibt auf dem Handy die alte Fassung. |

Schrift: Familjen Grotesk, SIL Open Font License (`fonts/LICENSE`).
