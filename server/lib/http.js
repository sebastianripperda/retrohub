'use strict';
// HTTP-Grundlagen und Routentabelle
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const fail = (code, msg) => { throw new HttpError(code, msg); };
function send(res, code, obj, extra) {
  const body = JSON.stringify(obj);
  res.writeHead(code, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) }, extra || {}));
  res.end(body);
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new HttpError(413, 'Anfrage zu groß')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { if (!chunks.length) return resolve({}); try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(new HttpError(400, 'Ungültiges JSON')); } });
    req.on('error', reject);
  });
}
function clientIp(req) { return req.headers['x-real-ip'] || req.socket.remoteAddress || '?'; }
function sameOrigin(req) {
  const o = req.headers.origin; if (!o) return true;
  try { return new URL(o).host === req.headers.host; } catch (e) { return false; }
}

/* ---------- Routen ---------- */
const routes = [];
function route(method, pattern, opts, fn) {
  const keys = []; const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, opts, fn });
}
const need = (u, role) => { if (!u) fail(401, 'Bitte anmelden'); if (role === 'admin' && u.role !== 'admin') fail(403, 'Nur für Administratoren'); if (role === 'adult' && u.role === 'child') fail(403, 'Im Kinderprofil nicht verfügbar'); };

module.exports = { HttpError, fail, send, readBody, clientIp, sameOrigin, routes, route, need };
