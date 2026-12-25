'use strict';
// WebSocket /ws: Präsenz, Couch-Modus (Handys als Controller), Lebenszeichen
const crypto = require('crypto');
const { VERSION } = require('./config');
const { D, now, newId, clean, limited, pub } = require('./core');
const { sameOrigin } = require('./http');
const { sessionUser } = require('./auth');
const { sockets, userSockets, couches, userCouch, leaveTimers, sendTo, pushCouch, closeCouch, leaveCouch } = require('./realtime');
const { lib, canSee } = require('./games');
const { friendIds } = require('./social');
const wslib = require('./ws');

function presence(uid, online) { for (const f of friendIds(uid)) sendTo(f, { t: 'presence', id: uid, online }); }
function newCode() { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let c; do { c = ''; for (let i = 0; i < 4; i++) c += A[crypto.randomInt(A.length)]; } while ([...couches.values()].some((x) => x.code === c)); return c; }
const MAX_PADS = 4;
function handleWs(ws, s, m) {
  const u = D().users[s.uid]; if (!u) return ws.close(4001);
  switch (m.t) {
    case 'ping': return ws.send({ t: 'pong' });
    case 'couch.create': {
      const g = lib()[String(Number(m.gameId))]; if (!g || !canSee(u, g)) throw new Error('Spiel nicht gefunden');
      if (s.couch) { const old = couches.get(s.couch); if (old && old.hostId === u.id) closeCouch(old); }
      const c = { id: newId('c'), code: newCode(), hostId: u.id, gameId: g.id, gameTitle: g.title, system: g.system, displays: new Set([ws]), players: [], createdAt: now() };
      couches.set(c.id, c); s.couch = c.id; pushCouch(c); return;
    }
    case 'couch.attach': { const c = couches.get(m.id); if (!c || c.hostId !== u.id) throw new Error('Couch-Session nicht gefunden'); c.displays.add(ws); s.couch = c.id; pushCouch(c); return; }
    case 'couch.close': { const c = couches.get(s.couch); if (c && c.hostId === u.id) closeCouch(c); s.couch = null; return; }
    case 'couch.join': {
      const code = clean(m.code, 4).toUpperCase(); const c = [...couches.values()].find((x) => x.code === code);
      if (!c) throw new Error('Kein Couch-Spiel mit Code ' + code + ' gefunden');
      if (userCouch.get(u.id) === c.id) return pushCouch(c);
      if (userCouch.has(u.id)) leaveCouch(u.id);
      const used = new Set(c.players.map((p) => p.slot)); let slot = 0; while (used.has(slot)) slot++;
      if (slot >= MAX_PADS) throw new Error('Alle ' + MAX_PADS + ' Controller sind belegt');
      c.players.push({ id: u.id, slot }); userCouch.set(u.id, c.id); pushCouch(c); return;
    }
    case 'couch.leave': return leaveCouch(u.id);
    case 'pad': {
      const c = couches.get(userCouch.get(u.id)); if (!c) return;
      const p = c.players.find((x) => x.id === u.id); const btn = Number(m.button), val = Number(m.value);
      if (!p || !Number.isInteger(btn) || btn < 0 || btn > 23 || !Number.isFinite(val)) return;
      const msg = { t: 'pad', slot: p.slot, button: btn, value: Math.max(-32767, Math.min(32767, Math.round(val))) };
      for (const d of c.displays) d.send(msg); return;
    }
    default: throw new Error('Unbekannte Nachricht');
  }
}

function attach(server) {
  server.on('upgrade', (req, sock, head) => {
    const up = new URL(req.url, 'http://x').pathname;
    if (up.startsWith('/socket.io/')) return; // Netplay (Socket.IO) übernimmt selbst
    if (up !== '/ws' || !sameOrigin(req)) { sock.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    const u = sessionUser(req); if (!u) { sock.end('HTTP/1.1 401 Unauthorized\r\n\r\n'); return; }
    const ws = wslib.accept(req, sock, head); if (!ws) return;
    const s = { uid: u.id, couch: null }; sockets.set(ws, s);
    let set = userSockets.get(u.id); const first = !set; if (!set) userSockets.set(u.id, set = new Set()); set.add(ws);
    clearTimeout(leaveTimers.get(u.id)); leaveTimers.delete(u.id);
    if (first) presence(u.id, true);
    ws.send({ t: 'hello', user: pub(u), version: VERSION });
    ws.on('message', (m) => {
      if (limited(m && m.t === 'pad' ? 'pad:' + u.id : 'ws:' + u.id, m && m.t === 'pad' ? 300 : 60, 1000)) return;
      try { handleWs(ws, s, m); } catch (e) { ws.send({ t: 'error', message: e.message || 'Fehler' }); }
    });
    ws.on('close', () => {
      sockets.delete(ws); set.delete(ws);
      for (const c of [...couches.values()]) if (c.displays.delete(ws)) { if (!c.displays.size && !c.players.length) couches.delete(c.id); else pushCouch(c); }
      if (!set.size) {
        userSockets.delete(u.id); presence(u.id, false);
        const c = couches.get(userCouch.get(u.id)); if (c) pushCouch(c);
        leaveTimers.set(u.id, setTimeout(() => { leaveTimers.delete(u.id); if (!userSockets.has(u.id)) leaveCouch(u.id); }, Number(process.env.RETROHUB_LEAVE_GRACE || 20000)));
      }
    });
  });
}
setInterval(() => { for (const ws of sockets.keys()) { if (!ws.alive) { ws.close(1001, 'Zeitüberschreitung'); continue; } ws.alive = false; ws.ping(); } }, 30000).unref();

module.exports = { attach };
