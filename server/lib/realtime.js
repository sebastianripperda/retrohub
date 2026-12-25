'use strict';
// Gemeinsamer Echtzeit-Zustand (Sockets, Couch-Sessions, Netplay-Räume) und Versand an verbundene Clients
const { store, D, now, newId, displayOf } = require('./core');

/* ---------- Echtzeit: Sockets, Präsenz, Couch-Modus ---------- */
const sockets = new Map();        // ws -> { uid, couch }
const userSockets = new Map();    // uid -> Set(ws)
const couches = new Map();        // id -> Couch-Session
const userCouch = new Map();      // uid -> couchId (als Controller)
const leaveTimers = new Map();
function sendTo(uid, msg) { for (const ws of userSockets.get(uid) || []) ws.send(msg); }
function broadcast(msg, filter) { for (const [ws, s] of sockets) { const u = D().users[s.uid]; if (u && (!filter || filter(u))) ws.send(msg); } }
function pushFriends(...ids) { for (const id of ids) sendTo(id, { t: 'friends' }); }
function lobbyTitleOf(uid) { const c = couches.get(userCouch.get(uid)); return c ? 'Couch: ' + c.gameTitle : null; }
function couchView(c) { return { id: c.id, code: c.code, hostId: c.hostId, hostName: displayOf(c.hostId), gameId: c.gameId, gameTitle: c.gameTitle, system: c.system, displays: c.displays.size, players: c.players.map((p) => ({ id: p.id, display: displayOf(p.id), color: (D().users[p.id] || {}).color, slot: p.slot, online: userSockets.has(p.id) })) }; }
function pushCouch(c) { const v = { t: 'couch', couch: couchView(c) }; for (const ws of c.displays) ws.send(v); for (const p of c.players) sendTo(p.id, v); }
function closeCouch(c) { couches.delete(c.id); for (const p of c.players) { userCouch.delete(p.id); sendTo(p.id, { t: 'couch', couch: null, closed: true }); } for (const ws of c.displays) ws.send({ t: 'couch', couch: null, closed: true, display: true }); }
function leaveCouch(uid) {
  const c = couches.get(userCouch.get(uid)); userCouch.delete(uid); if (!c) return;
  c.players = c.players.filter((p) => p.id !== uid); sendTo(uid, { t: 'couch', couch: null });
  if (!c.players.length && !c.displays.size) couches.delete(c.id); else pushCouch(c);
}
const netRooms = new Map(); // sessionid -> { domain, gameId, name, max, password, owner, players: {userid: extra}, sockets: Set }

/* Benachrichtigungen */
function notify(uid, type, text, data) {
  const list = D().notifications[uid] || (D().notifications[uid] = []);
  const n = { id: newId('n'), type, text, data: data || null, at: now(), read: false };
  list.push(n); if (list.length > 200) list.splice(0, list.length - 200);
  store.save(); sendTo(uid, { t: 'notify', n });
}

module.exports = { sockets, userSockets, couches, userCouch, leaveTimers, netRooms, sendTo, broadcast, pushFriends, lobbyTitleOf, pushCouch, closeCouch, leaveCouch, notify };
