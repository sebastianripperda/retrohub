'use strict';
// Spielebibliothek: Routen für Spiele, Upload, URL-Download, Ordner-Import, Cover, Sammlungen, BIOS, Kerne; Migration aus 8.x
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { VERSION, DATA, SOURCES, SAVE_DIR } = require('./config');
const { store, D, newId, clean, log, RATINGS, audit } = require('./core');
const { HttpError, fail, route } = require('./http');
const { broadcast } = require('./realtime');
const { SYS_LIST, SYS, checkHeader, LIB_DIR, BIOS_DIR, IMPORT_DIR, safeName, extOf, installedCores, biosFile, biosMeta, sysView, lib, canSee, visibleGame, COVER_DIR, discFiles, gameView, within, filePath, findGame, newGame, shaExists, collections } = require('./games');
const { playStatus, playBlockedText } = require('./playtime');

// CRC32 und ZIP-Strom (Methode „store“, mit Datendeskriptor) für mehrteilige Spiele und BIOS-Pakete
const CRC_T = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
function crcUpdate(crc, buf) { let c = crc ^ -1; for (let i = 0; i < buf.length; i++) c = CRC_T[(c ^ buf[i]) & 0xFF] ^ (c >>> 8); return (c ^ -1) >>> 0; }
async function zipStream(entries, out) { // entries: [{name, path}]
  const central = []; let offset = 0, failed = null; out.on('error', (e) => { failed = e; });
  const write = (b) => new Promise((res, rej) => { if (failed) return rej(failed); offset += b.length; if (out.write(b)) res(); else out.once('drain', res); });
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8'), h = Buffer.alloc(30); const start = offset;
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0808, 6); h.writeUInt16LE(0, 8); h.writeUInt32LE(0, 10); h.writeUInt32LE(0, 14); h.writeUInt32LE(0, 18); h.writeUInt32LE(0, 22); h.writeUInt16LE(name.length, 26); h.writeUInt16LE(0, 28);
    await write(Buffer.concat([h, name]));
    let crc = 0, size = 0;
    const src = e.data ? [e.data] : fs.createReadStream(e.path, { highWaterMark: 1 << 20 });
    for await (const chunk of src) { crc = crcUpdate(crc, chunk); size += chunk.length; await write(chunk); }
    if (size >= 0xFFFFFFFF) throw new Error('Datei zu groß für ZIP');
    const dd = Buffer.alloc(16); dd.writeUInt32LE(0x08074b50, 0); dd.writeUInt32LE(crc, 4); dd.writeUInt32LE(size, 8); dd.writeUInt32LE(size, 12); await write(dd);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0808, 8); c.writeUInt16LE(0, 10); c.writeUInt32LE(0, 12); c.writeUInt32LE(crc, 16); c.writeUInt32LE(size, 20); c.writeUInt32LE(size, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(start, 42);
    central.push(Buffer.concat([c, name]));
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length, 8); end.writeUInt16LE(central.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  await write(cd); await write(end); out.end();
}
route('GET', '/api/systems', {}, () => { const ic = installedCores(); return { systems: SYS_LIST.map((s) => sysView(s, ic)), importDir: fs.existsSync(IMPORT_DIR) ? IMPORT_DIR : null }; });
route('GET', '/api/library', {}, (req, u) => { const ic = installedCores(); return { games: Object.values(lib()).filter((g) => canSee(u, g)).map((g) => gameView(g, ic)).sort((a, b) => a.title.localeCompare(b.title, 'de')) }; });
route('GET', '/api/library/:id/data', {}, async (req, u, b, res, p) => {
  if (u.role === 'child') { const st = playStatus(u); if (!st.allowed) fail(403, playBlockedText(st)); }
  const g = visibleGame(u, p.id); const files = g.files.map((f) => ({ name: f.name, path: filePath(f) }));
  for (const f of files) if (!fs.existsSync(f.path)) fail(404, 'Spieldatei fehlt: ' + f.name);
  const discs = discFiles(g);
  /* 9.7: ETag aus Spiel, Dateien, Größen und Änderungszeiten. Die App behält das Spiel (Cache-API) und fragt mit If-None-Match nach.
     Anmeldung, Freigabe und Spielzeit sind oben schon geprüft; erst danach antwortet der Server mit 304. */
  const tag = '"rh-' + crypto.createHash('sha256').update(JSON.stringify([g.id, files.map((f) => { const st = fs.statSync(f.path); return [f.name, st.size, Math.floor(st.mtimeMs)]; }), discs.length])).digest('base64url').slice(0, 27) + '"';
  const head = { 'Cache-Control': 'private, no-cache', ETag: tag };
  if (String(req.headers['if-none-match'] || '').split(/\s*,\s*/).includes(tag)) { res.writeHead(304, head); res.end(); return undefined; }
  if (discs.length > 1) files.unshift({ name: safeName(g.title) + '.m3u', data: Buffer.from(discs.map((f) => f.name).join('\n') + '\n', 'utf8') }); // Disc-Liste für den Disc-Wechsel
  if (files.length === 1) {
    res.writeHead(200, Object.assign({ 'Content-Type': 'application/octet-stream', 'Content-Length': fs.statSync(files[0].path).size, 'X-Game-File': encodeURIComponent(files[0].name) }, head));
    fs.createReadStream(files[0].path).pipe(res); return undefined;
  }
  res.writeHead(200, Object.assign({ 'Content-Type': 'application/zip', 'X-Game-File': encodeURIComponent(safeName(g.title) + '.zip') }, head));
  await zipStream(files, res); return undefined;
});
// Neues Spiel oder weitere Datei aus einem Datenstrom (Upload oder URL) anlegen
function ingest(u, src, q, stream, declared, origName) {
  return new Promise((resolve, reject) => {
    const sys = SYS[q.system]; if (!sys) return reject(new HttpError(400, 'System unbekannt'));
    const name = safeName(origName), ext = extOf(name);
    if (!sys.exts.includes(ext)) return reject(new HttpError(400, 'Dateiendung ' + (ext || '(keine)') + ' passt nicht zu ' + sys.name + ' (' + sys.exts.join(', ') + ')'));
    if (declared > sys.maxBytes) return reject(new HttpError(413, 'Datei größer als ' + sys.maxMB + ' MB'));
    const target = q.game ? findGame(q.game) : null; if (target && target.system !== sys.key) return reject(new HttpError(400, 'Spiel gehört zu einem anderen System'));
    fs.mkdirSync(LIB_DIR, { recursive: true, mode: 0o750 });
    const rel = crypto.randomBytes(8).toString('hex') + '-' + name, tmp = path.join(LIB_DIR, '.tmp-' + rel);
    const out = fs.createWriteStream(tmp, { mode: 0o640 }), hash = crypto.createHash('sha256'); let size = 0, head = Buffer.alloc(0), dead = false;
    const abort = (e) => { if (dead) return; dead = true; out.destroy(); try { fs.unlinkSync(tmp); } catch (x) { /* weg */ } stream.resume(); reject(e); };
    stream.on('data', (c) => {
      if (dead) return; size += c.length; if (size > sys.maxBytes) return abort(new HttpError(413, 'Datei größer als ' + sys.maxMB + ' MB'));
      if (head.length < 0x9000) head = Buffer.concat([head, c.slice(0, 0x9000 - head.length)]);
      hash.update(c); if (!out.write(c)) { stream.pause(); out.once('drain', () => stream.resume()); }
    });
    stream.on('error', () => abort(new HttpError(400, 'Übertragung abgebrochen')));
    stream.on('end', () => {
      if (dead) return;
      out.end(() => {
        if (!size) return abort(new HttpError(400, 'Datei ist leer'));
        if (!checkHeader(sys, ext, head)) return abort(new HttpError(400, 'Dateikopf passt nicht zu ' + sys.name + ' (' + ext + ')'));
        const sha = hash.digest('hex'); const dup = shaExists(sha);
        if (dup) return abort(new HttpError(409, 'Diese Datei ist bereits im Spiel „' + dup.title + '“'));
        fs.renameSync(tmp, path.join(LIB_DIR, rel));
        const g = target || newGame(u, sys, q.title || name.replace(/\.[^.]+$/, ''), q);
        g.files.push({ name, size, sha256: sha, src, path: rel });
        store.save(); audit(u, 'spiel-' + (target ? 'datei-ergänzt' : 'hinzugefügt'), g.title + ' (' + sys.name + ', ' + src + ', ' + Math.round(size / 1024) + ' KB)'); broadcast({ t: 'library' });
        resolve({ game: gameView(g) });
      });
    });
  });
}
const rightsOk = (v) => v === true || v === '1' || v === 'true';
route('POST', '/api/admin/library/upload', { role: 'admin', raw: true }, (req, u, b, res, p, url) => {
  const q = Object.fromEntries(url.searchParams);
  if (!rightsOk(q.rights)) { req.resume(); fail(400, 'Bitte bestätigen, dass du die Rechte an dieser Datei besitzt'); }
  return ingest(u, 'upload', q, req, Number(req.headers['content-length'] || 0), q.filename);
});
// Download von einer URL (Hintergrundauftrag mit Fortschritt)
const jobs = new Map();
function blockedHost(h) { return /^(localhost|127\.|0\.|\[?::1\]?$|169\.254\.)/i.test(h); }
function fetchUrl(url, redirects) {
  return new Promise((resolve, reject) => {
    let u2; try { u2 = new URL(url); } catch (e) { return reject(new Error('Ungültige URL')); }
    if (!/^https?:$/.test(u2.protocol)) return reject(new Error('Nur http:// und https:// sind erlaubt'));
    if (blockedHost(u2.hostname)) return reject(new Error('Adressen dieses Servers sind nicht erlaubt'));
    const mod = u2.protocol === 'https:' ? require('https') : http;
    const r = mod.get(u2, { headers: { 'User-Agent': 'RetroHub/' + VERSION }, timeout: 30000 }, (resp) => {
      if ([301, 302, 303, 307, 308].includes(resp.statusCode) && resp.headers.location) { resp.resume(); if ((redirects || 0) >= 5) return reject(new Error('Zu viele Weiterleitungen')); return resolve(fetchUrl(new URL(resp.headers.location, u2).toString(), (redirects || 0) + 1)); }
      if (resp.statusCode !== 200) { resp.resume(); return reject(new Error('Server antwortet mit HTTP ' + resp.statusCode)); }
      let name = ''; const cd = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(resp.headers['content-disposition'] || ''); if (cd) { try { name = decodeURIComponent(cd[1]); } catch (e) { name = cd[1]; } }
      if (!name) name = decodeURIComponent(path.basename(u2.pathname) || 'download');
      resolve({ resp, name, total: Number(resp.headers['content-length'] || 0) });
    });
    r.on('timeout', () => r.destroy(new Error('Zeitüberschreitung'))); r.on('error', reject);
  });
}
route('POST', '/api/admin/library/url', { role: 'admin' }, (req, u, b) => {
  if (!rightsOk(b.rights)) fail(400, 'Bitte bestätigen, dass du die Rechte an dieser Datei besitzt');
  if (!SYS[b.system]) fail(400, 'System unbekannt');
  const id = 'j' + crypto.randomBytes(6).toString('hex'); const job = { id, state: 'läuft', received: 0, total: 0, url: clean(b.url, 500), error: null, game: null }; jobs.set(id, job);
  fetchUrl(String(b.url || '')).then(({ resp, name, total }) => {
    job.total = total; job.name = name; resp.on('data', (c) => { job.received += c.length; });
    return ingest(u, 'url', { system: b.system, title: b.title, desc: b.desc, players: b.players, game: b.game }, resp, total, b.filename || name);
  }).then((r) => { job.state = 'fertig'; job.game = r.game; }, (e) => { job.state = 'fehler'; job.error = e.message; });
  audit(u, 'url-download-gestartet', job.url); return { job };
});
route('GET', '/api/admin/jobs/:id', { role: 'admin' }, (req, u, b, res, p) => { const j = jobs.get(p.id); if (!j) fail(404, 'Auftrag unbekannt'); return { job: j }; });
// Ordner-Import (z. B. NAS-Freigabe per Bind-Mount, nur lesend)
route('GET', '/api/admin/import/scan', { role: 'admin' }, () => {
  const base = path.resolve(IMPORT_DIR); if (!fs.existsSync(base)) return { available: false, dir: IMPORT_DIR, files: [] };
  const known = new Map(); for (const g of Object.values(lib())) for (const f of g.files) if (f.src === 'folder') known.set(f.path, g.id);
  const out = []; let count = 0;
  (function walk(d, depth) {
    if (depth > 8 || count > 20000) return;
    let ents = []; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      if (e.name.startsWith('.')) continue; const pth = path.join(d, e.name); count++;
      if (e.isDirectory()) walk(pth, depth + 1);
      else if (e.isFile()) {
        const ext = extOf(e.name), systems = SYS_LIST.filter((s) => s.exts.includes(ext)).map((s) => s.key); if (!systems.length) continue;
        const rel = path.relative(base, pth); let size = 0; try { size = fs.statSync(pth).size; } catch (x) { continue; }
        out.push({ path: rel, name: e.name, size, ext, systems, imported: known.has(rel) ? known.get(rel) : null });
      }
    }
  }(base, 0));
  return { available: true, dir: IMPORT_DIR, files: out.slice(0, 5000), truncated: out.length > 5000 };
});
async function hashFile(p) { const h = crypto.createHash('sha256'); for await (const c of fs.createReadStream(p, { highWaterMark: 1 << 20 })) h.update(c); return h.digest('hex'); }
function readHead(p) { const fd = fs.openSync(p, 'r'); try { const b = Buffer.alloc(0x9000); const n = fs.readSync(fd, b, 0, b.length, 0); return b.slice(0, n); } finally { fs.closeSync(fd); } }
function cueCompanions(abs, rel) {
  try { const txt = fs.readFileSync(abs, 'utf8'); const out = []; for (const m of txt.matchAll(/^\s*FILE\s+"?([^"\r\n]+?)"?\s+\w+\s*$/gmi)) { const r = path.join(path.dirname(rel), m[1]); if (!out.includes(r)) out.push(r); } return out; } catch (e) { return []; }
}
route('POST', '/api/admin/import', { role: 'admin' }, async (req, u, b) => {
  if (!rightsOk(b.rights)) fail(400, 'Bitte bestätigen, dass du die Rechte an diesen Dateien besitzt');
  const base = path.resolve(IMPORT_DIR); if (!fs.existsSync(base)) fail(400, 'Kein Import-Ordner eingebunden');
  const items = Array.isArray(b.items) ? b.items.slice(0, 500) : []; const done = [], errors = [];
  for (const it of items) {
    try {
      const sys = SYS[it.system]; if (!sys) throw new Error('System unbekannt');
      const abs = within(base, String(it.path || '')); if (!abs || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new Error('Datei nicht gefunden');
      const rel = path.relative(base, abs), ext = extOf(abs); if (!sys.exts.includes(ext)) throw new Error('Endung passt nicht zu ' + sys.name);
      const parts = [rel].concat(ext === '.cue' ? cueCompanions(abs, rel) : []);
      const files = [];
      for (const r of parts) {
        const a = within(base, r); if (!a || !fs.existsSync(a)) throw new Error('Zugehörige Datei fehlt: ' + r);
        const size = fs.statSync(a).size; if (size > sys.maxBytes) throw new Error(path.basename(r) + ' größer als ' + sys.maxMB + ' MB');
        if (r === rel && !checkHeader(sys, ext, readHead(a))) throw new Error('Dateikopf passt nicht zu ' + sys.name);
        const sha = await hashFile(a); const dup = shaExists(sha); if (dup) throw new Error('Bereits vorhanden im Spiel „' + dup.title + '“');
        files.push({ name: path.basename(r), size, sha256: sha, src: 'folder', path: r });
      }
      const g = newGame(u, sys, it.title || path.basename(rel).replace(/\.[^.]+$/, ''), it); g.files = files; done.push(gameView(g));
    } catch (e) { errors.push({ path: it.path, error: e.message }); }
  }
  store.save(); if (done.length) { audit(u, 'ordner-import', done.length + ' Spiele'); broadcast({ t: 'library' }); }
  return { imported: done, errors };
});
route('PATCH', '/api/admin/library/:id', { role: 'admin' }, (req, u, b, res, p) => {
  const g = findGame(p.id);
  if (b.title !== undefined) g.title = clean(b.title, 60) || g.title;
  if (b.desc !== undefined) g.desc = clean(b.desc, 300);
  if (b.players !== undefined) g.players = Math.max(1, Math.min(8, Number(b.players) || 1));
  if (b.year !== undefined) { const y = b.year === null || b.year === '' ? null : Number(b.year); if (y !== null && (!Number.isInteger(y) || y < 1970 || y > 2100)) fail(400, 'Jahr ungültig'); g.year = y; }
  if (b.genre !== undefined) g.genre = clean(b.genre, 40);
  if (b.collections !== undefined) { if (!Array.isArray(b.collections)) fail(400, 'Sammlungen als Liste erwartet'); g.collections = [...new Set(b.collections.map(String).filter((id) => collections()[id]))]; }
  if (b.rating !== undefined) { const r = b.rating === null || b.rating === '' ? null : Number(b.rating); if (r !== null && !RATINGS.includes(r)) fail(400, 'Freigabe muss 0, 6, 12, 16 oder 18 sein'); g.rating = r; }
  store.save(); broadcast({ t: 'library' }); return { game: gameView(g) };
});
// Cover (PNG, JPEG, WebP bis 2 MB) – Dateikopf wird geprüft
const IMG = { png: { mime: 'image/png', ok: (b) => b.slice(0, 8).toString('hex') === '89504e470d0a1a0a' }, jpg: { mime: 'image/jpeg', ok: (b) => b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF }, webp: { mime: 'image/webp', ok: (b) => b.slice(0, 4).toString('binary') === 'RIFF' && b.slice(8, 12).toString('binary') === 'WEBP' } };
/* Sammlungen (9.5): eigene Sammlungen der Admins; Zuordnung am Spiel (g.collections) */
function collView(c, u) { return { id: c.id, name: c.name, games: Object.values(lib()).filter((g) => (g.collections || []).includes(c.id) && canSee(u, g)).map((g) => g.id) }; }
route('GET', '/api/collections', {}, (req, u) => ({ collections: Object.values(collections()).map((c) => collView(c, u)).filter((c) => u.role !== 'child' || c.games.length).sort((a, b) => a.name.localeCompare(b.name, 'de')) }));
function collName(b, except) {
  const name = clean(b.name, 40); if (!name) fail(400, 'Name fehlt');
  if (Object.values(collections()).some((c) => c.id !== except && c.name.toLowerCase() === name.toLowerCase())) fail(409, 'Diese Sammlung gibt es schon');
  return name;
}
route('POST', '/api/admin/collections', { role: 'admin' }, (req, u, b) => {
  if (Object.keys(collections()).length >= 100) fail(400, 'Höchstens 100 Sammlungen');
  const c = { id: newId('c'), name: collName(b) }; collections()[c.id] = c; store.save(); audit(u, 'sammlung-angelegt', c.name); broadcast({ t: 'library' }); return { collection: collView(c, u) };
});
route('PATCH', '/api/admin/collections/:id', { role: 'admin' }, (req, u, b, res, p) => {
  const c = collections()[p.id]; if (!c) fail(404, 'Sammlung nicht gefunden'); c.name = collName(b, c.id); store.save(); broadcast({ t: 'library' }); return { collection: collView(c, u) };
});
route('DELETE', '/api/admin/collections/:id', { role: 'admin' }, (req, u, b, res, p) => {
  const c = collections()[p.id]; if (!c) fail(404, 'Sammlung nicht gefunden');
  for (const g of Object.values(lib())) if (g.collections) g.collections = g.collections.filter((x) => x !== c.id);
  delete collections()[c.id]; store.save(); audit(u, 'sammlung-gelöscht', c.name); broadcast({ t: 'library' }); return { ok: true };
});
// Cover-Dateien eines Spiels entfernen (großes Bild und Vorschaubild)
function dropCover(g) {
  if (!g.cover) return;
  for (const f of [g.cover.file, g.cover.thumb && g.cover.thumb.file]) if (f) { try { fs.unlinkSync(path.join(COVER_DIR(), f)); } catch (e) { /* weg */ } }
}
/* Cover hochladen; mit ?thumb=1 das Vorschaubild (9.7, höchstens 300 KB) zum vorhandenen Cover.
   Das Vorschaubild erzeugt der Browser (Canvas), der Server braucht dafür keine Bildbibliothek. */
route('POST', '/api/admin/library/:id/cover', { role: 'admin', raw: true }, (req, u, b, res, p, url) => new Promise((resolve, reject) => {
  let g; try { g = findGame(p.id); } catch (e) { req.resume(); return reject(e); }
  const thumb = url.searchParams.get('thumb') === '1', max = thumb ? 300 * 1024 : 2 * 1048576;
  if (thumb && !g.cover) { req.resume(); return reject(new HttpError(409, 'Erst ein Cover speichern')); }
  const chunks = []; let size = 0, dead = false;
  req.on('data', (c) => { if (dead) return; size += c.length; if (size > max) { dead = true; req.resume(); reject(new HttpError(413, thumb ? 'Vorschaubild größer als 300 KB' : 'Cover größer als 2 MB')); return; } chunks.push(c); });
  req.on('end', () => {
    if (dead) return; const buf = Buffer.concat(chunks); const kind = Object.keys(IMG).find((k) => IMG[k].ok(buf));
    if (!kind) return reject(new HttpError(400, 'Cover muss PNG, JPEG oder WebP sein'));
    fs.mkdirSync(COVER_DIR(), { recursive: true, mode: 0o750 });
    const file = g.id + '-' + crypto.randomBytes(4).toString('hex') + (thumb ? '-t.' : '.') + kind; fs.writeFileSync(path.join(COVER_DIR(), file), buf, { mode: 0o640 });
    if (thumb) {
      if (g.cover.thumb) { try { fs.unlinkSync(path.join(COVER_DIR(), g.cover.thumb.file)); } catch (e) { /* weg */ } }
      g.cover.thumb = { file, mime: IMG[kind].mime };
    } else { dropCover(g); g.cover = { file, mime: IMG[kind].mime, v: crypto.randomBytes(4).toString('hex') }; }
    store.save(); broadcast({ t: 'library' }); resolve({ game: gameView(g) });
  });
}));
route('DELETE', '/api/admin/library/:id/cover', { role: 'admin' }, (req, u, b, res, p) => {
  const g = findGame(p.id); if (g.cover) { dropCover(g); delete g.cover; store.save(); broadcast({ t: 'library' }); }
  return { game: gameView(g) };
});
// ?s=t liefert das Vorschaubild, falls vorhanden; Adressen mit ?v=<Version> ändern sich bei jedem neuen Cover und dürfen lange im Browser bleiben
route('GET', '/api/library/:id/cover', {}, (req, u, b, res, p, url) => {
  const g = visibleGame(u, p.id); if (!g.cover) fail(404, 'Kein Cover');
  const pick = url.searchParams.get('s') === 't' && g.cover.thumb ? g.cover.thumb : g.cover;
  const f = path.join(COVER_DIR(), pick.file); if (!fs.existsSync(f)) fail(404, 'Kein Cover');
  res.writeHead(200, { 'Content-Type': pick.mime, 'Content-Length': fs.statSync(f).size, 'Cache-Control': url.searchParams.get('v') === g.cover.v ? 'private, max-age=2592000' : 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
  fs.createReadStream(f).pipe(res); return undefined;
});
// Discs zusammenführen: Dateien eines anderen Spiels desselben Systems übernehmen
route('POST', '/api/admin/library/:id/merge', { role: 'admin' }, (req, u, b, res, p) => {
  const g = findGame(p.id), o = findGame(b.from);
  if (g.id === o.id) fail(400, 'Ein Spiel kann nicht mit sich selbst zusammengeführt werden');
  if (g.system !== o.system) fail(400, 'Nur Spiele desselben Systems lassen sich zusammenführen');
  g.files = g.files.concat(o.files); dropCover(o);
  delete lib()[String(o.id)];
  try { for (const uid of fs.readdirSync(SAVE_DIR)) { const from = path.join(SAVE_DIR, uid, 'g' + o.id), to = path.join(SAVE_DIR, uid, 'g' + g.id); if (fs.existsSync(from) && !fs.existsSync(to)) fs.renameSync(from, to); } } catch (e) { /* keine Spielstände */ }
  store.save(); audit(u, 'spiele-zusammengeführt', o.title + ' → ' + g.title); broadcast({ t: 'library' }); return { game: gameView(g) };
});
route('DELETE', '/api/admin/library/:id', { role: 'admin' }, (req, u, b, res, p) => {
  const g = findGame(p.id);
  dropCover(g);
  for (const f of g.files) if (f.src !== 'folder') { try { fs.unlinkSync(path.join(LIB_DIR, f.path)); } catch (e) { /* weg */ } }
  delete lib()[String(g.id)]; store.save(); audit(u, 'spiel-entfernt', g.title); broadcast({ t: 'library' }); return { ok: true };
});
// BIOS je System (als ZIP mit Originaldateinamen an den Emulator geliefert)
route('GET', '/api/bios/:system', {}, async (req, u, b, res, p) => {
  const bm = biosMeta(p.system); if (!SYS[p.system] || !bm || !fs.existsSync(biosFile(p.system))) fail(404, 'Kein BIOS für dieses System');
  res.writeHead(200, { 'Content-Type': 'application/zip', 'Cache-Control': 'private, max-age=3600' });
  if (extOf(bm.filename) === '.zip') { fs.createReadStream(biosFile(p.system)).pipe(res); return undefined; }
  await zipStream([{ name: bm.filename, path: biosFile(p.system) }], res); return undefined;
});
route('POST', '/api/admin/bios/:system', { role: 'admin', raw: true }, (req, u, b, res, p, url) => new Promise((resolve, reject) => {
  const sys = SYS[p.system]; if (!sys) { req.resume(); return reject(new HttpError(404, 'System unbekannt')); }
  if (!rightsOk(url.searchParams.get('rights'))) { req.resume(); return reject(new HttpError(400, 'Bitte bestätigen, dass du die Rechte an dieser BIOS-Datei besitzt')); }
  const filename = safeName(url.searchParams.get('filename')); fs.mkdirSync(BIOS_DIR, { recursive: true, mode: 0o750 });
  const tmp = biosFile(p.system) + '.tmp', out = fs.createWriteStream(tmp, { mode: 0o640 }), hash = crypto.createHash('sha256'); let size = 0, dead = false;
  req.on('data', (c) => { if (dead) return; size += c.length; if (size > 64 * 1048576) { dead = true; out.destroy(); try { fs.unlinkSync(tmp); } catch (e) { /* weg */ } req.resume(); reject(new HttpError(413, 'BIOS größer als 64 MB')); return; } hash.update(c); out.write(c); });
  req.on('end', () => { if (dead) return; out.end(() => { if (!size) { fs.unlinkSync(tmp); return reject(new HttpError(400, 'Datei ist leer')); } fs.renameSync(tmp, biosFile(p.system)); const meta = { filename, size, sha256: hash.digest('hex'), at: new Date().toISOString() }; fs.writeFileSync(path.join(BIOS_DIR, p.system + '.json'), JSON.stringify(meta), { mode: 0o640 }); audit(u, 'bios-hochgeladen', sys.name + ': ' + filename); broadcast({ t: 'library' }); resolve({ bios: meta }); }); });
}));
route('DELETE', '/api/admin/bios/:system', { role: 'admin' }, (req, u, b, res, p) => {
  if (!SYS[p.system]) fail(404, 'System unbekannt'); for (const f of [biosFile(p.system), path.join(BIOS_DIR, p.system + '.json')]) { try { fs.unlinkSync(f); } catch (e) { /* weg */ } }
  audit(u, 'bios-entfernt', p.system); broadcast({ t: 'library' }); return { ok: true };
});
// Emulator-Kerne (aus games/sources.json) – Liste und Nachladen
route('GET', '/api/admin/cores', { role: 'admin' }, () => {
  let src = []; try { src = JSON.parse(fs.readFileSync(SOURCES, 'utf8')).emulators || []; } catch (e) { src = []; }
  const ic = installedCores();
  return { packages: src.map((e) => ({ id: e.id, title: e.title, core: e.core || null, license: e.license, sizeMB: e.size ? Math.round(e.size / 104857.6) / 10 : null, installed: e.core ? ic.cores.has(e.core) : ic.ui, systems: SYS_LIST.filter((s) => s.core === e.core || s.altCore === e.core).map((s) => s.name + (s.altCore === e.core ? ' (schnell)' : '')) })) };
});


/* Migration aus 8.x: eigene, hochgeladene ROMs werden Spiele der neuen Bibliothek (inkl. Spielstände) */
function migrateUploads() {
  const old = D().roms || {}; const keys = Object.keys(old); if (!keys.length) { delete D().roms; delete D().romsHidden; return; }
  const legacy = { nes: '.nes', gb: '.gb', gba: '.gba', nds: '.nds', psp: '.iso' };
  fs.mkdirSync(LIB_DIR, { recursive: true, mode: 0o750 });
  for (const k of keys) {
    const r = old[k]; const sys = SYS[r.system]; const src = path.join(DATA, 'roms', r.id + (r.ext || legacy[r.system] || ''));
    if (!sys || !fs.existsSync(src)) continue;
    const name = safeName(r.title) + (r.ext || legacy[r.system] || ''), rel = crypto.randomBytes(8).toString('hex') + '-' + name;
    fs.renameSync(src, path.join(LIB_DIR, rel));
    const g = newGame({ id: r.addedBy }, sys, r.title, { desc: r.desc, players: (r.players || [1, 1])[1] }); g.files.push({ name, size: r.size, sha256: r.sha256, src: 'upload', path: rel });
    try { for (const uid of fs.readdirSync(SAVE_DIR)) { const from = path.join(SAVE_DIR, uid, 'rom-' + r.id); if (fs.existsSync(from)) fs.renameSync(from, path.join(SAVE_DIR, uid, 'g' + g.id)); } } catch (e) { /* keine Spielstände */ }
    log('Migriert: ' + r.title + ' → Spiel ' + g.id);
  }
  delete D().roms; delete D().romsHidden; store.save();
}

module.exports = { migrateUploads };
