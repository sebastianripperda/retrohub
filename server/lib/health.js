'use strict';
/* Zustand (10.3, Konzept mockup/konzept-10-3.md): RetroHub prüft sich selbst.
   Admins sehen das Ergebnis unter Administration → Zustand; ein Heimnetz-Portal (HomeHub) fragt es mit dem
   Portal-Schlüssel über GET /api/portal/health ab – nur lesend, ohne Benutzernamen. Die Antwort enthält auch
   offene Zeit-Anfragen, damit das Portal das richtige Elternteil benachrichtigen kann. */
const fs = require('fs');
const path = require('path');
const { VERSION, DATA, SAVE_DIR } = require('./config');
const { store, D, now } = require('./core');
const { fail, route } = require('./http');
const { installedCores } = require('./games');
const { timeReqs, reqView, sweepReqs, kidsState, lockView } = require('./playtime');
const { backupState } = require('./admin');

const STATE = process.env.RETROHUB_UPDATE_STATE || '/var/lib/retrohub-update';
const RANK = { ok: 0, warn: 1, err: 2 };
let lastTick = now();
setInterval(() => { lastTick = now(); }, 60000).unref();

const gb = (b) => (b / 1073741824).toFixed(1).replace('.', ',') + ' GB';
function ago(ms) { const h = Math.round(ms / 3600e3); return h < 48 ? h + ' Stunden' : Math.round(h / 24) + ' Tagen'; }
function checks() {
  const out = [], add = (key, level, text) => out.push({ key, level, text });
  add('server', 'ok', 'Server läuft · Version ' + VERSION);
  // Datenplatte
  try {
    const s = fs.statfsSync(DATA), total = s.blocks * s.bsize, free = s.bavail * s.bsize, pct = total ? Math.round(free * 100 / total) : 100;
    add('disk', pct < 5 || free < 1073741824 ? 'err' : pct < 10 ? 'warn' : 'ok', 'Datenplatte: ' + gb(free) + ' frei (' + pct + ' %)');
  } catch (e) { add('disk', 'warn', 'Freier Platz lässt sich nicht ermitteln'); }
  // Automatische Sicherung (täglich, siehe admin.js)
  const b = store.listBackups()[0], at = b ? fs.statSync(path.join(store.backupDir, b.name)).mtimeMs : 0, age = now() - at;
  if (backupState.error) add('backup', 'err', 'Letzte automatische Sicherung fehlgeschlagen: ' + backupState.error);
  else if (!at) add('backup', 'warn', 'Noch keine Sicherung vorhanden');
  else add('backup', age > 72 * 3600e3 ? 'err' : age > 36 * 3600e3 ? 'warn' : 'ok', age > 36 * 3600e3 ? 'Automatische Sicherung seit ' + ago(age) + ' nicht gelaufen' : (age < 3600e3 ? 'Letzte Sicherung vor weniger als 1 Stunde' : 'Letzte Sicherung vor ' + Math.round(age / 3600e3) + (Math.round(age / 3600e3) === 1 ? ' Stunde' : ' Stunden')));
  // Emulator-Dateien
  const ic = installedCores();
  if (!ic.ui) add('emu', 'warn', 'Emulator noch nicht installiert');
  else if (!fs.existsSync(path.join(DATA, 'emu', 'ejs', 'loader.js'))) add('emu', 'err', 'Emulator-Dateien fehlen – unter Administration neu laden');
  else add('emu', 'ok', 'Emulator-Dateien vorhanden (' + ic.cores.size + ' Kerne)');
  // Spielstände beschreibbar
  try { fs.mkdirSync(SAVE_DIR, { recursive: true, mode: 0o700 }); fs.accessSync(SAVE_DIR, fs.constants.W_OK); add('saves', 'ok', 'Spielstände beschreibbar'); }
  catch (e) { add('saves', 'err', 'Spielstände lassen sich nicht speichern'); }
  // Letztes Update aus der Oberfläche (root schreibt status.json)
  try {
    const st = JSON.parse(fs.readFileSync(path.join(STATE, 'status.json'), 'utf8'));
    if (st.state === 'error' && now() - (st.ts || 0) < 7 * 864e5) add('update', 'warn', 'Letztes Update fehlgeschlagen: ' + String(st.message || '').slice(0, 160));
    else if (st.state === 'ok') add('update', 'ok', 'Letztes Update: ' + String(st.message || '').slice(0, 160));
  } catch (e) { /* noch kein Update aus der Oberfläche */ }
  if (now() - lastTick > 10 * 60000) add('tick', 'err', 'Hintergrund-Takt hängt seit ' + Math.round((now() - lastTick) / 60000) + ' Minuten');
  return out;
}
function summary() {
  const list = checks(); let level = 'ok';
  for (const c of list) if (RANK[c.level] > RANK[level]) level = c.level;
  return { version: VERSION, status: level, checks: list, at: new Date().toISOString() };
}

route('GET', '/api/admin/health', { role: 'admin' }, () => summary());
// Für das Heimnetz-Portal: nur mit gültigem Portal-Schlüssel (geprüft in auth.js → req.portalKey)
route('GET', '/api/portal/health', { auth: false }, (req) => {
  if (!req.portalKey) fail(401, 'Portal-Schlüssel fehlt');
  sweepReqs();
  const requests = Object.values(timeReqs()).filter((r) => r.status === 'open' && D().users[r.child]).map((r) => Object.assign(reqView(r), { play: '/#anfragen' }));
  return Object.assign(summary(), { requests, kids: kidsState(), lock: lockView() });
});

module.exports = { summary };
