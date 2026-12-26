'use strict';
// Spielstände je Konto und Spiel (JSON und Binär, gzip), Verlauf älterer Stände (10.3), Sichern und Wiederherstellen
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { SAVE_DIR } = require('./config');
const { now, clean } = require('./core');
const { HttpError, fail, route } = require('./http');

/* ---------- Spielstände (Speicherplätze je Konto und Spiel) ---------- */
const SLOTS = ['auto', '1', '2', '3', 'sram'];
const SAVE_EXT = ['.json.gz', '.bin.gz'];
const GAME_KEY = /^[a-z0-9][a-z0-9-]{0,40}$/;
function saveFile(uid, game, slot) { return path.join(SAVE_DIR, uid, game, slot + '.json.gz'); }
function checkSaveArgs(game, slot) { if (!GAME_KEY.test(game)) fail(400, 'Spiel-ID ungültig'); if (slot !== undefined && !SLOTS.includes(slot)) fail(400, 'Speicherplatz ungültig (auto, 1, 2, 3)'); }
function listSaves(uid, onlyGame) {
  const base = path.join(SAVE_DIR, uid), out = [];
  let games = []; try { games = fs.readdirSync(base); } catch (e) { return out; }
  for (const g of games) {
    if (onlyGame && g !== onlyGame) continue;
    for (const f of fs.readdirSync(path.join(base, g))) {
      const ext = SAVE_EXT.find((x) => f.endsWith(x)); if (!ext) continue;
      const slot = f.slice(0, -ext.length); let meta = {};
      try { meta = JSON.parse(fs.readFileSync(path.join(base, g, slot + '.meta.json'), 'utf8')); } catch (e) { /* ohne Metadaten */ }
      out.push({ game: g, slot, kind: ext === '.bin.gz' ? 'bin' : 'json', at: meta.at || fs.statSync(path.join(base, g, f)).mtimeMs, label: meta.label || '', thumb: meta.thumb || null, size: fs.statSync(path.join(base, g, f)).size });
    }
  }
  return out.sort((a, b) => b.at - a.at);
}
route('GET', '/api/saves', {}, (req, u) => ({ saves: listSaves(u.id) }));
route('GET', '/api/saves/:game', {}, (req, u, b, res, p) => { checkSaveArgs(p.game); return { saves: listSaves(u.id, p.game) }; });
// Verlauf vor :game/:slot registrieren, sonst wäre „history“ ein Speicherplatz
const histView = (h) => ({ id: h.id, slot: h.slot, kind: h.kind, at: h.at, kept: h.kept, label: h.label, thumb: h.thumb, size: h.size });
route('GET', '/api/saves/:game/history', {}, (req, u, b, res, p) => {
  checkSaveArgs(p.game); const list = listHistory(u.id, p.game);
  return { history: list.map(histView), bytes: list.reduce((a, h) => a + h.size, 0), max: HIST_MAX, days: HIST_DAYS };
});
route('GET', '/api/saves/:game/:slot', {}, (req, u, b, res, p) => {
  checkSaveArgs(p.game, p.slot); const f = saveFile(u.id, p.game, p.slot);
  if (!fs.existsSync(f)) fail(404, 'Kein Spielstand in diesem Speicherplatz');
  const body = zlib.gunzipSync(fs.readFileSync(f));
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(body); return undefined;
});
route('PUT', '/api/saves/:game/:slot', { limit: 6 * 1024 * 1024 }, (req, u, b, res, p) => {
  checkSaveArgs(p.game, p.slot);
  if (b.state === undefined) fail(400, 'Spielstand fehlt');
  const existing = listSaves(u.id); if (existing.length >= 60 && !existing.some((x) => x.game === p.game && x.slot === p.slot)) fail(409, 'Maximal 60 Spielstände pro Konto – bitte alte löschen');
  const dir = path.dirname(saveFile(u.id, p.game, p.slot)); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify({ state: b.state, at: now() }), 'utf8'), { level: 6 });
  const tmp = saveFile(u.id, p.game, p.slot) + '.tmp'; fs.writeFileSync(tmp, gz, { mode: 0o600 });
  keepHistory(u.id, p.game, p.slot); try { fs.unlinkSync(binFile(u.id, p.game, p.slot)); } catch (e) { /* kein Binärstand */ }
  fs.renameSync(tmp, saveFile(u.id, p.game, p.slot));
  const thumb = typeof b.thumb === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(b.thumb) && b.thumb.length < 40000 ? b.thumb : null;
  fs.writeFileSync(path.join(dir, p.slot + '.meta.json'), JSON.stringify({ at: now(), label: clean(b.label, 60), thumb }), { mode: 0o600 });
  return { saved: true, slot: p.slot, size: gz.length };
});
function binFile(uid, game, slot) { return path.join(SAVE_DIR, uid, game, slot + '.bin.gz'); }

/* ---------- Verlauf (10.3): überschriebene und gelöschte Stände bleiben eine Weile erhalten ----------
   <Konto>/<Spiel>/hist/<id>.(json|bin).gz + <id>.meta.json { at, kept, slot, label, thumb }.
   Höchstens HIST_MAX Versionen, HIST_BYTES je Spiel und HIST_DAYS Tage; vom Spielspeicher (sram) beim
   Überschreiben höchstens eine Version je SRAM_GAP, weil Spiele ihn sehr oft schreiben. */
const HIST_MAX = 10, HIST_BYTES = 200 * 1048576, HIST_DAYS = 30, SRAM_GAP = 30 * 60000;
const HIST_ID = /^h[a-z0-9]{6,30}$/;
function histDir(uid, game) { return path.join(SAVE_DIR, uid, game, 'hist'); }
function listHistory(uid, game) {
  const dir = histDir(uid, game), out = []; let files = [];
  try { files = fs.readdirSync(dir); } catch (e) { return out; }
  for (const f of files) {
    const m = /^(h[a-z0-9]{6,30})\.(json|bin)\.gz$/.exec(f); if (!m) continue;
    let meta = {}; try { meta = JSON.parse(fs.readFileSync(path.join(dir, m[1] + '.meta.json'), 'utf8')); } catch (e) { /* ohne Metadaten */ }
    const st = fs.statSync(path.join(dir, f));
    out.push({ id: m[1], kind: m[2], slot: SLOTS.includes(meta.slot) ? meta.slot : 'auto', at: meta.at || st.mtimeMs, kept: meta.kept || st.mtimeMs, label: meta.label || '', thumb: meta.thumb || null, size: st.size, file: path.join(dir, f) });
  }
  return out.sort((a, b) => b.kept - a.kept || b.at - a.at);
}
function removeHist(h) { try { fs.unlinkSync(h.file); } catch (e) { /* weg */ } try { fs.unlinkSync(path.join(path.dirname(h.file), h.id + '.meta.json')); } catch (e) { /* weg */ } }
function pruneHistory(uid, game) {
  const cut = now() - HIST_DAYS * 864e5; let bytes = 0;
  listHistory(uid, game).forEach((h, i) => { bytes += h.size; if (i >= HIST_MAX || h.kept < cut || (i > 0 && bytes > HIST_BYTES)) removeHist(h); });
  try { const d = histDir(uid, game); if (!fs.readdirSync(d).length) fs.rmdirSync(d); } catch (e) { /* nicht leer oder weg */ }
}
// Den jetzigen Inhalt eines Speicherplatzes in den Verlauf verschieben (vor dem Überschreiben, Löschen oder Wiederherstellen)
function keepHistory(uid, game, slot, force) {
  const dir = path.join(SAVE_DIR, uid, game), kind = fs.existsSync(binFile(uid, game, slot)) ? 'bin' : fs.existsSync(saveFile(uid, game, slot)) ? 'json' : null;
  if (!kind) return false;
  const main = kind === 'bin' ? binFile(uid, game, slot) : saveFile(uid, game, slot);
  let meta = {}; try { meta = JSON.parse(fs.readFileSync(path.join(dir, slot + '.meta.json'), 'utf8')); } catch (e) { /* ohne Metadaten */ }
  const at = meta.at || fs.statSync(main).mtimeMs;
  if (slot === 'sram' && !force) { const last = listHistory(uid, game).find((h) => h.slot === 'sram'); if (last && at - last.at < SRAM_GAP) return false; }
  const hd = histDir(uid, game); fs.mkdirSync(hd, { recursive: true, mode: 0o700 });
  const id = 'h' + Math.floor(now()).toString(36) + crypto.randomBytes(3).toString('hex');
  fs.renameSync(main, path.join(hd, id + '.' + kind + '.gz'));
  fs.writeFileSync(path.join(hd, id + '.meta.json'), JSON.stringify({ at, kept: now(), slot, label: meta.label || '', thumb: meta.thumb || null }), { mode: 0o600 });
  pruneHistory(uid, game); return true;
}
function historyBytes(uid) {
  let n = 0, games = []; try { games = fs.readdirSync(path.join(SAVE_DIR, uid)); } catch (e) { return 0; }
  for (const g of games) for (const h of listHistory(uid, g)) n += h.size;
  return n;
}
function userSaveBytes(uid) { return listSaves(uid).reduce((a, x) => a + x.size, 0) + historyBytes(uid); }
route('PUT', '/api/saves/:game/:slot/bin', { raw: true }, (req, u, b, res, p, url) => new Promise((resolve, reject) => {
  try { checkSaveArgs(p.game, p.slot); } catch (e) { req.resume(); return reject(e); }
  const MAX = 160 * 1048576; if (Number(req.headers['content-length'] || 0) > MAX) { req.resume(); return reject(new HttpError(413, 'Spielstand zu groß')); }
  if (userSaveBytes(u.id) > 2048 * 1048576) { req.resume(); return reject(new HttpError(409, 'Speicherplatz für Spielstände voll (2 GB pro Konto)')); }
  const dir = path.join(SAVE_DIR, u.id, p.game); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = binFile(u.id, p.game, p.slot), tmp = target + '.tmp';
  const gz = zlib.createGzip({ level: 6 }), out = fs.createWriteStream(tmp, { mode: 0o600 }); let size = 0, failed = false;
  req.on('data', (c) => { size += c.length; if (size > MAX && !failed) { failed = true; req.unpipe(gz); gz.destroy(); out.destroy(); try { fs.unlinkSync(tmp); } catch (e) { /* weg */ } reject(new HttpError(413, 'Spielstand zu groß')); } });
  req.pipe(gz).pipe(out);
  out.on('finish', () => {
    if (failed) return; if (!size) { fs.unlinkSync(tmp); return reject(new HttpError(400, 'Spielstand ist leer')); }
    keepHistory(u.id, p.game, p.slot);
    fs.renameSync(tmp, target); try { fs.unlinkSync(saveFile(u.id, p.game, p.slot)); } catch (e) { /* kein JSON-Stand */ }
    fs.writeFileSync(path.join(dir, p.slot + '.meta.json'), JSON.stringify({ at: now(), label: clean(url.searchParams.get('label'), 60), thumb: null, bytes: size }), { mode: 0o600 });
    resolve({ saved: true, slot: p.slot, size: fs.statSync(target).size, raw: size });
  });
  out.on('error', () => reject(new HttpError(500, 'Speichern fehlgeschlagen')));
}));
route('PUT', '/api/saves/:game/:slot/thumb', {}, (req, u, b, res, p) => {
  checkSaveArgs(p.game, p.slot); const mf = path.join(SAVE_DIR, u.id, p.game, p.slot + '.meta.json'); if (!fs.existsSync(mf)) fail(404, 'Kein Spielstand');
  if (typeof b.thumb !== 'string' || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(b.thumb) || b.thumb.length > 60000) fail(400, 'Vorschaubild ungültig');
  const m = JSON.parse(fs.readFileSync(mf, 'utf8')); m.thumb = b.thumb; fs.writeFileSync(mf, JSON.stringify(m), { mode: 0o600 }); return { ok: true };
});
route('GET', '/api/saves/:game/:slot/bin', {}, (req, u, b, res, p) => {
  checkSaveArgs(p.game, p.slot); const f = binFile(u.id, p.game, p.slot); if (!fs.existsSync(f)) fail(404, 'Kein Spielstand in diesem Speicherplatz');
  res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(f).pipe(zlib.createGunzip()).pipe(res); return undefined;
});
route('DELETE', '/api/saves/:game/:slot', {}, (req, u, b, res, p) => {
  checkSaveArgs(p.game, p.slot); let f = saveFile(u.id, p.game, p.slot); if (!fs.existsSync(f)) f = binFile(u.id, p.game, p.slot); if (!fs.existsSync(f)) fail(404, 'Kein Spielstand');
  keepHistory(u.id, p.game, p.slot, true); // gelöschte Stände landen im Verlauf (rückgängig machbar)
  try { fs.unlinkSync(f); } catch (e) { /* schon im Verlauf */ }
  try { fs.unlinkSync(path.join(path.dirname(f), p.slot + '.meta.json')); } catch (e) { /* ohne Metadaten */ } return { ok: true };
});
function findHist(u, p) {
  checkSaveArgs(p.game); if (!HIST_ID.test(p.hid)) fail(400, 'Verlaufseintrag ungültig');
  const h = listHistory(u.id, p.game).find((x) => x.id === p.hid); if (!h) fail(404, 'Verlaufseintrag nicht gefunden'); return h;
}
// Wiederherstellen: Der Inhalt des Ziel-Platzes wandert selbst in den Verlauf, der Eintrag bleibt erhalten
route('POST', '/api/saves/:game/history/:hid/restore', {}, (req, u, b, res, p) => {
  const h = findHist(u, p), slot = String(b.slot || h.slot); checkSaveArgs(p.game, slot);
  if ((slot === 'sram') !== (h.slot === 'sram')) fail(400, slot === 'sram' ? 'In den Spielspeicher passt nur ein Spielspeicher-Stand' : 'Ein Spielspeicher-Stand gehört in den Spielspeicher');
  const existing = listSaves(u.id); if (existing.length >= 60 && !existing.some((x) => x.game === p.game && x.slot === slot)) fail(409, 'Maximal 60 Spielstände pro Konto – bitte alte löschen');
  const dir = path.join(SAVE_DIR, u.id, p.game), tmp = path.join(dir, slot + '.restore.tmp');
  fs.copyFileSync(h.file, tmp);
  keepHistory(u.id, p.game, slot, true);
  const target = h.kind === 'bin' ? binFile(u.id, p.game, slot) : saveFile(u.id, p.game, slot), other = h.kind === 'bin' ? saveFile(u.id, p.game, slot) : binFile(u.id, p.game, slot);
  try { fs.unlinkSync(other); } catch (e) { /* keins */ }
  fs.renameSync(tmp, target);
  fs.writeFileSync(path.join(dir, slot + '.meta.json'), JSON.stringify({ at: now(), label: h.label, thumb: h.thumb, restoredFrom: h.at }), { mode: 0o600 });
  return { ok: true, slot };
});
route('DELETE', '/api/saves/:game/history/:hid', {}, (req, u, b, res, p) => { removeHist(findHist(u, p)); pruneHistory(u.id, p.game); return { ok: true }; });
// withHistory: auch den Verlauf (nur die vollständige Sicherung; die Server-Sicherung bleibt klein)
function savesSnapshot(withHistory) {
  const out = []; let users = []; try { users = fs.readdirSync(SAVE_DIR); } catch (e) { return out; }
  for (const uid of users) {
    for (const s of listSaves(uid)) {
      const dir = path.join(SAVE_DIR, uid, s.game);
      out.push({ uid, game: s.game, slot: s.slot, kind: s.kind, gz: fs.readFileSync(path.join(dir, s.slot + (s.kind === 'bin' ? '.bin.gz' : '.json.gz'))).toString('base64'), meta: (() => { try { return JSON.parse(fs.readFileSync(path.join(dir, s.slot + '.meta.json'), 'utf8')); } catch (e) { return {}; } })() });
    }
    if (!withHistory) continue;
    let games = []; try { games = fs.readdirSync(path.join(SAVE_DIR, uid)); } catch (e) { games = []; }
    for (const g of games) for (const h of listHistory(uid, g)) out.push({ uid, game: g, slot: h.slot, kind: h.kind, hist: h.id, gz: fs.readFileSync(h.file).toString('base64'), meta: { at: h.at, kept: h.kept, slot: h.slot, label: h.label, thumb: h.thumb } });
  }
  return out;
}
function restoreSaves(list) {
  fs.rmSync(SAVE_DIR, { recursive: true, force: true }); fs.mkdirSync(SAVE_DIR, { recursive: true, mode: 0o700 });
  for (const s of list || []) {
    if (!/^u[\w-]+$/.test(s.uid) || !GAME_KEY.test(s.game) || !SLOTS.includes(s.slot)) continue;
    if (s.hist !== undefined) {
      if (!HIST_ID.test(String(s.hist)) || (s.kind !== 'bin' && s.kind !== 'json')) continue;
      const hd = histDir(s.uid, s.game); fs.mkdirSync(hd, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(hd, s.hist + '.' + s.kind + '.gz'), Buffer.from(String(s.gz), 'base64'), { mode: 0o600 });
      fs.writeFileSync(path.join(hd, s.hist + '.meta.json'), JSON.stringify(s.meta || {}), { mode: 0o600 }); continue;
    }
    const dir = path.join(SAVE_DIR, s.uid, s.game); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir, s.slot + (s.kind === 'bin' ? '.bin.gz' : '.json.gz')), Buffer.from(String(s.gz), 'base64'), { mode: 0o600 });
    fs.writeFileSync(path.join(dir, s.slot + '.meta.json'), JSON.stringify(s.meta || {}), { mode: 0o600 });
  }
}

module.exports = { savesSnapshot, restoreSaves, listHistory, removeHist, HIST_DAYS };
