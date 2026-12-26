'use strict';
// Gemeinsame Grundlagen: Datenhaltung, IDs, Protokoll, Ratenbegrenzung, Nutzer-Hilfen, Audit
const crypto = require('crypto');
const { Store } = require('./store');
const { DB_DIR } = require('./config');

const store = new Store(DB_DIR);
const D = () => store.data;
const now = () => Date.now();
const newId = (p) => p + crypto.randomBytes(9).toString('base64url');
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
function clean(s, max) { return String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max); }
function log(...a) { console.log(new Date().toISOString(), ...a); }

/* ---------- Ratenbegrenzung ---------- */
const buckets = new Map();
function limited(key, max, ms) {
  const t = now(); let b = buckets.get(key);
  if (!b || b.reset < t) { b = { n: 0, reset: t + ms }; buckets.set(key, b); }
  b.n++; return b.n > max;
}
// Nur zählen, nicht erhöhen (für Anmeldesperre: zählt ausschließlich Fehlversuche)
function hits(key) { const b = buckets.get(key); return b && b.reset >= now() ? b.n : 0; }
setInterval(() => { const t = now(); for (const [k, b] of buckets) if (b.reset < t) buckets.delete(k); }, 60000).unref();

/* ---------- Hilfen für Nutzer, Audit, Benachrichtigungen ---------- */
const NAME_RE = /^[a-z0-9][a-z0-9_.-]{2,23}$/;
const RATINGS = [0, 6, 12, 16, 18];
function pub(u) { return u ? { id: u.id, name: u.name, display: u.display, role: u.role, color: u.color, parentId: u.parentId || null, maxRating: u.role === 'child' ? (RATINGS.includes(u.maxRating) ? u.maxRating : 6) : null, limitMin: u.role === 'child' ? (u.limitMin || 0) : null, windowFrom: u.role === 'child' ? (u.windowFrom || null) : null, windowTo: u.role === 'child' ? (u.windowTo || null) : null, weekendBonus: u.role === 'child' ? (u.weekendBonus || 0) : null, lang: u.lang === 'de' || u.lang === 'en' ? u.lang : 'auto',
  // Zeit-Anfragen (10.3): Anzahl pro Tag (Standard 2) und späteste Uhrzeit für Ausnahmen außerhalb des Zeitfensters (Standard 21:00, null = nie)
  requestsPerDay: u.role === 'child' ? ([0, 1, 2, 3, 5].includes(u.requestsPerDay) ? u.requestsPerDay : 2) : null,
  exceptionUntil: u.role === 'child' ? (u.exceptionUntil === undefined ? '21:00' : u.exceptionUntil) : null } : null; }
function displayOf(id) { const u = D().users[id]; return u ? u.display : 'Gelöschtes Konto'; }
function findByName(name) { return Object.values(D().users).find((u) => u.name === String(name || '').toLowerCase()); }
function audit(actor, action, detail) {
  D().audit.push({ at: new Date().toISOString(), actor: actor ? actor.name : 'system', action, detail: detail || '' });
  if (D().audit.length > 2000) D().audit.splice(0, D().audit.length - 2000);
  store.save();
}
const COLORS = ['#FF7A66', '#3DD6C1', '#A99BFF', '#FFC94A', '#FF9F5A', '#6CB4FF', '#FF85BA', '#8BE09D'];

module.exports = { store, D, now, newId, sha256, clean, log, buckets, limited, hits, NAME_RE, RATINGS, COLORS, pub, displayOf, findByName, audit };
