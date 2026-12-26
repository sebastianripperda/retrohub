'use strict';
/* RetroHub-Server 10.3.0 – HTTP-API, WebSocket-Echtzeit, Netplay (Socket.IO). Node ≥ 18.
   Lauscht nur auf 127.0.0.1; nginx stellt /api und /ws nach außen bereit. */
const http = require('http');
const { VERSION, DATA, PORT, BIND } = require('./lib/config');
const { store, log } = require('./lib/core');
const { HttpError, fail, send, readBody, sameOrigin, routes, need } = require('./lib/http');
const { ensureSetupCode, sessionUser, portalApiUser, portalSession } = require('./lib/auth');
require('./lib/profile');
require('./lib/playtime');
require('./lib/social');
const { migrateUploads } = require('./lib/library');
require('./lib/saves');
const { autoBackup } = require('./lib/admin');
require('./lib/update');
require('./lib/storage');
require('./lib/sysupdate');
const { isTvSession } = require('./lib/tvdevices');
require('./lib/health');
const couch = require('./lib/couch');
const { netRoomList, setupNetplay } = require('./lib/netplay');

/* ---------- HTTP-Server ---------- */
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/netplay/list') {
      if (!sessionUser(req)) fail(401, 'Bitte anmelden');
      const gid = url.searchParams.get('game_id'); return send(res, 200, netRoomList(url.searchParams.get('domain'), gid === null ? undefined : gid, sessionUser(req)));
    }
    if (!url.pathname.startsWith('/api/')) fail(404, 'Nicht gefunden');
    const r = routes.find((x) => x.method === req.method && x.re.test(url.pathname));
    if (!r) fail(routes.some((x) => x.re.test(url.pathname)) ? 405 : 404, 'Nicht gefunden');
    if (req.method !== 'GET' && (req.headers['x-retrohub'] !== '1' || !sameOrigin(req))) fail(403, 'Ungültige Anfrageherkunft');
    const u = portalApiUser(req, url.pathname) || portalSession(req, res, sessionUser(req), url.pathname);
    if (r.opts.auth !== false) need(u, r.opts.role);
    if (r.opts.role === 'admin' && isTvSession(req)) fail(403, 'Administration am Fernseher nicht möglich – bitte mit Passwort anmelden');
    const params = {}; const mm = r.re.exec(url.pathname); r.keys.forEach((k, i) => { params[k] = decodeURIComponent(mm[i + 1]); });
    const body = req.method === 'GET' || r.opts.raw ? {} : await readBody(req, r.opts.limit || 64 * 1024);
    const out = await r.fn(req, u, body, res, params, url);
    if (out !== undefined && !res.headersSent) send(res, 200, out);
  } catch (e) {
    if (!(e instanceof HttpError)) log('Fehler', req.method, url.pathname, e && e.stack);
    if (!res.headersSent) send(res, e.code || 500, { error: e instanceof HttpError ? e.message : 'Interner Fehler' });
  }
});
couch.attach(server);

migrateUploads();
ensureSetupCode(); autoBackup();
setupNetplay(server);
server.listen(PORT, BIND, () => log('RetroHub-Server ' + VERSION + ' auf ' + BIND + ':' + PORT + ', Daten: ' + DATA));
function shutdown() { log('Beende …'); try { clearTimeout(store.timer); store.flush(); } catch (e) { log(e); } process.exit(0); }
process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
