'use strict';
/* Profilwahl am Fernseher (10.3, Konzept mockup/konzept-10-3.md):
   Ein Elternteil oder Admin richtet ein Gerät einmal ein (Cookie rh_tv, 1 Jahr, nur als SHA-256 gespeichert).
   Ohne Sitzung zeigt das Gerät dann „Wer spielt?“: Kinder starten direkt (oder mit ihrer PIN, wenn verlangt),
   Erwachsene mit ihrer 4-stelligen Fernseher-PIN. Sitzungen vom Fernseher (via 'tv') enden nach 4 h ohne Nutzung
   und dürfen keine Administration (siehe server.js). */
const crypto = require('crypto');
const { store, D, now, newId, sha256, clean, limited, hits, buckets, pub, audit } = require('./core');
const { fail, route, clientIp } = require('./http');
const { verifyPw, hashPw, parseCookies, isHttps, addCookie, setSession, killSessions } = require('./auth');
const { playStatus } = require('./playtime');

const TV_COOKIE_DAYS = 365, MAX_PROFILES = 12;
function devices() { return D().tvDevices || (D().tvDevices = {}); }
function deviceOf(req) {
  const tok = parseCookies(req.headers.cookie).rh_tv; if (!tok || tok.length > 100) return null;
  const h = sha256(tok); return Object.values(devices()).find((d) => d.tokenHash === h) || null;
}
const isTvSession = (req) => { const s = req.sessionKey && D().sessions[req.sessionKey]; return !!(s && s.via === 'tv'); };
const notFromTv = (req) => { if (isTvSession(req)) fail(403, 'Am Fernseher nicht möglich – bitte mit Passwort anmelden'); };
// Wer darf auf einem Gerät erscheinen: eigene Kinder und man selbst, Admins alle aktiven Konten
function candidates(u) {
  return Object.values(D().users).filter((x) => !x.disabled && (x.id === u.id || (x.role === 'child' && x.parentId === u.id) || u.role === 'admin'));
}
const mayManage = (u, d) => d.owner === u.id || u.role === 'admin';
function profileList(d) {
  return (d.profiles || []).map((id) => D().users[id]).filter((x) => x && !x.disabled && (x.role === 'child' || x.tvPinHash));
}
function profileView(d, x) {
  const child = x.role === 'child', pt = child ? playStatus(x) : null;
  return { id: x.id, display: x.display, color: x.color, role: x.role, needsPin: !child || (d.pinFor || []).includes(x.id),
    remainingMin: pt ? pt.remainingMin : null, allowed: pt ? pt.allowed : true, reason: pt ? pt.reason : null };
}
function deviceView(d, req) {
  return { id: d.id, name: d.name, owner: (D().users[d.owner] || {}).display || null, current: deviceOf(req) === d, createdAt: d.createdAt, lastSeen: d.lastSeen || null,
    profiles: (d.profiles || []).filter((id) => D().users[id]).map((id) => ({ id, display: D().users[id].display, role: D().users[id].role, hidden: !profileList(d).some((x) => x.id === id) })), pinFor: d.pinFor || [] };
}
function validProfiles(u, b) {
  const allowed = new Set(candidates(u).map((x) => x.id));
  const profiles = [...new Set(Array.isArray(b.profiles) ? b.profiles.map(String) : [])];
  if (!profiles.length) fail(400, 'Bitte mindestens ein Profil wählen');
  if (profiles.length > MAX_PROFILES || profiles.some((id) => !allowed.has(id))) fail(400, 'Profil nicht erlaubt');
  const pinFor = [...new Set(Array.isArray(b.pinFor) ? b.pinFor.map(String) : [])].filter((id) => profiles.includes(id) && (D().users[id] || {}).role === 'child');
  return { profiles, pinFor };
}

/* Verwalten (nur mit normaler Anmeldung, nicht über eine Fernseher-Sitzung) */
route('GET', '/api/tv/candidates', { role: 'adult' }, (req, u) => ({
  candidates: candidates(u).map((x) => ({ id: x.id, display: x.display, name: x.name, role: x.role, color: x.color, hasPin: x.role === 'child' ? true : !!x.tvPinHash, self: x.id === u.id }))
}));
route('GET', '/api/tv/devices', { role: 'adult' }, (req, u) => ({ devices: Object.values(devices()).filter((d) => mayManage(u, d)).sort((a, b) => (b.lastSeen || b.createdAt) - (a.lastSeen || a.createdAt)).map((d) => deviceView(d, req)) }));
// Dieses Gerät einrichten (oder, wenn es schon eingerichtet ist, seine Profile ändern)
route('POST', '/api/tv/devices', { role: 'adult' }, (req, u, b, res) => {
  notFromTv(req);
  const name = clean(b.name, 40) || 'Fernseher', pr = validProfiles(u, b); let d = deviceOf(req);
  if (d && mayManage(u, d)) { Object.assign(d, { name }, pr); store.save(); audit(u, 'fernseher-geändert', name); return { device: deviceView(d, req) }; }
  if (Object.keys(devices()).length >= 50) fail(409, 'Zu viele Fernseher-Geräte – bitte alte entfernen');
  const tok = crypto.randomBytes(32).toString('base64url');
  d = { id: newId('t'), name, owner: u.id, tokenHash: sha256(tok), createdAt: now(), lastSeen: now(), ...pr };
  devices()[d.id] = d; store.save(); audit(u, 'fernseher-eingerichtet', name);
  addCookie(res, 'rh_tv=' + tok + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + TV_COOKIE_DAYS * 86400 + (isHttps(req) ? '; Secure' : ''));
  req.headers.cookie = 'rh_tv=' + tok; // für deviceView (current)
  return { device: deviceView(d, req) };
});
route('PATCH', '/api/tv/devices/:id', { role: 'adult' }, (req, u, b, res, p) => {
  notFromTv(req); const d = devices()[p.id]; if (!d || !mayManage(u, d)) fail(404, 'Gerät nicht gefunden');
  if (b.name !== undefined) { const n = clean(b.name, 40); if (!n) fail(400, 'Name fehlt'); d.name = n; }
  if (b.profiles !== undefined) Object.assign(d, validProfiles(u, b));
  store.save(); audit(u, 'fernseher-geändert', d.name); return { device: deviceView(d, req) };
});
function endDeviceSessions(id) { for (const [k, s] of Object.entries(D().sessions)) if (s.tvDevice === id) delete D().sessions[k]; store.save(); }
route('DELETE', '/api/tv/devices/:id', { role: 'adult' }, (req, u, b, res, p) => {
  notFromTv(req); const d = devices()[p.id]; if (!d || !mayManage(u, d)) fail(404, 'Gerät nicht gefunden');
  delete devices()[d.id]; endDeviceSessions(d.id); audit(u, 'fernseher-entfernt', d.name);
  if (deviceOf(req) === null) addCookie(res, 'rh_tv=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
  return { ok: true };
});

/* Fernseher-PIN im eigenen Konto (nur Erwachsene, 4 Ziffern, mit aktuellem Passwort) */
route('PUT', '/api/me/tv-pin', { role: 'adult' }, async (req, u, b) => {
  notFromTv(req);
  if (u.pwHash && !(await verifyPw(String(b.currentPassword || ''), u.pwHash))) fail(403, 'Aktuelles Passwort ist falsch');
  if (b.pin === null) { delete u.tvPinHash; store.save(); audit(u, 'fernseher-pin-entfernt'); return { hasTvPin: false }; }
  if (!/^\d{4}$/.test(String(b.pin || ''))) fail(400, 'Die PIN hat genau 4 Ziffern');
  u.tvPinHash = await hashPw(String(b.pin)); store.save(); audit(u, 'fernseher-pin-gesetzt'); return { hasTvPin: true };
});
route('GET', '/api/me/tv-pin', { role: 'adult' }, (req, u) => ({ hasTvPin: !!u.tvPinHash }));

/* Profilwahl ohne Anmeldung – nur mit gültigem Geräte-Cookie */
route('GET', '/api/tv/profiles', { auth: false }, (req) => {
  const d = deviceOf(req); if (!d) fail(404, 'Dieses Gerät ist nicht als Fernseher eingerichtet');
  return { device: { name: d.name }, profiles: profileList(d).map((x) => profileView(d, x)) };
});
route('POST', '/api/tv/login', { auth: false }, async (req, u, b, res) => {
  const d = deviceOf(req); if (!d) fail(404, 'Dieses Gerät ist nicht als Fernseher eingerichtet');
  const x = profileList(d).find((y) => y.id === String(b.user || '')); if (!x) fail(404, 'Profil nicht auf diesem Gerät');
  const key = 'tvpin:' + d.id + ':' + x.id, need = profileView(d, x).needsPin;
  if (need) {
    if (hits(key) >= 5 || hits('tvpin-ip:' + clientIp(req)) >= 30) fail(429, 'Zu viele falsche PINs – bitte 10 Minuten warten');
    const ok = await verifyPw(String(b.pin || ''), x.role === 'child' ? x.pwHash : x.tvPinHash);
    if (!ok) { limited(key, Infinity, 600e3); limited('tvpin-ip:' + clientIp(req), Infinity, 600e3); audit(x, 'fernseher-pin-falsch', d.name); fail(403, 'PIN stimmt nicht · noch ' + Math.max(0, 5 - hits(key)) + ' Versuche'); }
    buckets.delete(key);
  }
  if (req.sessionKey) { delete D().sessions[req.sessionKey]; req.sessionKey = null; }
  setSession(req, res, x, 'tv'); D().sessions[req.sessionKey].tvDevice = d.id; d.lastSeen = now(); store.save();
  audit(x, 'angemeldet-am-fernseher', d.name); return { user: pub(x) };
});

module.exports = { deviceOf, isTvSession, devices, endDeviceSessions, killSessions };
