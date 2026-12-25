'use strict';
// Freunde, Chat, Direktnachrichten, Benachrichtigungen und Turniere
const { store, D, now, newId, clean, limited, pub, displayOf, findByName } = require('./core');
const { fail, route } = require('./http');
const { userSockets, sendTo, broadcast, pushFriends, lobbyTitleOf, notify } = require('./realtime');

/* Freunde */
const pairKey = (a, b) => (a < b ? [a, b] : [b, a]);
function rel(a, b) { const [x, y] = pairKey(a, b); return D().friendships.find((f) => f.a === x && f.b === y); }
function areFriends(a, b) { const r = rel(a, b); return !!r && r.status === 'accepted'; }
function friendIds(uid) { return D().friendships.filter((f) => f.status === 'accepted' && (f.a === uid || f.b === uid)).map((f) => (f.a === uid ? f.b : f.a)); }
route('GET', '/api/friends', { role: 'adult' }, (req, u) => {
  const mine = D().friendships.filter((f) => f.a === u.id || f.b === u.id);
  const other = (f) => (f.a === u.id ? f.b : f.a);
  const card = (id) => Object.assign(pub(D().users[id]) || { id, display: 'Gelöschtes Konto' }, { online: userSockets.has(id), lobby: lobbyTitleOf(id) });
  return {
    friends: mine.filter((f) => f.status === 'accepted').map((f) => card(other(f))),
    incoming: mine.filter((f) => f.status === 'pending' && f.from !== u.id).map((f) => card(other(f))),
    outgoing: mine.filter((f) => f.status === 'pending' && f.from === u.id).map((f) => card(other(f)))
  };
});
route('POST', '/api/friends/request', { role: 'adult' }, (req, u, b) => {
  if (limited('friendreq:' + u.id, 30, 3600e3)) fail(429, 'Zu viele Anfragen');
  const t = findByName(b.name); if (!t || t.role === 'child' || t.disabled) fail(404, 'Kein Konto mit diesem Benutzernamen');
  if (t.id === u.id) fail(400, 'Das bist du selbst');
  const r = rel(u.id, t.id);
  if (r && r.status === 'accepted') fail(409, 'Ihr seid bereits befreundet');
  if (r && r.from === t.id) { r.status = 'accepted'; store.save(); notify(t.id, 'friend', u.display + ' hat deine Freundschaftsanfrage angenommen'); pushFriends(u.id, t.id); return { status: 'accepted' }; }
  if (r) fail(409, 'Anfrage wurde bereits gesendet');
  const [a, bb] = pairKey(u.id, t.id); D().friendships.push({ a, b: bb, status: 'pending', from: u.id, at: now() }); store.save();
  notify(t.id, 'friend-request', u.display + ' möchte mit dir befreundet sein', { from: u.id }); pushFriends(t.id); return { status: 'pending' };
});
route('POST', '/api/friends/:id/accept', { role: 'adult' }, (req, u, b, res, p) => {
  const r = rel(u.id, p.id); if (!r || r.status !== 'pending' || r.from === u.id) fail(404, 'Keine offene Anfrage');
  r.status = 'accepted'; store.save(); notify(p.id, 'friend', u.display + ' hat deine Freundschaftsanfrage angenommen'); pushFriends(u.id, p.id); return { ok: true };
});
route('DELETE', '/api/friends/:id', { role: 'adult' }, (req, u, b, res, p) => {
  const r = rel(u.id, p.id); if (!r) fail(404, 'Keine Verbindung'); D().friendships.splice(D().friendships.indexOf(r), 1); store.save(); pushFriends(u.id, p.id); return { ok: true };
});

/* Chat und Direktnachrichten */
const CHANNELS = { allgemein: 'Allgemein', couchabend: 'Couch-Abend' };
function channelKey(u, ch) {
  if (CHANNELS[ch]) return { key: 'c:' + ch, members: null };
  const m = /^dm:(u[\w-]+)$/.exec(ch); if (!m) fail(404, 'Kanal unbekannt');
  if (!areFriends(u.id, m[1])) fail(403, 'Direktnachrichten nur unter Freunden');
  const [a, b] = pairKey(u.id, m[1]); return { key: 'dm:' + a + ':' + b, members: [a, b], other: m[1] };
}
const msgView = (m) => ({ id: m.id, from: m.from, display: displayOf(m.from), color: (D().users[m.from] || {}).color, text: m.text, at: m.at });
route('GET', '/api/chat/:ch', { role: 'adult' }, (req, u, b, res, p) => { const c = channelKey(u, p.ch); return { messages: (D().messages[c.key] || []).slice(-100).map(msgView) }; });
route('POST', '/api/chat/:ch', { role: 'adult' }, (req, u, b, res, p) => {
  if (limited('chat:' + u.id, 20, 10e3)) fail(429, 'Bitte langsamer schreiben');
  const c = channelKey(u, p.ch); const text = clean(b.text, 500); if (!text) fail(400, 'Nachricht ist leer');
  const list = D().messages[c.key] || (D().messages[c.key] = []);
  const m = { id: newId('m'), from: u.id, text, at: now() }; list.push(m); if (list.length > 500) list.splice(0, list.length - 500); store.save();
  const out = { t: 'chat', channel: c.members ? null : p.ch, dm: c.members ? true : false, message: msgView(m) };
  if (c.members) {
    for (const id of c.members) sendTo(id, Object.assign({}, out, { channel: 'dm:' + (id === u.id ? c.other : u.id) }));
    notify(c.other, 'dm', u.display + ': ' + text.slice(0, 80), { from: u.id });
  } else broadcast(out, (cu) => cu.role !== 'child');
  return { message: msgView(m) };
});

/* Benachrichtigungen */
route('GET', '/api/notifications', {}, (req, u) => ({ notifications: (D().notifications[u.id] || []).slice(-50).reverse() }));
route('POST', '/api/notifications/read', {}, (req, u) => { (D().notifications[u.id] || []).forEach((n) => { n.read = true; }); store.save(); return { ok: true }; });

/* Turniere */
const newRounds = () => [[null, null, null, null], [null, null], [null]];
route('GET', '/api/tournaments', {}, () => ({ tournaments: D().tournaments }));
route('POST', '/api/tournaments', { role: 'adult' }, (req, u, b) => {
  const players = (Array.isArray(b.players) ? b.players : []).map((x) => clean(x, 24)).filter(Boolean);
  if (players.length !== 8 || new Set(players).size !== 8) fail(400, 'Genau 8 verschiedene Namen eintragen');
  const t = { id: newId('t'), name: clean(b.name, 40) || 'Turnier', game: clean(b.game, 40) || '', players, rounds: newRounds(), createdBy: u.id, createdAt: now() };
  D().tournaments.unshift(t); D().tournaments.splice(20); store.save(); broadcast({ t: 'tournaments' }); return { tournament: t };
});
route('POST', '/api/tournaments/:id/result', {}, (req, u, b, res, p) => {
  const t = D().tournaments.find((x) => x.id === p.id); if (!t) fail(404, 'Turnier nicht gefunden');
  if (t.createdBy !== u.id && u.role !== 'admin') fail(403, 'Nur die Turnierleitung trägt Ergebnisse ein');
  const ri = Number(b.round), mi = Number(b.match); if (!t.rounds[ri] || t.rounds[ri][mi] === undefined) fail(400, 'Begegnung unbekannt');
  const cand = ri === 0 ? [t.players[mi * 2], t.players[mi * 2 + 1]] : [t.rounds[ri - 1][mi * 2], t.rounds[ri - 1][mi * 2 + 1]];
  if (!cand.includes(b.winner) || !b.winner) fail(400, 'Gewinner gehört nicht zur Begegnung');
  t.rounds[ri][mi] = b.winner; let idx = mi; for (let k = ri + 1; k < t.rounds.length; k++) { idx = Math.floor(idx / 2); t.rounds[k][idx] = null; }
  store.save(); broadcast({ t: 'tournaments' }); return { tournament: t };
});
route('DELETE', '/api/tournaments/:id', {}, (req, u, b, res, p) => {
  const i = D().tournaments.findIndex((x) => x.id === p.id); if (i < 0) fail(404, 'Turnier nicht gefunden');
  if (D().tournaments[i].createdBy !== u.id && u.role !== 'admin') fail(403, 'Keine Berechtigung');
  D().tournaments.splice(i, 1); store.save(); broadcast({ t: 'tournaments' }); return { ok: true };
});

module.exports = { friendIds };
