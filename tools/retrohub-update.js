#!/usr/bin/env node
'use strict';
/* RetroHub aus der Oberfläche aktualisieren (9.8.0, Konzept mockup/konzept-9-6.md Punkt 5). Ohne Fremdpakete.
   - Server (Benutzer retrohub): check() prüft ein Paket und zeigt das Ergebnis; danach legt er nur Paket und Auftrag
     in /var/lib/retrohub/updates/ ab (incoming.rhpkg, request).
   - root (retrohub-update.path → retrohub-update.service, Kopie unter /usr/local/lib/retrohub/update.js):
     `node update.js run` liest den Auftrag, prüft das Paket ERNEUT gegen /etc/retrohub/update-pubkey.pem, sichert den
     bisherigen Stand nach /var/lib/retrohub-update/prev, führt lib/setup-in-ct.sh aus (wie install.sh --update) und
     wartet auf /api/health mit der neuen Version. Startet sie nicht, stellt es den bisherigen Stand wieder her.
     Status und Verlauf schreibt root nur in /var/lib/retrohub-update (gehört root), nie in den Ordner des Dienstes.
   Paket (.rhpkg): unkomprimiertes tar mit manifest.json, manifest.sig (Ed25519, base64) und payload.tar.gz. */
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto'), zlib = require('zlib');
const { execFileSync, spawnSync } = require('child_process');

const MAX = 80 * 1024 * 1024;
const P = {
  inbox: process.env.RETROHUB_UPDATE_DIR || '/var/lib/retrohub/updates',
  state: '/var/lib/retrohub-update',
  key: process.env.RETROHUB_UPDATE_PUBKEY || '/etc/retrohub/update-pubkey.pem',
  opt: '/opt/retrohub', www: '/var/www/retrohub', db: '/var/lib/retrohub/data/db.json'
};
// Was der Rückweg wiederherstellt (Verzeichnisse und einzelne Dateien, die setup-in-ct.sh ersetzt)
const KEEP = ['/opt/retrohub', '/var/www/retrohub', '/usr/local/lib/retrohub', '/etc/nginx/snippets/retrohub-common.conf', '/etc/nginx/snippets/retrohub-games.conf',
  '/etc/nginx/sites-available/retrohub', '/etc/systemd/system/retrohub.service', '/etc/systemd/system/retrohub-update.service', '/etc/systemd/system/retrohub-update.path'];

/* ---------------------------------------------------------------- tar lesen (ustar, GNU-Langnamen, pax-Pfade) */
function untar(buf) {
  const out = []; let o = 0, longName = null;
  while (o + 512 <= buf.length) {
    const h = buf.subarray(o, o + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a, l) => { const s = h.subarray(a, a + l).toString('utf8'); const z = s.indexOf('\0'); return z >= 0 ? s.slice(0, z) : s; };
    let name = str(0, 100); const prefix = str(345, 155); if (prefix && str(257, 5) === 'ustar') name = prefix + '/' + name;
    const size = parseInt(str(124, 12).trim() || '0', 8);
    if (!Number.isFinite(size) || size < 0 || o + 512 + size > buf.length) throw new Error('Ungültiger tar-Kopf');
    const type = h[156] ? String.fromCharCode(h[156]) : '0';
    o += 512; const data = buf.subarray(o, o + size); o += Math.ceil(size / 512) * 512;
    if (type === 'L') { longName = data.toString('utf8').replace(/\0.*$/s, ''); continue; }
    if (type === 'x') { const m = /\d+ path=([^\n]*)\n/.exec(data.toString('utf8')); if (m) longName = m[1]; continue; }
    if (type === 'g') continue;
    out.push({ name: (longName || name).replace(/^\.\//, ''), type, data }); longName = null;
  }
  return out;
}

/* ---------------------------------------------------------------- Versionen und Schlüssel */
const SEMVER = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/;
function cmpVer(a, b) {
  const x = SEMVER.exec(a), y = SEMVER.exec(b); if (!x || !y) return NaN;
  for (let i = 1; i <= 3; i++) { const d = +x[i] - +y[i]; if (d) return d > 0 ? 1 : -1; }
  return 0;
}
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const fingerprint = (pem) => { try { const der = crypto.createPublicKey(pem).export({ type: 'spki', format: 'der' }); return sha256(der).slice(0, 16).match(/../g).join(':').toUpperCase(); } catch (e) { return ''; } };
function versionAt(dir) { try { return fs.readFileSync(path.join(dir, 'VERSION'), 'utf8').trim(); } catch (e) { return ''; } }

/* ---------------------------------------------------------------- Paket prüfen
   Liefert { ok, checks: [{ ok, title, sub }], manifest, payload } – payload nur bei ok. */
function check(buf, pubPem, current) {
  const checks = [], add = (ok, title, sub) => { checks.push({ ok, title, sub: sub || '' }); return ok; };
  const no = () => ({ ok: false, checks, manifest: null, payload: null });
  if (!buf || !buf.length || buf.length > MAX) { add(false, 'Paket zu groß oder leer', 'Höchstens 80 MB.'); return no(); }
  let entries;
  try { entries = untar(buf); } catch (e) { add(false, 'Kein gültiges Paket', 'Die Datei ist kein RetroHub-Paket (.rhpkg).'); return no(); }
  const get = (n) => entries.find((e) => e.name === n && (e.type === '0' || e.type === '\0'));
  const mf = get('manifest.json'), sig = get('manifest.sig'), pl = get('payload.tar.gz');
  if (!mf || !sig || !pl) { add(false, 'Kein gültiges Paket', 'Es fehlen manifest.json, manifest.sig oder payload.tar.gz.'); return no(); }
  if (!pubPem) { add(false, 'Aktualisierung nicht eingerichtet', 'Der öffentliche Schlüssel fehlt (/etc/retrohub/update-pubkey.pem). Einmal ./install.sh --update auf dem Proxmox-Host ausführen.'); return no(); }
  let sigOk = false;
  try { sigOk = crypto.verify(null, mf.data, crypto.createPublicKey(pubPem), Buffer.from(sig.data.toString('utf8').trim(), 'base64')); } catch (e) { sigOk = false; }
  if (!add(sigOk, sigOk ? 'Signatur gültig' : 'Signatur ungültig', sigOk ? 'Schlüssel ' + fingerprint(pubPem) : 'Das Paket stammt nicht vom eingetragenen Schlüssel und wird nicht eingespielt.')) return no();
  let m;
  try { m = JSON.parse(mf.data.toString('utf8')); } catch (e) { add(false, 'Manifest unlesbar', ''); return no(); }
  if (m.name !== 'retrohub' || !SEMVER.test(m.version || '') || !m.payload || typeof m.payload.sha256 !== 'string') { add(false, 'Manifest unvollständig', 'Name, Version oder Prüfsumme fehlen.'); return no(); }
  const c = cmpVer(m.version, current);
  if (!add(c > 0, c > 0 ? 'Version ' + m.version + ' ist neuer als ' + current : 'Version ' + m.version + (c === 0 ? ' ist bereits installiert' : ' ist älter als ' + (current || '?')),
    c > 0 ? (+SEMVER.exec(m.version)[1] > +(SEMVER.exec(current) || [0, 0])[1] ? 'Hauptversion: kann Bisheriges ändern' : 'Neue Funktionen und Fehlerbehebungen') : 'Zurück geht nur über „Vorherige Version wiederherstellen“.')) return no();
  if (!add(!m.requiresInstaller, m.requiresInstaller ? 'Braucht den Installer' : 'Ohne Änderungen am Container', m.requiresInstaller ? 'Diese Version ändert den Container selbst. Bitte auf dem Proxmox-Host ./install.sh --update ausführen.' : '')) return no();
  const plOk = sha256(pl.data) === m.payload.sha256 && pl.data.length === m.payload.size;
  let files = [];
  if (plOk) { try { files = untar(zlib.gunzipSync(pl.data)); } catch (e) { files = []; } }
  const srv = files.find((e) => e.name === 'server/server.js'), setup = files.find((e) => e.name === 'lib/setup-in-ct.sh');
  const ver = files.find((e) => e.name === 'VERSION'), pkgVer = ver ? ver.data.toString('utf8').trim() : '';
  const regular = files.filter((e) => e.type === '0' || e.type === '\0');
  const bad = files.some((e) => e.name.startsWith('/') || e.name.split('/').includes('..') || !['0', '\0', '5'].includes(e.type));
  const full = plOk && !!srv && !!setup && pkgVer === m.version && !bad;
  if (!add(full, full ? 'Paket vollständig' : 'Paket beschädigt',
    !plOk ? 'Prüfsumme stimmt nicht' : !srv || !setup ? 'server/server.js oder lib/setup-in-ct.sh fehlt' : pkgVer !== m.version ? 'VERSION nennt ' + (pkgVer || 'nichts') : bad ? 'Unzulässige Pfade oder Dateiarten im Paket' : regular.length + ' Dateien, Prüfsumme stimmt')) return no();
  // Syntax von server.js prüfen (ohne es auszuführen)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-upd-')); let syn = '';
  try { fs.writeFileSync(path.join(dir, 'server.js'), srv.data); execFileSync(process.execPath, ['--check', path.join(dir, 'server.js')], { stdio: 'pipe', timeout: 20000 }); }
  catch (e) { syn = String(e.stderr || e.message || '').split('\n').filter(Boolean).slice(0, 2).join(' '); }
  finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* egal */ } }
  if (!add(!syn, syn ? 'Server startet nicht' : 'Server lässt sich laden', syn || 'server.js ohne Syntaxfehler')) return no();
  return { ok: true, checks, manifest: { version: m.version, created: String(m.created || '').slice(0, 40), changes: Array.isArray(m.changes) ? m.changes.slice(0, 40).map((x) => String(x).slice(0, 300)) : [] }, payload: pl.data };
}

/* ---------------------------------------------------------------- Einspielen (root) */
function readJson(f, def) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return def; } }
function writeJson(f, v) { const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(v, null, 1), { mode: 0o644 }); fs.renameSync(t, f); }
const sh = (cmd, args, opt) => execFileSync(cmd, args, Object.assign({ stdio: 'pipe', timeout: 900000 }, opt || {}));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Datei aus dem Ordner des Dienstes lesen: nur echte Dateien (keine Verweise), höchstens MAX
function readInbox(name) {
  const f = path.join(P.inbox, name);
  try { const fd = fs.openSync(f, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0)); try { const st = fs.fstatSync(fd); if (!st.isFile() || st.size > MAX) return null; const b = Buffer.alloc(st.size); fs.readSync(fd, b, 0, st.size, 0); return b; } finally { fs.closeSync(fd); } } catch (e) { return null; }
}
function port() {
  try { const m = /(?:^|\s)RETROHUB_PORT=(\d+)/.exec(sh('systemctl', ['show', 'retrohub', '-p', 'Environment', '--value']).toString()); if (m) return +m[1]; } catch (e) { /* Standard */ }
  return 3000;
}
async function waitFor(version, ms) {
  const url = 'http://127.0.0.1:' + port() + '/api/health', end = Date.now() + ms;
  while (Date.now() < end) {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(3000) }); const j = await r.json(); if (j && j.ok && j.version === version) return true; } catch (e) { /* startet noch */ }
    await sleep(2000);
  }
  return false;
}
function backup(dest) {
  fs.rmSync(dest, { recursive: true, force: true }); fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
  for (const p of KEEP) if (fs.existsSync(p)) { fs.mkdirSync(path.join(dest, 'root', path.dirname(p)), { recursive: true }); sh('cp', ['-a', p, path.join(dest, 'root', p)]); }
  if (fs.existsSync(P.db)) sh('cp', ['-a', P.db, path.join(dest, 'db.json')]);
  writeJson(path.join(dest, 'info.json'), { version: versionAt(P.opt), at: Date.now() });
}
function restore(src, withDb) {
  try { sh('systemctl', ['stop', 'retrohub']); } catch (e) { /* läuft nicht */ }
  for (const p of KEEP) {
    const b = path.join(src, 'root', p);
    if (fs.existsSync(b)) { fs.rmSync(p, { recursive: true, force: true }); fs.mkdirSync(path.dirname(p), { recursive: true }); sh('cp', ['-a', b, p]); }
  }
  // Datenbank nur beim automatischen Rückweg direkt nach einem Fehlstart; ein späteres „Zurück“ behält alle Daten
  const db = path.join(src, 'db.json');
  if (withDb && fs.existsSync(db) && readJson(db, null)) sh('cp', ['-a', db, P.db]);
  sh('systemctl', ['daemon-reload']);
  try { sh('nginx', ['-t']); sh('systemctl', ['reload', 'nginx']); } catch (e) { /* nginx meldet selbst */ }
  sh('systemctl', ['start', 'retrohub']);
}
function ctAddr() { try { const o = sh('ip', ['-4', '-o', 'addr', 'show', 'dev', 'eth0', 'scope', 'global']).toString(); const m = /inet (\d+\.\d+\.\d+\.\d+)/.exec(o); return m ? m[1] : ''; } catch (e) { return ''; } }

async function run() {
  if (process.getuid && process.getuid() !== 0) { console.error('retrohub-update run braucht root'); process.exit(2); }
  fs.mkdirSync(P.state, { recursive: true, mode: 0o755 });
  const reqBuf = readInbox('request'); try { fs.unlinkSync(path.join(P.inbox, 'request')); } catch (e) { /* weg */ }
  if (!reqBuf) return;
  let req = {}; try { req = JSON.parse(reqBuf.toString('utf8')); } catch (e) { req = {}; }
  const stF = path.join(P.state, 'status.json'), histF = path.join(P.state, 'history.json'), prev = path.join(P.state, 'prev');
  const action = req.action === 'rollback' ? 'rollback' : req.action === 'update' ? 'update' : '';
  const by = String(req.by || '').replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 40);
  const from = versionAt(P.opt);
  const st = { state: 'run', action, by, from, to: '', started: Date.now(), ts: Date.now(), steps: [], message: '' };
  const save = () => { st.ts = Date.now(); writeJson(stF, st); };
  const step = (title, sub) => { st.steps.push({ title, sub: sub || '', state: 'run', t0: Date.now(), t1: 0 }); save(); };
  const done = (state, sub) => { const s = st.steps[st.steps.length - 1]; s.state = state || 'done'; s.t1 = Date.now(); if (sub != null) s.sub = sub; save(); };
  const finish = (state, message) => {
    st.state = state; st.message = message; save();
    const h = readJson(histF, []); h.unshift({ at: st.started, action, from, to: st.to, result: state, by, message }); writeJson(histF, h.slice(0, 10));
    console.log('RetroHub-Aktualisierung: ' + action + ' ' + from + ' -> ' + st.to + ': ' + state + ' ' + message);
  };
  if (!action) { finish('error', 'Unbekannter Auftrag.'); return; }
  const stage = path.join(P.state, 'stage');
  try {
    if (action === 'rollback') {
      const info = readJson(path.join(prev, 'info.json'), null);
      if (!info || !info.version) { finish('error', 'Keine vorherige Version gesichert.'); return; }
      st.to = info.version; step('Vorherige Version wiederherstellen', info.version);
      restore(prev, false); done('done');
      step('Auf den Start warten', 'bis zu 90 s');
      if (!(await waitFor(info.version, 90000))) { done('bad', 'Startet nicht'); finish('error', 'Die vorherige Version startet nicht. Bitte auf dem Proxmox-Host ./install.sh --update ausführen.'); return; }
      done('done'); fs.rmSync(prev, { recursive: true, force: true });
      finish('ok', 'RetroHub ' + info.version + ' läuft wieder.'); return;
    }
    step('Paket erneut geprüft', 'Signatur und Prüfsummen (als root)');
    let pub = ''; try { pub = fs.readFileSync(P.key, 'utf8'); } catch (e) { /* fehlt */ }
    const r = check(readInbox('incoming.rhpkg'), pub, from);
    if (!r.ok) { const f = r.checks.find((x) => !x.ok) || { title: 'Kein Paket gefunden', sub: '' }; done('bad', f.title + (f.sub ? ': ' + f.sub : '')); finish('error', 'Paket abgelehnt: ' + f.title); return; }
    st.to = r.manifest.version; done('done');
    step('Dateien entpacken');
    fs.rmSync(stage, { recursive: true, force: true }); fs.mkdirSync(stage, { mode: 0o700 });
    const tgz = path.join(P.state, 'payload.verified.tar.gz'); fs.writeFileSync(tgz, r.payload, { mode: 0o600 });
    try { sh('tar', ['-xzf', tgz, '-C', stage, '--no-same-owner', '--no-same-permissions']); } finally { fs.rmSync(tgz, { force: true }); }
    done('done');
    step('Bisherigen Stand sichern', from); backup(prev); done('done', from + ' für den Rückweg gesichert');
    step('Einrichten wie install.sh --update', 'nginx, Dienst, Webdateien');
    const env = Object.assign({}, process.env, {
      RH_VERSION: r.manifest.version, RH_TLS: fs.existsSync('/etc/retrohub/tls/server.crt') ? '1' : '0', RH_HOSTNAME: os.hostname(), RH_ADDR: ctAddr(),
      RH_FORCE_APT: '0', RH_UNATTENDED: fs.existsSync('/etc/apt/apt.conf.d/20auto-upgrades') ? '1' : '0', RH_GAMES: '1', RH_EMULATORS: 'all'
    });
    const res = spawnSync('bash', [path.join(stage, 'lib', 'setup-in-ct.sh'), stage], { env, encoding: 'utf8', timeout: 900000 });
    fs.writeFileSync(path.join(P.state, 'setup.log'), String(res.stdout || '') + String(res.stderr || ''), { mode: 0o600 });
    if (res.status !== 0) {
      done('bad', 'Einrichtung fehlgeschlagen (Exitcode ' + res.status + ')');
      step('Zurück zur bisherigen Version', from); restore(prev, true); done((await waitFor(from, 90000)) ? 'done' : 'bad');
      finish('error', 'Einrichtung fehlgeschlagen, ' + from + ' wiederhergestellt. Protokoll: ' + path.join(P.state, 'setup.log')); return;
    }
    done('done');
    step('Auf den Start warten', 'bis zu 90 s');
    if (!(await waitFor(r.manifest.version, 90000))) {
      done('bad', 'Neue Version meldet sich nicht');
      step('Zurück zur bisherigen Version', from); restore(prev, true); done((await waitFor(from, 90000)) ? 'done' : 'bad');
      finish('error', 'RetroHub ' + r.manifest.version + ' startete nicht, ' + from + ' wiederhergestellt.'); return;
    }
    done('done');
    finish('ok', 'RetroHub ' + r.manifest.version + ' läuft.');
  } catch (e) {
    finish('error', 'Unerwarteter Fehler: ' + String(e.message || e).slice(0, 200));
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
    try { fs.unlinkSync(path.join(P.inbox, 'incoming.rhpkg')); } catch (e) { /* weg */ }
  }
}

module.exports = { untar, check, cmpVer, fingerprint, P, MAX };
if (require.main === module) {
  if (process.argv[2] === 'run') run().catch((e) => { console.error(e); process.exit(1); });
  else if (process.argv[2] === 'check' && process.argv[3]) { // Paket von Hand prüfen: node retrohub-update.js check <paket> [pubkey] [version]
    const r = check(fs.readFileSync(process.argv[3]), fs.readFileSync(process.argv[4] || P.key, 'utf8'), process.argv[5] || versionAt(P.opt));
    for (const c of r.checks) console.log((c.ok ? 'OK    ' : 'FEHLER ') + c.title + (c.sub ? ' – ' + c.sub : ''));
    process.exit(r.ok ? 0 : 1);
  } else { console.error('Aufruf: retrohub-update.js run | check <paket> [pubkey] [version]'); process.exit(2); }
}
