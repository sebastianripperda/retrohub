'use strict';
// Netplay-Räume (Socket.IO, Namensraum /netplay) und Raumliste
const { D, now, clean, log, displayOf } = require('./core');
const { route } = require('./http');
const { sessionUser } = require('./auth');
const { netRooms } = require('./realtime');
const { lib, canSee } = require('./games');

/* ---------- Netplay (kompatibel zum EmulatorJS-Netplay, läuft lokal; experimentell) ---------- */
function netRoomList(domain, gameId, u) {
  const out = {};
  for (const [sid, r] of netRooms) if (canSee(u, lib()[String(r.gameId)] || {}) && (!domain || r.domain === domain) && (gameId === undefined || String(r.gameId) === String(gameId))) out[sid] = { room_name: r.name, current: Object.keys(r.players).length, max: r.max, password: !!r.password };
  return out;
}
function setupNetplay(httpServer) {
  let IOServer; try { IOServer = require('socket.io').Server; } catch (e) { log('Netplay nicht verfügbar (socket.io fehlt)'); return; }
  // Der Netplay-Abgleich sendet den kompletten Spielzustand (PSP bis ~40 MB)
  const io = new IOServer(httpServer, { path: '/socket.io/', serveClient: false, maxHttpBufferSize: 160 * 1048576, cors: { origin: false } });
  const nsp = io.of('/netplay');
  nsp.use((socket, next) => { const u = sessionUser(socket.request); if (!u) return next(new Error('Bitte anmelden')); socket.data.uid = u.id; next(); });
  nsp.on('connection', (socket) => {
    const leave = () => {
      const sid = socket.data.room; if (!sid) return; const r = netRooms.get(sid); socket.data.room = null; if (!r) return;
      delete r.players[socket.data.userid]; r.sockets.delete(socket.id); socket.leave(sid);
      if (!r.sockets.size || socket.id === r.owner) { nsp.to(sid).disconnectSockets(); netRooms.delete(sid); }
      else nsp.to(sid).emit('users-updated', r.players);
    };
    socket.on('open-room', (data, cb) => {
      cb = typeof cb === 'function' ? cb : () => {}; const ex = data && data.extra; if (!ex || !ex.sessionid || !ex.userid) return cb('Ungültige Anfrage');
      if (netRooms.has(ex.sessionid)) return cb('Raum existiert bereits');
      const g = lib()[String(Number(ex.game_id))]; if (!g || !canSee(D().users[socket.data.uid], g)) return cb('Spiel unbekannt');
      ex.player_name = displayOf(socket.data.uid);
      netRooms.set(ex.sessionid, { domain: clean(ex.domain, 120), gameId: g.id, gameTitle: g.title, name: clean(ex.room_name, 40) || 'Raum', max: Math.max(2, Math.min(8, Number(data.maxPlayers) || 2)), password: clean(data.password, 40), owner: socket.id, ownerUid: socket.data.uid, players: { [ex.userid]: ex }, sockets: new Set([socket.id]), createdAt: now() });
      socket.data.room = ex.sessionid; socket.data.userid = ex.userid; socket.join(ex.sessionid);
      cb(null); nsp.to(ex.sessionid).emit('users-updated', netRooms.get(ex.sessionid).players);
    });
    socket.on('join-room', (data, cb) => {
      cb = typeof cb === 'function' ? cb : () => {}; const ex = data && data.extra; if (!ex) return cb('Ungültige Anfrage');
      const r = netRooms.get(ex.sessionid); if (!r || !canSee(D().users[socket.data.uid], lib()[String(r.gameId)] || {})) return cb('Raum nicht gefunden');
      if (Object.keys(r.players).length >= r.max) return cb('Raum ist voll');
      if (r.password && String(data.password || '') !== r.password) return cb('Falsches Passwort');
      ex.player_name = displayOf(socket.data.uid); r.players[ex.userid] = ex; r.sockets.add(socket.id);
      socket.data.room = ex.sessionid; socket.data.userid = ex.userid; socket.join(ex.sessionid);
      cb(null, r.players); nsp.to(ex.sessionid).emit('users-updated', r.players);
    });
    socket.on('data-message', (data) => { const sid = socket.data.room; if (sid) socket.to(sid).emit('data-message', data); });
    socket.on('leave-room', leave); socket.on('disconnect', leave);
  });
  log('Netplay aktiv (Socket.IO, Namensraum /netplay, experimentell)');
}
route('GET', '/api/netplay/rooms', {}, (req, u) => ({ rooms: [...netRooms.entries()].filter(([, r]) => canSee(u, lib()[String(r.gameId)] || {})).map(([sid, r]) => ({ id: sid, name: r.name, gameId: r.gameId, gameTitle: r.gameTitle, host: displayOf(r.ownerUid), players: Object.keys(r.players).length, max: r.max, password: !!r.password, createdAt: r.createdAt })) }));

module.exports = { netRoomList, setupNetplay };
