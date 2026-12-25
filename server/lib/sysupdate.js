'use strict';
/* Aktualisierung aus der Oberfläche (9.8.0): Paket hochladen oder von GitHub laden, prüfen, Auftrag ablegen.
   Der Server läuft als Benutzer retrohub und spielt nichts selbst ein. Er legt nur incoming.rhpkg und request in
   ${DATA}/updates ab; root (retrohub-update.path) prüft das Paket erneut und führt das Update aus. */
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { VERSION, DATA } = require('./config');
const { D, audit } = require('./core');
const { HttpError, fail, route } = require('./http');
const { REPO } = require('./update');
const UPD = require(path.join(__dirname, '..', '..', 'tools', 'retrohub-update.js'));

const INBOX = process.env.RETROHUB_UPDATE_DIR || path.join(DATA, 'updates');
const STATE = process.env.RETROHUB_UPDATE_STATE || '/var/lib/retrohub-update';
const PUBKEY = process.env.RETROHUB_UPDATE_PUBKEY || '/etc/retrohub/update-pubkey.pem';
// Nur für Tests und Spiegel: andere Download-Adresse (Standard GitHub)
const DL = /^https?:\/\/[^\s"'<>]+$/.test(process.env.RETROHUB_UPDATE_DL || '') ? process.env.RETROHUB_UPDATE_DL.replace(/\/+$/, '') : 'https://github.com';
const DL_HOSTS = /^(github\.com|objects\.githubusercontent\.com|release-assets\.githubusercontent\.com)$/;
let pending = null, busy = false; // geprüftes Paket, das auf „Einspielen“ wartet

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };
function pub() { try { return fs.readFileSync(PUBKEY, 'utf8'); } catch (e) { return ''; } }
function configured() { return !!pub() && fs.existsSync(INBOX) && fs.existsSync(STATE); }
function view() {
  const st = readJson(path.join(STATE, 'status.json'), null), prev = readJson(path.join(STATE, 'prev', 'info.json'), null);
  const queued = fs.existsSync(path.join(INBOX, 'request'));
  return {
    current: VERSION, configured: configured(), fingerprint: pub() ? UPD.fingerprint(pub()) : '',
    status: st, history: readJson(path.join(STATE, 'history.json'), []).slice(0, 10), queued,
    previous: prev && prev.version ? { version: String(prev.version).slice(0, 20), at: prev.at || 0 } : null,
    pending: pending && fs.existsSync(path.join(INBOX, 'incoming.rhpkg')) ? pending : null
  };
}
function accept(buf, u, source) {
  const r = UPD.check(buf, pub(), VERSION);
  if (!r.ok) { pending = null; try { fs.unlinkSync(path.join(INBOX, 'incoming.rhpkg')); } catch (e) { /* keins */ } return { ok: false, checks: r.checks }; }
  fs.mkdirSync(INBOX, { recursive: true, mode: 0o750 });
  const tmp = path.join(INBOX, '.incoming-' + crypto.randomBytes(6).toString('hex'));
  fs.writeFileSync(tmp, buf, { mode: 0o640 }); fs.renameSync(tmp, path.join(INBOX, 'incoming.rhpkg'));
  pending = Object.assign({ source }, r.manifest);
  audit(u, 'update-paket-geprüft', r.manifest.version + ' (' + source + ')');
  return { ok: true, checks: r.checks, manifest: pending };
}
function guard() {
  if (!configured()) fail(409, 'Aktualisierung aus der Oberfläche ist hier nicht eingerichtet. Einmal ./install.sh --update auf dem Proxmox-Host ausführen.');
  const st = readJson(path.join(STATE, 'status.json'), null);
  if (busy || fs.existsSync(path.join(INBOX, 'request')) || (st && st.state === 'run' && Date.now() - (st.ts || 0) < 20 * 60e3)) fail(409, 'Eine Aktualisierung läuft bereits');
}
function getBuf(url, depth) {
  return new Promise((resolve, reject) => {
    let u; try { u = new URL(url); } catch (e) { return reject(new Error('Adresse ungültig')); }
    if (DL.startsWith('https://github.com') && (u.protocol !== 'https:' || !DL_HOSTS.test(u.hostname))) return reject(new Error('Download nur von GitHub'));
    const rq = (u.protocol === 'https:' ? https : http).get(u, { headers: { 'User-Agent': 'RetroHub/' + VERSION, Accept: 'application/octet-stream' }, timeout: 30e3 }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) { res.resume(); if ((depth || 0) >= 5) return reject(new Error('Zu viele Weiterleitungen')); return resolve(getBuf(new URL(res.headers.location, u).toString(), (depth || 0) + 1)); }
      if (res.statusCode === 404) { res.resume(); return reject(new Error('Für diese Version gibt es kein Update-Paket (.rhpkg)')); }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('Download: Status ' + res.statusCode)); }
      const chunks = []; let size = 0;
      res.on('data', (c) => { size += c.length; if (size > UPD.MAX) rq.destroy(new Error('Paket zu groß')); else chunks.push(c); });
      res.on('end', () => resolve(Buffer.concat(chunks))); res.on('error', reject);
    });
    rq.on('timeout', () => rq.destroy(new Error('Zeitüberschreitung'))); rq.on('error', reject);
  });
}

route('GET', '/api/admin/system-update', { role: 'admin' }, () => view());
route('POST', '/api/admin/system-update/upload', { role: 'admin', raw: true }, (req, u) => new Promise((resolve, reject) => {
  try { guard(); } catch (e) { req.resume(); return reject(e); }
  const chunks = []; let size = 0, dead = false;
  req.on('data', (c) => { if (dead) return; size += c.length; if (size > UPD.MAX) { dead = true; req.resume(); reject(new HttpError(413, 'Paket größer als 80 MB')); return; } chunks.push(c); });
  req.on('end', () => { if (dead) return; try { resolve(Object.assign(accept(Buffer.concat(chunks), u, 'hochgeladen'), { state: view() })); } catch (e) { reject(e); } });
  req.on('error', () => reject(new HttpError(400, 'Upload abgebrochen')));
}));
// Paket der gemeldeten neuen Version von GitHub laden (Versionshinweis muss vorher gelaufen sein)
route('POST', '/api/admin/system-update/download', { role: 'admin' }, async (req, u) => {
  guard();
  const i = D().updateInfo; if (!i || !i.latest || !i.newer) fail(409, 'Erst „Nach Updates suchen“ – es ist keine neuere Version bekannt');
  const v = i.latest; if (!/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(v)) fail(400, 'Version ungültig');
  busy = true; let buf;
  try { buf = await getBuf(DL + '/' + REPO + '/releases/download/v' + v + '/RetroHub-v' + v + '.rhpkg'); } catch (e) { fail(502, 'Download fehlgeschlagen: ' + e.message); } finally { busy = false; }
  return Object.assign(accept(buf, u, 'GitHub'), { state: view() });
});
route('POST', '/api/admin/system-update/apply', { role: 'admin' }, (req, u, b) => {
  guard();
  const action = b.action === 'rollback' ? 'rollback' : b.action === 'update' ? 'update' : fail(400, 'Auftrag ungültig');
  const v = view();
  if (action === 'update' && !v.pending) fail(409, 'Kein geprüftes Paket – bitte erneut hochladen oder herunterladen');
  if (action === 'rollback' && !v.previous) fail(409, 'Keine vorherige Version gesichert');
  fs.writeFileSync(path.join(INBOX, 'request'), JSON.stringify({ action, by: u.name, at: Date.now() }), { mode: 0o640 });
  audit(u, action === 'update' ? 'update-gestartet' : 'update-zurück', action === 'update' ? VERSION + ' → ' + v.pending.version : VERSION + ' → ' + v.previous.version);
  if (action === 'update') pending = null;
  return Object.assign(view(), { queued: true });
});
route('DELETE', '/api/admin/system-update/pending', { role: 'admin' }, (req, u) => {
  pending = null; try { fs.unlinkSync(path.join(INBOX, 'incoming.rhpkg')); } catch (e) { /* keins */ } return view();
});

module.exports = { view };
