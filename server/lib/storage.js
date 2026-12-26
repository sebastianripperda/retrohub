'use strict';
/* Speicherplatz (9.7): Übersicht für Admins und Aufräumen alter Spielstände – nur auf Knopfdruck.
   Gelöschte Spielstände wandern 14 Tage in einen Papierkorb (data/saves-papierkorb/<Zeitpunkt>/<Konto>/<Spiel>/),
   danach entfernt der Server sie. Spieldateien, Cover und BIOS werden hier nie gelöscht. */
const fs = require('fs');
const path = require('path');
const { DATA, DB_DIR, SAVE_DIR } = require('./config');
const { store, D, now, log, audit } = require('./core');
const { fail, route } = require('./http');
const { lib, BIOS_DIR, COVER_DIR } = require('./games');
const { listHistory, removeHist } = require('./saves');

const TRASH = path.join(DB_DIR, 'saves-papierkorb');
const TRASH_DAYS = 14, AGES = [180, 365, 730], MANUAL = ['1', '2', '3'];
const KEY = /^[a-z0-9][a-z0-9-]{0,40}$/, UID = /^u[\w-]+$/;

function dirSize(dir) {
  let n = 0; let list = [];
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return 0; }
  for (const e of list) { const p = path.join(dir, e.name); try { n += e.isDirectory() ? dirSize(p) : fs.statSync(p).size; } catch (x) { /* weg */ } }
  return n;
}
// Alle Spielstände: { uid, game, slot, files: [voller Pfad …], size, at }
function allSaves() {
  const out = []; let users = [];
  try { users = fs.readdirSync(SAVE_DIR); } catch (e) { return out; }
  for (const uid of users) {
    if (!UID.test(uid)) continue; let games = [];
    try { games = fs.readdirSync(path.join(SAVE_DIR, uid)); } catch (e) { continue; }
    for (const game of games) {
      if (!KEY.test(game)) continue; const dir = path.join(SAVE_DIR, uid, game); let files = [];
      try { files = fs.readdirSync(dir); } catch (e) { continue; }
      for (const f of files) {
        const m = /^(auto|1|2|3|sram)\.(json|bin)\.gz$/.exec(f); if (!m) continue;
        const main = path.join(dir, f), meta = path.join(dir, m[1] + '.meta.json'); let at = 0;
        try { at = JSON.parse(fs.readFileSync(meta, 'utf8')).at || 0; } catch (e) { /* ohne Metadaten */ }
        const st = fs.statSync(main); out.push({ uid, game, slot: m[1], files: [main].concat(fs.existsSync(meta) ? [meta] : []), size: st.size, at: at || st.mtimeMs });
      }
    }
  }
  return out;
}
// Verlauf aller Konten (10.3): [{ uid, game, h }]
function allHistory() {
  const out = []; let users = [];
  try { users = fs.readdirSync(SAVE_DIR); } catch (e) { return out; }
  for (const uid of users) {
    if (!UID.test(uid)) continue; let games = [];
    try { games = fs.readdirSync(path.join(SAVE_DIR, uid)); } catch (e) { continue; }
    for (const game of games) if (KEY.test(game)) for (const h of listHistory(uid, game)) out.push({ uid, game, h });
  }
  return out;
}
function gameTitle(key) {
  const m = /^g(\d+)(-fast)?$/.exec(key), g = m && lib()[m[1]];
  return g ? g.title + (m[2] ? ' (Schnell)' : '') : key;
}
// Bei „Alte löschen“: automatischer Stand, SRAM und der neueste manuelle Platz bleiben
function oldManual(list) {
  const manual = list.filter((s) => MANUAL.includes(s.slot)).sort((a, b) => b.at - a.at);
  return manual.slice(1);
}
function toTrash(saves, reason) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-') + '-' + reason; let bytes = 0;
  for (const s of saves) {
    const dest = path.join(TRASH, stamp, s.uid, s.game); fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
    for (const f of s.files) { try { fs.renameSync(f, path.join(dest, path.basename(f))); } catch (e) { /* schon weg */ } }
    bytes += s.size;
    try { const d = path.dirname(s.files[0]); if (!fs.readdirSync(d).length) fs.rmdirSync(d); } catch (e) { /* nicht leer */ }
  }
  return { count: saves.length, bytes };
}
function purgeTrash() {
  let list = []; try { list = fs.readdirSync(TRASH); } catch (e) { return; }
  for (const d of list) { const p = path.join(TRASH, d); try { if (now() - fs.statSync(p).mtimeMs > TRASH_DAYS * 864e5) { fs.rmSync(p, { recursive: true, force: true }); log('Papierkorb geleert:', d); } } catch (e) { /* weiter */ } }
}

route('GET', '/api/admin/storage', { role: 'admin' }, () => {
  const saves = allSaves(), rows = new Map(); let uploaded = 0, folder = 0;
  for (const g of Object.values(lib())) for (const f of g.files) { if (f.src === 'folder') folder += f.size || 0; else uploaded += f.size || 0; }
  for (const s of saves) {
    const k = s.uid + '/' + s.game; const r = rows.get(k) || { uid: s.uid, game: s.game, count: 0, size: 0, at: 0, list: [] };
    r.count++; r.size += s.size; r.at = Math.max(r.at, s.at); r.list.push(s); rows.set(k, r);
  }
  let disk = null; try { if (fs.statfsSync) { const st = fs.statfsSync(DATA); disk = { total: st.blocks * st.bsize, free: st.bavail * st.bsize }; } } catch (e) { /* nicht unterstützt */ }
  const users = D().users;
  return {
    totals: { library: uploaded, importFolder: folder, saves: saves.reduce((a, s) => a + s.size, 0), history: allHistory().reduce((a, x) => a + x.h.size, 0), covers: dirSize(COVER_DIR()), bios: dirSize(BIOS_DIR), backups: dirSize(store.backupDir), trash: dirSize(TRASH) },
    disk, trashDays: TRASH_DAYS, ages: AGES,
    rows: [...rows.values()].map((r) => { const old = oldManual(r.list); return { uid: r.uid, user: users[r.uid] ? users[r.uid].display : '(gelöschtes Konto)', game: r.game, title: gameTitle(r.game), count: r.count, size: r.size, at: new Date(r.at).toISOString(), old: old.length, oldBytes: old.reduce((a, s) => a + s.size, 0) }; })
      .sort((a, b) => b.size - a.size)
  };
});
// Aufräumen: { uid, game } = alte manuelle Plätze eines Spiels; { olderThanDays } = alle Spielstände, die älter sind;
// { historyOlderThanDays } = Verlauf (10.3), wird direkt gelöscht (er ist selbst schon die Rückfallebene). dryRun nur zählen.
route('POST', '/api/admin/storage/prune', { role: 'admin' }, (req, u, b) => {
  let pick;
  if (b.historyOlderThanDays !== undefined) {
    if (![0, 7].includes(b.historyOlderThanDays)) fail(400, 'Zeitraum ungültig (0 oder 7 Tage)');
    const cut = now() - b.historyOlderThanDays * 864e5, hp = allHistory().filter((x) => x.h.kept <= cut);
    const sum = { count: hp.length, bytes: hp.reduce((a, x) => a + x.h.size, 0) };
    if (b.dryRun || !hp.length) return Object.assign(sum, { dryRun: !!b.dryRun });
    hp.forEach((x) => removeHist(x.h));
    for (const x of hp) { try { const d = path.dirname(x.h.file); if (!fs.readdirSync(d).length) fs.rmdirSync(d); } catch (e) { /* nicht leer */ } }
    audit(u, 'spielstand-verlauf-geleert', sum.count + ' Einträge, ' + Math.round(sum.bytes / 1048576) + ' MB' + (b.historyOlderThanDays ? ' (älter als ' + b.historyOlderThanDays + ' Tage)' : ''));
    return Object.assign(sum, { dryRun: false });
  }
  if (b.olderThanDays !== undefined) {
    if (!AGES.includes(b.olderThanDays)) fail(400, 'Zeitraum ungültig (180, 365 oder 730 Tage)');
    const cut = now() - b.olderThanDays * 864e5; pick = allSaves().filter((s) => s.at < cut);
  } else {
    if (!UID.test(String(b.uid || '')) || !KEY.test(String(b.game || ''))) fail(400, 'Konto oder Spiel ungültig');
    pick = oldManual(allSaves().filter((s) => s.uid === b.uid && s.game === b.game));
  }
  const sum = { count: pick.length, bytes: pick.reduce((a, s) => a + s.size, 0) };
  if (b.dryRun || !pick.length) return Object.assign(sum, { dryRun: !!b.dryRun });
  const r = toTrash(pick, b.olderThanDays ? 'aelter-' + b.olderThanDays : 'alte-plaetze');
  audit(u, 'spielstände-aufgeräumt', r.count + ' Spielstände, ' + Math.round(r.bytes / 1048576) + ' MB' + (b.olderThanDays ? ' (älter als ' + b.olderThanDays + ' Tage)' : ' (' + (D().users[b.uid] ? D().users[b.uid].name : b.uid) + ', ' + gameTitle(b.game) + ')') + ', 14 Tage im Papierkorb');
  return Object.assign(r, { dryRun: false, trashDays: TRASH_DAYS });
});

setInterval(purgeTrash, 3600e3).unref();
setTimeout(purgeTrash, 30e3).unref();

module.exports = { allSaves };
