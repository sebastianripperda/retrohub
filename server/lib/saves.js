'use strict';
// Spielstände je Konto und Spiel (JSON und Binär, gzip), Sichern und Wiederherstellen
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
  const tmp = saveFile(u.id, p.game, p.slot) + '.tmp'; fs.writeFileSync(tmp, gz, { mode: 0o600 }); fs.renameSync(tmp, saveFile(u.id, p.game, p.slot));
  const thumb = typeof b.thumb === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(b.thumb) && b.thumb.length < 40000 ? b.thumb : null;
  fs.writeFileSync(path.join(dir, p.slot + '.meta.json'), JSON.stringify({ at: now(), label: clean(b.label, 60), thumb }), { mode: 0o600 });
  return { saved: true, slot: p.slot, size: gz.length };
});
function binFile(uid, game, slot) { return path.join(SAVE_DIR, uid, game, slot + '.bin.gz'); }
function userSaveBytes(uid) { return listSaves(uid).reduce((a, x) => a + x.size, 0); }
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
  fs.unlinkSync(f); try { fs.unlinkSync(path.join(path.dirname(f), p.slot + '.meta.json')); } catch (e) { /* ohne Metadaten */ } return { ok: true };
});
function savesSnapshot() {
  const out = []; let users = []; try { users = fs.readdirSync(SAVE_DIR); } catch (e) { return out; }
  for (const uid of users) for (const s of listSaves(uid)) {
    const dir = path.join(SAVE_DIR, uid, s.game);
    out.push({ uid, game: s.game, slot: s.slot, kind: s.kind, gz: fs.readFileSync(path.join(dir, s.slot + (s.kind === 'bin' ? '.bin.gz' : '.json.gz'))).toString('base64'), meta: (() => { try { return JSON.parse(fs.readFileSync(path.join(dir, s.slot + '.meta.json'), 'utf8')); } catch (e) { return {}; } })() });
  }
  return out;
}
function restoreSaves(list) {
  fs.rmSync(SAVE_DIR, { recursive: true, force: true }); fs.mkdirSync(SAVE_DIR, { recursive: true, mode: 0o700 });
  for (const s of list || []) {
    if (!/^u[\w-]+$/.test(s.uid) || !GAME_KEY.test(s.game) || !SLOTS.includes(s.slot)) continue;
    const dir = path.join(SAVE_DIR, s.uid, s.game); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir, s.slot + (s.kind === 'bin' ? '.bin.gz' : '.json.gz')), Buffer.from(String(s.gz), 'base64'), { mode: 0o600 });
    fs.writeFileSync(path.join(dir, s.slot + '.meta.json'), JSON.stringify(s.meta || {}), { mode: 0o600 });
  }
}

module.exports = { savesSnapshot, restoreSaves };
