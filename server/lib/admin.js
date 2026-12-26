'use strict';
// Administration: Konten, Einstellungen, Protokoll, Systemstatus, Sicherung/Wiederherstellung (JSON und TAR), Emulatoren nachladen
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { VERSION, DATA, SOURCES, GAMES_TOOL } = require('./config');
const { store, D, now, newId, clean, log, COLORS, pub, audit } = require('./core');
const { HttpError, fail, route } = require('./http');
const { hashPw, killSessions, validName, validPw, deleteUser } = require('./auth');
const { sockets, userSockets, couches, netRooms, broadcast, closeCouch } = require('./realtime');
const { LIB_DIR, BIOS_DIR, installedCores, lib, COVER_DIR } = require('./games');
const { savesSnapshot, restoreSaves } = require('./saves');

/* Server-Sicherung mit Spielständen (seit 10.2). Obergrenze, damit die Datei unter der Upload-Grenze von 50 MB bleibt;
   darüber enthält die Sicherung nur Konten und Einstellungen und vermerkt savesOmitted. */
const SAVES_BACKUP_MAX = 32 * 1024 * 1024;
function serverBackup(reason) {
  const saves = savesSnapshot(); const size = saves.reduce((a, x) => a + x.gz.length, 0);
  return store.backup(reason, size <= SAVES_BACKUP_MAX ? { version: VERSION, saves } : { version: VERSION, savesOmitted: saves.length });
}

/* Administration */
const admins = () => Object.values(D().users).filter((x) => x.role === 'admin' && !x.disabled);
route('GET', '/api/admin/users', { role: 'admin' }, () => ({ users: Object.values(D().users).map((x) => Object.assign(pub(x), { disabled: !!x.disabled, createdAt: x.createdAt, lastLogin: x.lastLogin || null, online: userSockets.has(x.id) })) }));
route('POST', '/api/admin/users', { role: 'admin' }, async (req, u, b) => {
  const role = ['user', 'admin'].includes(b.role) ? b.role : 'user';
  const nu = { id: newId('u'), name: validName(b.name), display: clean(b.display, 24) || String(b.name), role, pwHash: await hashPw(validPw(b.password, 8)), color: COLORS[crypto.randomInt(COLORS.length)], createdAt: new Date().toISOString(), disabled: false };
  D().users[nu.id] = nu; store.save(); audit(u, 'konto-angelegt', nu.name + ' (' + role + ')'); return { user: pub(nu) };
});
route('PATCH', '/api/admin/users/:id', { role: 'admin' }, async (req, u, b, res, p) => {
  const t = D().users[p.id]; if (!t) fail(404, 'Konto nicht gefunden'); let temp = null;
  if (b.role !== undefined) {
    if (!['user', 'admin'].includes(b.role) || t.role === 'child') fail(400, 'Rolle nicht erlaubt');
    if (t.role === 'admin' && !t.disabled && b.role !== 'admin' && admins().length <= 1) fail(409, 'Der letzte Admin kann nicht herabgestuft werden');
    t.role = b.role; audit(u, 'rolle-geändert', t.name + ' → ' + b.role);
  }
  if (b.disabled !== undefined) {
    if (t.id === u.id) fail(409, 'Du kannst dich nicht selbst sperren');
    if (b.disabled && t.role === 'admin' && !t.disabled && admins().length <= 1) fail(409, 'Der letzte Admin kann nicht gesperrt werden');
    t.disabled = !!b.disabled; if (t.disabled) killSessions(t.id); audit(u, t.disabled ? 'konto-gesperrt' : 'konto-entsperrt', t.name);
  }
  if (b.display !== undefined) { const dsp = clean(b.display, 24); if (!dsp) fail(400, 'Anzeigename fehlt'); audit(u, 'anzeigename-geändert', t.name + ': ' + t.display + ' → ' + dsp); t.display = dsp; }
  if (b.resetPassword) {
    temp = crypto.randomBytes(9).toString('base64url'); t.pwHash = await hashPw(temp); killSessions(t.id); audit(u, 'passwort-zurückgesetzt', t.name);
  }
  store.save(); return { user: pub(t), tempPassword: temp };
});
route('DELETE', '/api/admin/users/:id', { role: 'admin' }, (req, u, b, res, p) => {
  const t = D().users[p.id]; if (!t) fail(404, 'Konto nicht gefunden'); if (t.id === u.id) fail(409, 'Du kannst dich nicht selbst löschen');
  if (t.role === 'admin' && !t.disabled && admins().length <= 1) fail(409, 'Der letzte Admin kann nicht gelöscht werden');
  deleteUser(t); audit(u, 'konto-gelöscht', t.name); return { ok: true };
});
route('GET', '/api/admin/settings', { role: 'admin' }, () => D().settings);
route('PUT', '/api/admin/settings', { role: 'admin' }, (req, u, b) => {
  if (b.registration !== undefined) { if (!['open', 'closed'].includes(b.registration)) fail(400, 'Wert ungültig'); D().settings.registration = b.registration; audit(u, 'registrierung', b.registration); }
  store.save(); return D().settings;
});
route('GET', '/api/admin/audit', { role: 'admin' }, () => ({ audit: D().audit.slice(-200).reverse() }));
route('GET', '/api/admin/system', { role: 'admin' }, () => {
  let disk = null;
  try { if (fs.statfsSync) { const s = fs.statfsSync(DATA); disk = { total: s.blocks * s.bsize, free: s.bavail * s.bsize }; } } catch (e) { /* nicht unterstützt */ }
  return {
    version: VERSION, node: process.version, uptime: Math.round(process.uptime()), hostname: os.hostname(),
    memory: { rss: process.memoryUsage().rss, total: os.totalmem(), free: os.freemem() }, load: os.loadavg(), disk,
    users: Object.keys(D().users).length, online: userSockets.size, sockets: sockets.size, couches: couches.size, netplayRooms: netRooms.size,
    games: Object.keys(lib()).length, cores: installedCores().cores.size, backups: store.listBackups().slice(0, 5)
  };
});
route('GET', '/api/admin/backup', { role: 'admin' }, (req, u, b, res) => {
  const name = serverBackup('download'); audit(u, 'backup-erstellt', name);
  const body = JSON.stringify({ app: 'RetroHub', kind: 'server-backup', version: VERSION, createdAt: new Date().toISOString(), data: store.snapshot(false), saves: savesSnapshot() });
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Disposition': 'attachment; filename="' + name + '"' });
  res.end(body); return undefined;
});
route('POST', '/api/admin/backups', { role: 'admin' }, (req, u) => { const name = serverBackup('manuell'); audit(u, 'backup-erstellt', name); return { name, backups: store.listBackups() }; });
function validateBackup(b) {
  const d = b && b.data;
  if (!b || b.app !== 'RetroHub' || b.kind !== 'server-backup' || !d || typeof d.users !== 'object' || !Array.isArray(d.friendships)) fail(400, 'Datei ist kein RetroHub-Server-Backup');
  if (!Object.values(d.users).some((x) => x && x.role === 'admin' && !x.disabled)) fail(400, 'Backup enthält kein aktives Admin-Konto');
  return d;
}
route('POST', '/api/admin/restore', { role: 'admin', limit: 50 * 1024 * 1024 }, (req, u, b) => {
  const d = b && b.data;
  if (!b || b.app !== 'RetroHub' || b.kind !== 'server-backup' || !d || typeof d.users !== 'object' || !Array.isArray(d.friendships)) fail(400, 'Datei ist kein RetroHub-Server-Backup');
  if (!Object.values(d.users).some((x) => x && x.role === 'admin' && !x.disabled)) fail(400, 'Backup enthält kein aktives Admin-Konto');
  const before = serverBackup('vor-restore');
  store.replace(d); if (Array.isArray(b.saves)) restoreSaves(b.saves); audit(u, 'restore', 'Sicherung vorher: ' + before + (Array.isArray(b.saves) ? ', ' + b.saves.length + ' Spielstände' : ''));
  for (const ws of sockets.keys()) ws.close(4002, 'Daten wiederhergestellt');
  for (const c of [...couches.values()]) closeCouch(c);
  return { ok: true, backupBefore: before, users: Object.keys(d.users).length };
});
/* ---------- Vollständige Sicherung: TAR mit Daten, Spielständen, Spieldateien, Covern und BIOS ---------- */
function tarHeader(name, size, type) {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100, 'utf8'); h.write('0000640\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116);
  h.write(size.toString(8).padStart(11, '0') + '\0', 124); h.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0', 136);
  h.write('        ', 148); h.write(type, 156); h.write('ustar\0', 257); h.write('00', 263);
  let sum = 0; for (const x of h) sum += x; h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148); return h;
}
function paxRecord(key, val) {
  const base = Buffer.byteLength(' ' + key + '=' + val + '\n'); let len = base + String(base).length;
  if (String(len).length !== String(base).length) len = base + String(len).length;
  return Buffer.from(len + ' ' + key + '=' + val + '\n', 'utf8');
}
const pad512 = (n) => Buffer.alloc((512 - (n % 512)) % 512);
async function tarStream(entries, out) { // entries: [{name, path}|{name, data}]
  let failed = null; out.on('error', (e) => { failed = e; });
  const write = (b) => new Promise((res, rej) => { if (failed) return rej(failed); if (out.write(b)) res(); else out.once('drain', res); });
  for (const e of entries) {
    const size = e.data ? e.data.length : fs.statSync(e.path).size;
    if (Buffer.byteLength(e.name) > 99) { const rec = paxRecord('path', e.name); await write(tarHeader('PaxHeader/' + crypto.randomBytes(4).toString('hex'), rec.length, 'x')); await write(rec); await write(pad512(rec.length)); }
    await write(tarHeader(Buffer.byteLength(e.name) > 99 ? e.name.slice(-90) : e.name, size, '0'));
    if (e.data) await write(e.data); else for await (const c of fs.createReadStream(e.path, { highWaterMark: 1 << 20 })) await write(c);
    await write(pad512(size));
  }
  await write(Buffer.alloc(1024)); out.end();
}
// Vollständige Sicherung: Spielstände samt Verlauf (10.3)
function backupJson() { return Buffer.from(JSON.stringify({ app: 'RetroHub', kind: 'server-backup', version: VERSION, createdAt: new Date().toISOString(), data: store.snapshot(false), saves: savesSnapshot(true) })); }
route('GET', '/api/admin/backup/full', { role: 'admin' }, async (req, u, b, res) => {
  const entries = [{ name: 'retrohub-backup.json', data: backupJson() }];
  for (const g of Object.values(lib())) for (const f of g.files) if (f.src !== 'folder' && fs.existsSync(path.join(LIB_DIR, f.path))) entries.push({ name: 'library/' + f.path, path: path.join(LIB_DIR, f.path) });
  if (fs.existsSync(COVER_DIR())) for (const f of fs.readdirSync(COVER_DIR())) entries.push({ name: 'library/covers/' + f, path: path.join(COVER_DIR(), f) });
  if (fs.existsSync(BIOS_DIR)) for (const f of fs.readdirSync(BIOS_DIR)) if (!f.endsWith('.tmp')) entries.push({ name: 'bios/' + f, path: path.join(BIOS_DIR, f) });
  audit(u, 'vollsicherung-heruntergeladen', entries.length + ' Einträge');
  res.writeHead(200, { 'Content-Type': 'application/x-tar', 'Content-Disposition': 'attachment; filename="retrohub-vollsicherung-' + new Date().toISOString().slice(0, 10) + '.tar"', 'Cache-Control': 'no-store' });
  await tarStream(entries, res); return undefined;
});
function readExact(fd, len, pos) { const b = Buffer.alloc(len); let got = 0; while (got < len) { const n = fs.readSync(fd, b, got, len - got, pos + got); if (!n) throw new HttpError(400, 'Archiv ist unvollständig'); got += n; } return b; }
function extractTar(file, dest) {
  const fd = fs.openSync(file, 'r'), total = fs.fstatSync(fd).size; let pos = 0, nextName = null, count = 0;
  try {
    while (pos + 512 <= total) {
      const h = readExact(fd, 512, pos); pos += 512;
      if (h.every((x) => x === 0)) break;
      const sum = h.reduce((a, x, i) => a + (i >= 148 && i < 156 ? 32 : x), 0); if (sum !== parseInt(h.slice(148, 156).toString().replace(/\0.*$/, '').trim(), 8)) throw new HttpError(400, 'Archiv ist beschädigt (Prüfsumme eines Kopfes)');
      const size = parseInt(h.slice(124, 136).toString().replace(/\0.*$/, '').trim() || '0', 8), type = String.fromCharCode(h[156] || 48);
      let name = h.slice(0, 100).toString('utf8').replace(/\0.*$/, '');
      if (type === 'x') { const rec = readExact(fd, size, pos).toString('utf8'); const m = /\d+ path=([^\n]*)\n/.exec(rec); nextName = m ? m[1] : null; pos += size + pad512(size).length; continue; }
      if (nextName) { name = nextName; nextName = null; }
      if (type !== '0' && type !== '\0' && type !== '5') { pos += size + pad512(size).length; continue; }
      const norm = path.posix.normalize(name);
      if (norm.startsWith('/') || norm.split('/').includes('..') || !(norm === 'retrohub-backup.json' || /^(library|bios)\/[^/]+(\/[^/]+)?$/.test(norm))) throw new HttpError(400, 'Unerlaubter Pfad im Archiv: ' + name.slice(0, 80));
      if (type === '5') { pos += size + pad512(size).length; continue; }
      const target = path.join(dest, norm); fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o750 });
      const out = fs.openSync(target, 'w', 0o640); let left = size, p2 = pos;
      try { while (left > 0) { const n = Math.min(left, 1 << 20); fs.writeSync(out, readExact(fd, n, p2)); p2 += n; left -= n; } } finally { fs.closeSync(out); }
      pos += size + pad512(size).length; count++;
    }
  } finally { fs.closeSync(fd); }
  return count;
}
route('POST', '/api/admin/restore/full', { role: 'admin', raw: true }, (req, u) => new Promise((resolve, reject) => {
  const tmp = path.join(DATA, '.restore-' + crypto.randomBytes(6).toString('hex') + '.tar'), stage = tmp.replace(/\.tar$/, '');
  const cleanup = () => { try { fs.rmSync(tmp, { force: true }); fs.rmSync(stage, { recursive: true, force: true }); } catch (e) { /* weg */ } };
  const out = fs.createWriteStream(tmp, { mode: 0o600 }); req.pipe(out);
  req.on('error', () => { cleanup(); reject(new HttpError(400, 'Upload abgebrochen')); });
  out.on('finish', () => {
    try {
      fs.mkdirSync(stage, { mode: 0o700 }); const n = extractTar(tmp, stage);
      const jf = path.join(stage, 'retrohub-backup.json'); if (!fs.existsSync(jf)) throw new HttpError(400, 'Archiv enthält keine retrohub-backup.json');
      let b; try { b = JSON.parse(fs.readFileSync(jf, 'utf8')); } catch (e) { throw new HttpError(400, 'retrohub-backup.json ist beschädigt'); }
      const d = validateBackup(b); const before = serverBackup('vor-vollrestore');
      for (const [dir, sub] of [[LIB_DIR, 'library'], [BIOS_DIR, 'bios']]) {
        const old = dir + '.alt-' + Date.now(); if (fs.existsSync(dir)) fs.renameSync(dir, old);
        if (fs.existsSync(path.join(stage, sub))) fs.renameSync(path.join(stage, sub), dir); else fs.mkdirSync(dir, { recursive: true, mode: 0o750 });
        fs.rmSync(old, { recursive: true, force: true });
      }
      store.replace(d); if (Array.isArray(b.saves)) restoreSaves(b.saves);
      audit(u, 'vollrestore', n + ' Dateien, Sicherung vorher: ' + before);
      for (const ws of sockets.keys()) ws.close(4002, 'Daten wiederhergestellt');
      for (const c of [...couches.values()]) closeCouch(c);
      cleanup(); resolve({ ok: true, files: n, backupBefore: before, users: Object.keys(d.users).length, games: Object.keys(d.library || {}).length });
    } catch (e) { cleanup(); reject(e instanceof HttpError ? e : new HttpError(400, e.message)); }
  });
}));
/* Spiele nachladen (Hintergrundjob) */
const job = { running: false, log: [], code: null, startedAt: null };
route('GET', '/api/admin/games/job', { role: 'admin' }, () => ({ running: job.running, code: job.code, startedAt: job.startedAt, log: job.log.slice(-60) }));
route('POST', '/api/admin/games/install', { role: 'admin' }, (req, u, b) => {
  if (job.running) fail(409, 'Läuft bereits');
  const only = Array.isArray(b.only) ? b.only.filter((x) => /^[a-z0-9_-]+$/.test(x)).slice(0, 50) : [];
  Object.assign(job, { running: true, log: [], code: null, startedAt: now() });
  const ch = spawn(process.execPath, [GAMES_TOOL, 'install', '--sources', SOURCES, '--data', DATA].concat(only.length ? ['--only', only.join(',')] : []), { stdio: ['ignore', 'pipe', 'pipe'] });
  const add = (d) => { String(d).split('\n').filter(Boolean).forEach((l) => job.log.push(l)); if (job.log.length > 400) job.log.splice(0, job.log.length - 400); };
  ch.stdout.on('data', add); ch.stderr.on('data', add);
  ch.on('close', (code) => { job.running = false; job.code = code; audit(u, 'emulatoren-nachgeladen', (only.join(', ') || 'alle') + ', Exitcode ' + code); broadcast({ t: 'library' }); });
  audit(u, 'emulatoren-nachladen-gestartet', only.join(', ') || 'alle'); return { started: true };
});

/* Tägliche Sicherung; ein Fehler (z. B. volle Platte) beendet den Server nicht, sondern erscheint unter „Zustand“ (10.3) */
const backupState = { error: null, at: 0 };
function autoBackup() {
  try {
    const b = store.listBackups()[0]; const ts = b ? fs.statSync(path.join(store.backupDir, b.name)).mtimeMs : 0;
    if (now() - ts > 864e5) { log('Automatische Sicherung:', serverBackup('auto')); backupState.at = now(); }
    backupState.error = null;
  } catch (e) { backupState.error = String(e.message || e).slice(0, 160); log('Automatische Sicherung fehlgeschlagen:', e.message); }
}
setInterval(autoBackup, 3600e3).unref();

module.exports = { autoBackup, backupState };
