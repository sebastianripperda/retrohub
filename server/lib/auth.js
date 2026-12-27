'use strict';
// Anmeldung: Einrichtungscode, Passwörter, Sitzungen, Portal-Anmeldung (Remote-User), Portal-Schlüssel, Konten löschen
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { VERSION, SETUP_FILE, SAVE_DIR, SESSION_DAYS, REMOTE_USER, PORTAL_URL, PORTAL_NAME, PORTAL_API_FROM, PORTAL_KEY_HASH, PORTAL_CTRL_HASH, PORTAL_SKIP } = require('./config');
const { store, D, now, newId, sha256, clean, log, buckets, limited, hits, NAME_RE, COLORS, pub, findByName, audit } = require('./core');
const { fail, route, clientIp } = require('./http');
const { userSockets, leaveCouch } = require('./realtime');

/* ---------- Einrichtungscode für das erste Admin-Konto ---------- */
function ensureSetupCode() {
  if (Object.keys(D().users).length) { try { fs.unlinkSync(SETUP_FILE); } catch (e) { /* nicht vorhanden */ } return; }
  if (fs.existsSync(SETUP_FILE)) return;
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let c = '';
  for (let i = 0; i < 8; i++) c += A[crypto.randomInt(A.length)];
  fs.writeFileSync(SETUP_FILE, c.slice(0, 4) + '-' + c.slice(4) + '\n', { mode: 0o600 });
  log('Einrichtungscode erzeugt:', SETUP_FILE);
}
function setupCode() { try { return fs.readFileSync(SETUP_FILE, 'utf8').trim(); } catch (e) { return null; } }

/* ---------- Passwörter ---------- */
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
function hashPw(pw) {
  return new Promise((res, rej) => {
    const salt = crypto.randomBytes(16);
    crypto.scrypt(pw, salt, 64, SCRYPT, (e, k) => e ? rej(e) : res(['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), k.toString('base64')].join('$')));
  });
}
const DUMMY = 'scrypt$16384$8$1$' + Buffer.alloc(16).toString('base64') + '$' + Buffer.alloc(64).toString('base64');
function verifyPw(pw, stored) {
  return new Promise((res) => {
    const [alg, N, r, p, salt, hash] = String(stored || DUMMY).split('$');
    if (alg !== 'scrypt') return res(false);
    const expect = Buffer.from(hash, 'base64');
    crypto.scrypt(String(pw), Buffer.from(salt, 'base64'), expect.length, { N: +N, r: +r, p: +p, maxmem: SCRYPT.maxmem }, (e, k) => res(!e && crypto.timingSafeEqual(k, expect)));
  });
}

/* ---------- Sitzungen ---------- */
const TV_IDLE = 4 * 3600e3;
function parseCookies(h) { const o = {}; String(h || '').split(';').forEach((p) => { const i = p.indexOf('='); if (i > 0) o[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); }); return o; }
function sessionUser(req) {
  const tok = parseCookies(req.headers.cookie).rh_session; if (!tok) return null;
  const key = sha256(tok), s = D().sessions[key]; if (!s) return null;
  if (s.expiresAt < now()) { delete D().sessions[key]; store.save(); return null; }
  const u = D().users[s.userId]; if (!u || u.disabled) return null;
  if (s.via === 'tv') {
    // Fernseher (10.3): Sitzung endet nach 4 h ohne Nutzung oder wenn das Gerät entfernt wurde
    if (now() - (s.seenAt || 0) > TV_IDLE || !(D().tvDevices || {})[s.tvDevice]) { delete D().sessions[key]; store.save(); return null; }
    if (now() - (s.seenAt || 0) > 60000) { s.seenAt = now(); D().tvDevices[s.tvDevice].lastSeen = now(); store.save(); }
  } else if (now() - (s.seenAt || 0) > 3600000) { s.seenAt = now(); s.expiresAt = now() + SESSION_DAYS * 864e5; store.save(); }
  req.sessionKey = key; return u;
}
function isHttps(req) { return req.headers['x-forwarded-proto'] === 'https'; }
function addCookie(res, c) { const prev = res.getHeader('Set-Cookie'); res.setHeader('Set-Cookie', prev ? [].concat(prev, c) : c); }
function setSession(req, res, u, via) {
  const tok = crypto.randomBytes(32).toString('base64url'), key = sha256(tok);
  D().sessions[key] = { userId: u.id, createdAt: now(), seenAt: now(), expiresAt: now() + SESSION_DAYS * 864e5, ua: clean(req.headers['user-agent'], 120), via: via || 'password' };
  u.lastLogin = new Date().toISOString(); store.save(); req.sessionKey = key;
  addCookie(res, 'rh_session=' + tok + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + SESSION_DAYS * 86400 + (isHttps(req) ? '; Secure' : ''));
}
/* Benutzername aus dem Proxy-Header – nur wenn eingeschaltet und die Verbindung von nginx (lokal) kommt */
function remoteName(req) {
  if (!REMOTE_USER) return null;
  const peer = String(req.socket && req.socket.remoteAddress || '');
  if (peer !== '127.0.0.1' && peer !== '::1' && peer !== '::ffff:127.0.0.1') return null;
  const name = String(req.headers['remote-user'] || '').toLowerCase().trim();
  return NAME_RE.test(name) && !PORTAL_SKIP.has(name) ? name : null;
}
/* Konto zum Portal-Namen; unbekannte Namen werden als Benutzer angelegt (nicht vor der Ersteinrichtung) */
function portalAccount(name, req) {
  let user = findByName(name);
  if (!user) {
    if (Object.keys(D().users).length === 0) return null;
    user = { id: newId('u'), name, display: name, role: 'user', pwHash: null, color: COLORS[crypto.randomInt(COLORS.length)], createdAt: new Date().toISOString(), disabled: false, createdVia: 'portal' };
    D().users[user.id] = user; store.save();
    audit(user, 'angelegt-über-portal', clientIp(req));
  }
  return user.disabled ? null : user;
}
/* Bei jeder API-Anfrage: Portal-Anmeldung übernehmen, wenn keine passende Sitzung besteht */
function portalApiUser(req, pathname) {
  const m = /^Bearer\s+([A-Za-z0-9_-]{16,200})$/.exec(String(req.headers.authorization || ''));
  if (!m || (!PORTAL_KEY_HASH && !PORTAL_CTRL_HASH)) return null;
  const ctrlPath = (req.method === 'POST' && /^\/api\/portal\/time-requests\/[^/]+$/.test(pathname)) || ((req.method === 'PUT' || req.method === 'DELETE') && pathname === '/api/portal/lock');
  const readPath = req.method === 'GET' && (pathname === '/api/portal/summary' || pathname === '/api/portal/health' || /^\/api\/library\/\d+\/cover$/.test(pathname));
  if (!ctrlPath && !readPath) fail(403, 'Der Portal-Schlüssel gilt nur für die Übersicht');
  const ip = clientIp(req);
  if (hits('papi:' + ip) >= 10) fail(429, 'Zu viele Fehlversuche – bitte später erneut');
  const given = crypto.createHash('sha256').update(m[1]).digest();
  const isRead = !!PORTAL_KEY_HASH && crypto.timingSafeEqual(given, PORTAL_KEY_HASH), isCtrl = !!PORTAL_CTRL_HASH && crypto.timingSafeEqual(given, PORTAL_CTRL_HASH);
  if ((PORTAL_API_FROM && ip !== PORTAL_API_FROM) || (!isRead && !isCtrl)) {
    limited('papi:' + ip, Infinity, 600e3); log('Portal-Schlüssel abgelehnt von', ip); fail(401, 'Portal-Schlüssel ungültig');
  }
  // Steuer-Schlüssel (10.4): nur Anfragen beantworten (im Namen von X-Portal-User) und Familiensperre; Lese-Schlüssel nur lesen
  if (ctrlPath) {
    if (!isCtrl) fail(403, 'Dafür ist der Steuer-Schlüssel nötig');
    req.portalCtrl = true;
    if (pathname === '/api/portal/lock') return null;
    const cu = findByName(req.headers['x-portal-user']);
    if (!cu || cu.disabled) fail(404, 'Kein RetroHub-Konto für diesen Namen');
    return cu;
  }
  if (!isRead) fail(403, 'Der Steuer-Schlüssel gilt nicht zum Lesen');
  if (pathname === '/api/portal/health') { req.portalKey = true; return null; } // Zustand (10.3): ohne Benutzernamen
  const u = findByName(req.headers['x-portal-user']);
  if (!u || u.disabled) fail(404, 'Kein RetroHub-Konto für diesen Namen');
  return u;
}
const PORTAL_PATHS = new Set(['/api/login', '/api/logout', '/api/register', '/api/login/portal']);
function portalSession(req, res, u, pathname) {
  const name = remoteName(req);
  if (!name || PORTAL_PATHS.has(pathname) || parseCookies(req.headers.cookie).rh_noauto === '1') return u;
  if (u) {
    if (u.name === name) return u;
    const s = D().sessions[req.sessionKey];
    if (!s || s.via !== 'portal') return u; // bewusst mit Passwort angemeldet: so lassen
    delete D().sessions[req.sessionKey]; req.sessionKey = null; store.save();
  }
  const user = portalAccount(name, req); if (!user) return null;
  setSession(req, res, user, 'portal'); audit(user, 'angemeldet-über-portal', clientIp(req));
  return user;
}
function killSessions(uid) { for (const [k, s] of Object.entries(D().sessions)) if (s.userId === uid) delete D().sessions[k]; store.save(); for (const ws of userSockets.get(uid) || []) ws.close(4001, 'abgemeldet'); }

route('GET', '/api/health', { auth: false }, () => ({ ok: true, version: VERSION, uptime: Math.round(process.uptime()) }));
route('GET', '/api/session', { auth: false }, (req, u) => {
  const name = remoteName(req), s = u && req.sessionKey ? D().sessions[req.sessionKey] : null;
  // Als Fernseher eingerichtetes Gerät (10.3): Name für die Profilwahl
  const tvTok = parseCookies(req.headers.cookie).rh_tv, tvHash = tvTok && tvTok.length <= 100 ? sha256(tvTok) : null;
  const tvDev = tvHash ? Object.values(D().tvDevices || {}).find((d) => d.tokenHash === tvHash) : null;
  return {
    tv: tvDev ? { id: tvDev.id, name: tvDev.name } : null, via: s ? s.via || 'password' : null,
    user: pub(u), version: VERSION, setupRequired: Object.keys(D().users).length === 0, registration: D().settings.registration,
    portal: name ? { name, label: PORTAL_NAME, url: PORTAL_URL, active: !!(s && s.via === 'portal') } : null, hasPassword: u ? !!u.pwHash : null
  };
});

function validName(name) { name = String(name || '').toLowerCase().trim(); if (!NAME_RE.test(name)) fail(400, 'Benutzername: 3–24 Zeichen, a–z, 0–9, Punkt, Bindestrich, Unterstrich'); if (findByName(name)) fail(409, 'Benutzername ist vergeben'); return name; }
function validPw(pw, min) { if (typeof pw !== 'string' || pw.length < min || pw.length > 200) fail(400, 'Passwort: mindestens ' + min + ' Zeichen'); return pw; }

route('POST', '/api/register', { auth: false }, async (req, u, b, res) => {
  if (limited('reg:' + clientIp(req), 20, 3600e3)) fail(429, 'Zu viele Versuche, später erneut');
  const first = Object.keys(D().users).length === 0;
  if (first) { const code = setupCode(); if (!code || clean(b.setupCode, 20).toUpperCase() !== code) fail(403, 'Einrichtungscode ist falsch. Er wurde am Ende der Installation angezeigt.'); }
  else if (D().settings.registration !== 'open') fail(403, 'Registrierung ist geschlossen. Ein Admin kann dein Konto anlegen.');
  const name = validName(b.name); const pw = validPw(b.password, 8);
  const display = clean(b.display, 24) || name;
  const user = { id: newId('u'), name, display, role: first ? 'admin' : 'user', pwHash: await hashPw(pw), color: COLORS[crypto.randomInt(COLORS.length)], createdAt: new Date().toISOString(), disabled: false };
  D().users[user.id] = user; store.save();
  if (first) { try { fs.unlinkSync(SETUP_FILE); } catch (e) { /* schon weg */ } }
  audit(user, 'registriert', first ? 'erstes Konto (Admin)' : '');
  setSession(req, res, user); return { user: pub(user) };
});
route('POST', '/api/login', { auth: false }, async (req, u, b, res) => {
  const name = String(b.name || '').toLowerCase().trim();
  const ipKey = 'login-ip:' + clientIp(req), nameKey = 'login:' + name;
  if (hits(ipKey) >= 30 || hits(nameKey) >= 10) fail(429, 'Zu viele fehlgeschlagene Anmeldeversuche. Bitte 10 Minuten warten.');
  const user = findByName(name);
  const ok = await verifyPw(String(b.password || ''), user && user.pwHash);
  if (!user || !ok) {
    limited(ipKey, Infinity, 600e3); limited(nameKey, Infinity, 600e3);
    audit(null, 'anmeldung-fehlgeschlagen', name + ' von ' + clientIp(req)); fail(401, 'Benutzername oder Passwort ist falsch');
  }
  buckets.delete(nameKey);
  if (user.disabled) fail(403, 'Dieses Konto ist gesperrt');
  setSession(req, res, user); audit(user, 'angemeldet', clientIp(req)); return { user: pub(user) };
});
route('POST', '/api/logout', { auth: false }, (req, u, b, res) => {
  if (req.sessionKey) { delete D().sessions[req.sessionKey]; store.save(); }
  addCookie(res, 'rh_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
  if (remoteName(req)) addCookie(res, 'rh_noauto=1; Path=/; HttpOnly; SameSite=Lax' + (isHttps(req) ? '; Secure' : ''));
  return { ok: true };
});
route('POST', '/api/login/portal', { auth: false }, (req, u, b, res) => {
  const name = remoteName(req); if (!name) fail(400, 'Keine Anmeldung über das Portal erkannt');
  const user = portalAccount(name, req); if (!user) fail(403, Object.keys(D().users).length ? 'Dieses Konto ist gesperrt' : 'RetroHub ist noch nicht eingerichtet');
  if (req.sessionKey) { delete D().sessions[req.sessionKey]; store.save(); }
  addCookie(res, 'rh_noauto=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
  setSession(req, res, user, 'portal'); audit(user, 'angemeldet-über-portal', clientIp(req)); return { user: pub(user) };
});

/* Konto samt Kinderprofilen, Sitzungen und Spielständen entfernen */
function deleteUser(t) {
  killSessions(t.id); leaveCouch(t.id);
  for (const d of Object.values(D().tvDevices || {})) { d.profiles = (d.profiles || []).filter((id) => id !== t.id); d.pinFor = (d.pinFor || []).filter((id) => id !== t.id); }
  delete D().users[t.id]; delete D().favorites[t.id]; delete D().progress[t.id]; delete D().notifications[t.id]; delete D().stats[t.id]; if (D().playHistory) delete D().playHistory[t.id]; delete D().controls[t.id];
  D().friendships = D().friendships.filter((f) => f.a !== t.id && f.b !== t.id);
  fs.rmSync(path.join(SAVE_DIR, t.id), { recursive: true, force: true });
  for (const c of Object.values(D().users)) if (c.parentId === t.id) deleteUser(c);
  store.save();
}

module.exports = { ensureSetupCode, hashPw, verifyPw, sessionUser, portalApiUser, portalSession, killSessions, validName, validPw, deleteUser, parseCookies, isHttps, addCookie, setSession };
