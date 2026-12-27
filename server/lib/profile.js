'use strict';
// Eigenes Konto (Profil, Favoriten, Fortschritt) und Kinderprofile
const crypto = require('crypto');
const { store, D, now, newId, clean, RATINGS, COLORS, pub, audit } = require('./core');
const { fail, route } = require('./http');
const { hashPw, verifyPw, killSessions, validName, validPw, deleteUser } = require('./auth');
const { sendTo } = require('./realtime');
const { LIMITS, REQ_PER_DAY, EXC_UNTIL, hm, lockView, playStatus, history, week, weekOffset, addBonus } = require('./playtime');

route('PATCH', '/api/me', {}, async (req, u, b) => {
  if (b.display !== undefined) { const d = clean(b.display, 24); if (!d) fail(400, 'Anzeigename fehlt'); u.display = d; }
  if (b.color !== undefined) { if (!COLORS.includes(b.color)) fail(400, 'Farbe nicht erlaubt'); u.color = b.color; }
  // Sprache der Oberfläche (10.0): auto = Sprache des Browsers
  if (b.lang !== undefined) { if (!['auto', 'de', 'en'].includes(b.lang)) fail(400, 'Sprache nicht erlaubt'); if (b.lang === 'auto') delete u.lang; else u.lang = b.lang; }
  if (b.newPassword !== undefined) {
    if (u.pwHash && !(await verifyPw(String(b.currentPassword || ''), u.pwHash))) fail(403, 'Aktuelles Passwort ist falsch');
    u.pwHash = await hashPw(validPw(b.newPassword, u.role === 'child' ? 4 : 8));
    for (const [k, s] of Object.entries(D().sessions)) if (s.userId === u.id && k !== req.sessionKey) delete D().sessions[k];
    audit(u, 'passwort-geändert');
  }
  store.save(); return { user: pub(u) };
});
route('GET', '/api/me/data', {}, (req, u) => ({
  favorites: D().favorites[u.id] || [], progress: D().progress[u.id] || { best: {}, time: {}, plays: {}, last: null }, stats: D().stats[u.id] || {}
}));
route('PUT', '/api/me/favorites', {}, (req, u, b) => {
  if (!Array.isArray(b.favorites)) fail(400, 'Liste erwartet');
  D().favorites[u.id] = [...new Set(b.favorites.map((x) => clean(x, 40)).filter(Boolean))].slice(0, 500); store.save(); return { favorites: D().favorites[u.id] };
});
const BEST_MIN = { lightsout: true };
route('POST', '/api/me/progress', {}, (req, u, b) => {
  const game = clean(b.game, 40); if (!/^[a-z0-9-]+$/.test(game)) fail(400, 'Spiel-ID ungültig');
  const p = D().progress[u.id] || (D().progress[u.id] = { best: {}, time: {}, plays: {}, last: null });
  const sec = Math.max(0, Math.min(86400, Math.round(Number(b.seconds) || 0)));
  p.time[game] = (p.time[game] || 0) + sec; p.last = { id: game, at: now() }; (p.at || (p.at = {}))[game] = now();
  let record = false;
  const rounds = b.round === true ? 1 : Math.max(0, Math.min(1000, Math.round(Number(b.rounds) || 0)));
  if (rounds) p.plays[game] = (p.plays[game] || 0) + rounds;
  if (b.score !== undefined && Number.isFinite(Number(b.score))) {
    const v = Number(b.score), old = p.best[game];
    if (old === undefined || (BEST_MIN[game] ? v < old : v > old)) { p.best[game] = v; record = true; }
  }
  store.save(); return { progress: p, record };
});

/* Kinderprofile */
route('GET', '/api/children', {}, (req, u) => ({ children: Object.values(D().users).filter((c) => c.role === 'child' && (c.parentId === u.id || u.role === 'admin')).map((c) => Object.assign(pub(c), { playtime: playStatus(c) })), lock: u.role === 'child' ? null : lockView() }));
route('POST', '/api/children', { role: 'adult' }, async (req, u, b) => {
  const name = validName(b.name); const pw = validPw(b.password, 4);
  const c = { id: newId('u'), name, display: clean(b.display, 24) || name, role: 'child', parentId: u.id, maxRating: RATINGS.includes(Number(b.maxRating)) ? Number(b.maxRating) : 6, pwHash: await hashPw(pw), color: COLORS[crypto.randomInt(COLORS.length)], createdAt: new Date().toISOString(), disabled: false };
  D().users[c.id] = c; store.save(); audit(u, 'kinderprofil-angelegt', name); return { child: pub(c) };
});
function ownChild(u, id) { const c = D().users[id]; if (!c || c.role !== 'child' || (c.parentId !== u.id && u.role !== 'admin')) fail(404, 'Kinderprofil nicht gefunden'); return c; }
route('PATCH', '/api/children/:id', { role: 'adult' }, async (req, u, b, res, p) => {
  const c = ownChild(u, p.id);
  if (b.password !== undefined) { c.pwHash = await hashPw(validPw(b.password, 4)); killSessions(c.id); }
  if (b.display !== undefined) c.display = clean(b.display, 24) || c.display;
  if (b.maxRating !== undefined) { const r = Number(b.maxRating); if (![0, 6, 12, 16].includes(r)) fail(400, 'Freigabe muss 0, 6, 12 oder 16 sein'); c.maxRating = r; sendTo(c.id, { t: 'library' }); }
  if (b.limitMin !== undefined) { const m = Number(b.limitMin); if (!LIMITS.includes(m)) fail(400, 'Spielzeit: 0, 30, 45, 60, 90, 120 oder 180 Minuten'); c.limitMin = m; }
  if (b.weekendBonus !== undefined) { const m = Number(b.weekendBonus); if (![0, 30, 60].includes(m)) fail(400, 'Wochenende: 0, 30 oder 60 Minuten'); c.weekendBonus = m; }
  if (b.windowFrom !== undefined || b.windowTo !== undefined) {
    const f = b.windowFrom === undefined ? c.windowFrom : b.windowFrom, t = b.windowTo === undefined ? c.windowTo : b.windowTo;
    if (!f && !t) { c.windowFrom = null; c.windowTo = null; } else { if (hm(f) === null || hm(t) === null || hm(f) >= hm(t)) fail(400, 'Zeitfenster: Beginn und Ende als HH:MM, Beginn vor Ende'); c.windowFrom = f; c.windowTo = t; }
  }
  // Zeit-Anfragen (10.3)
  if (b.requestsPerDay !== undefined) { const n = Number(b.requestsPerDay); if (!REQ_PER_DAY.includes(n)) fail(400, 'Anfragen pro Tag: 0, 1, 2, 3 oder 5'); c.requestsPerDay = n; }
  if (b.exceptionUntil !== undefined) { if (b.exceptionUntil !== null && !EXC_UNTIL.includes(b.exceptionUntil)) fail(400, 'Ausnahmen bis 20:00, 21:00, 22:00 oder nie'); c.exceptionUntil = b.exceptionUntil; }
  if (b.limitMin !== undefined || b.weekendBonus !== undefined || b.windowFrom !== undefined || b.windowTo !== undefined || b.requestsPerDay !== undefined || b.exceptionUntil !== undefined) sendTo(c.id, { t: 'playtime' });
  store.save(); audit(u, 'kinderprofil-geändert', c.name + (b.maxRating !== undefined ? ' (Freigabe bis ' + c.maxRating + ')' : '')); return { child: pub(c) };
});
// Verlängern: Eltern im eigenen Konto …
route('POST', '/api/children/:id/playtime', { role: 'adult' }, (req, u, b, res, p) => {
  const c = ownChild(u, p.id); const m = Number(b.minutes); if (![5, 15, 30, 60].includes(m)) fail(400, 'Verlängerung: 5, 15, 30 oder 60 Minuten');
  addBonus(c.id, m); store.save(); sendTo(c.id, { t: 'playtime' }); audit(u, 'spielzeit-verlängert', c.name + ' +' + m + ' Min.'); return { playtime: playStatus(c) };
});
route('GET', '/api/children/:id/playtime/history', { role: 'adult' }, (req, u, b, res, p, url) => ({ history: history(ownChild(u, p.id), url.searchParams.get('days') === '30' ? 30 : 7) }));
route('GET', '/api/children/:id/playtime/week', { role: 'adult' }, (req, u, b, res, p, url) => ({ week: week(ownChild(u, p.id), weekOffset(url)) }));
route('DELETE', '/api/children/:id', { role: 'adult' }, (req, u, b, res, p) => { const c = ownChild(u, p.id); deleteUser(c); audit(u, 'kinderprofil-gelöscht', c.name); return { ok: true }; });

/* Tastenbelegung pro Person (9.6): Steuerung aus dem Emulator-Menü je Kern, auf allen Geräten gleich */
const CORE_RE = /^[a-z0-9_]{1,40}$/;
function validControls(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) fail(400, 'Belegung ungültig');
  const out = {};
  for (const [pl, keys] of Object.entries(c)) {
    if (!/^[0-3]$/.test(pl) || !keys || typeof keys !== 'object' || Array.isArray(keys)) fail(400, 'Belegung ungültig');
    out[pl] = {};
    for (const [k, v] of Object.entries(keys)) {
      if (!/^(\d|[12]\d)$/.test(k) || !v || typeof v !== 'object' || Array.isArray(v)) fail(400, 'Belegung ungültig');
      const e = {};
      for (const [f, x] of Object.entries(v)) {
        if (f !== 'value' && f !== 'value2') fail(400, 'Belegung ungültig');
        if (typeof x === 'number' ? !Number.isInteger(x) || x < -1 || x > 9999 : typeof x !== 'string' || x.length > 40) fail(400, 'Belegung ungültig');
        e[f] = x;
      }
      out[pl][k] = e;
    }
  }
  return out;
}
const ctlOf = (u) => D().controls[u.id] || (D().controls[u.id] = {});
route('GET', '/api/me/controls', {}, (req, u) => ({ controls: Object.entries(D().controls[u.id] || {}).map(([core, x]) => ({ core, at: x.at })) }));
route('GET', '/api/me/controls/:core', {}, (req, u, b, res, p) => { const x = (D().controls[u.id] || {})[p.core]; return { core: p.core, controls: x ? x.controls : null }; });
route('PUT', '/api/me/controls/:core', {}, (req, u, b, res, p) => {
  if (!CORE_RE.test(p.core)) fail(400, 'Kern unbekannt');
  if (Buffer.byteLength(JSON.stringify(b.controls || null)) > 16384) fail(413, 'Belegung zu groß');
  const all = ctlOf(u); if (!all[p.core] && Object.keys(all).length >= 60) fail(400, 'Zu viele Belegungen');
  all[p.core] = { controls: validControls(b.controls), at: now() }; store.save(); return { ok: true };
});
route('DELETE', '/api/me/controls/:core', {}, (req, u, b, res, p) => { const all = ctlOf(u); if (p.core === 'alle') D().controls[u.id] = {}; else delete all[p.core]; store.save(); return { ok: true }; });
