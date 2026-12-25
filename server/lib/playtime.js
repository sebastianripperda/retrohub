'use strict';
// Spielzeit-Grenze für Kinderprofile (9.5) und Übersicht für eine Portal-Kachel
const { VERSION } = require('./config');
const { store, D, now, clean, limited, audit } = require('./core');
const { fail, route } = require('./http');
const { verifyPw } = require('./auth');
const { couches, netRooms } = require('./realtime');
const { SYS, lib, canSee } = require('./games');

/* Spielzeit-Grenze (9.5): Tageskonto in Ortszeit (RETROHUB_TZ, Standard Europe/Berlin), Takt jede Minute aus der App */
const TZ = process.env.RETROHUB_TZ || 'Europe/Berlin';
const LIMITS = [0, 30, 45, 60, 90, 120, 180];
const playing = new Map(); // uid -> { game, at } (wer spielt gerade, für die Portal-Übersicht)
function localNow() {
  const o = {}; new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' }).formatToParts(new Date()).forEach((x) => { o[x.type] = x.value; });
  return { day: o.year + '-' + o.month + '-' + o.day, min: Number(o.hour) * 60 + Number(o.minute), weekend: o.weekday === 'Sat' || o.weekday === 'Sun' };
}
function hm(s) { const m = /^(\d{2}):(\d{2})$/.exec(String(s || '')); return m && Number(m[1]) < 24 && Number(m[2]) < 60 ? Number(m[1]) * 60 + Number(m[2]) : null; }
/* Verlauf (9.6): Minuten pro Tag und Spiel, 60 Tage; liegt in D().playHistory[uid]['YYYY-MM-DD'] = { sec, bonus, lim, games } */
const HISTORY_DAYS = 60;
function dayKey(d) { return d.toISOString().slice(0, 10); }
function histDay(uid) {
  const all = D().playHistory || (D().playHistory = {}), h = all[uid] || (all[uid] = {}), day = localNow().day;
  if (!h[day]) {
    h[day] = { sec: 0, bonus: 0, lim: null, games: {} };
    const cut = dayKey(new Date(Date.parse(day + 'T12:00:00Z') - HISTORY_DAYS * 864e5));
    for (const k of Object.keys(h)) if (k <= cut) delete h[k];
  }
  return h[day];
}
function baseLimit(u, weekend) { return u.role === 'child' && u.limitMin ? u.limitMin + (weekend ? (u.weekendBonus || 0) : 0) : null; }
function history(u, days) {
  const h = (D().playHistory || {})[u.id] || {}, today = localNow().day, out = [], games = {};
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.parse(today + 'T12:00:00Z') - i * 864e5), k = dayKey(d), x = h[k] || {}, wd = d.getUTCDay();
    const lim = x.lim !== undefined && x.lim !== null ? x.lim : baseLimit(u, wd === 0 || wd === 6);
    out.push({ day: k, weekday: wd, min: Math.round((x.sec || 0) / 60), bonus: x.bonus || 0, limitMin: lim });
    for (const [g, s] of Object.entries(x.games || {})) games[g] = (games[g] || 0) + s;
  }
  const top = Object.entries(games).sort((a, b) => b[1] - a[1]).map(([g, s]) => ({ g: lib()[String(g).replace(/^g/, '')], min: Math.round(s / 60) }))
    .filter((x) => x.g && x.min > 0).slice(0, 3).map((x) => ({ id: 'g' + x.g.id, title: x.g.title, min: x.min }));
  const total = out.reduce((a, x) => a + x.min, 0);
  return { days: out, totalMin: total, avgMin: Math.round(total / days), extended: out.filter((x) => x.bonus > 0).length, top };
}
/* Wochenbericht (9.7): Montag bis Sonntag in Ortszeit; offset 0 = diese Woche, bis 7 Wochen zurück (Verlauf hält 60 Tage) */
function weekSum(h, u, start, upto) {
  let total = 0, over = 0, ext = 0, bonus = 0, played = 0; const games = {}, days = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(start + i * 864e5), k = dayKey(d), x = h[k] || {}, wd = d.getUTCDay(), future = k > upto;
    const min = Math.round((x.sec || 0) / 60), lim = x.lim !== undefined && x.lim !== null ? x.lim : baseLimit(u, wd === 0 || wd === 6);
    days.push({ day: k, weekday: wd, min, limitMin: lim, future });
    total += min; if (min > 0) played++; if (lim && min > lim) over++; if (x.bonus) { ext++; bonus += x.bonus; }
    for (const [g, s] of Object.entries(x.games || {})) games[g] = (games[g] || 0) + s;
  }
  return { days, total, over, ext, bonus, played, games };
}
function week(u, offset) {
  const h = (D().playHistory || {})[u.id] || {}, today = localNow().day, t0 = Date.parse(today + 'T12:00:00Z');
  const monday = t0 - ((new Date(t0).getUTCDay() + 6) % 7) * 864e5 - offset * 7 * 864e5;
  const cur = weekSum(h, u, monday, today), prev = weekSum(h, u, monday - 7 * 864e5, today);
  const elapsed = cur.days.filter((d) => !d.future).length || 1;
  const top = Object.entries(cur.games).sort((a, b) => b[1] - a[1]).map(([g, s]) => ({ g: lib()[String(g).replace(/^g/, '')], min: Math.round(s / 60) }))
    .filter((x) => x.g && x.min > 0).slice(0, 3).map((x) => ({ id: 'g' + x.g.id, gid: x.g.id, title: x.g.title, min: x.min, cover: x.g.cover ? '/api/library/' + x.g.id + '/cover?' + (x.g.cover.thumb ? 's=t&' : '') + 'v=' + x.g.cover.v : null }));
  const oldest = dayKey(new Date(t0 - HISTORY_DAYS * 864e5));
  return {
    from: cur.days[0].day, to: cur.days[6].day, offset, days: cur.days, totalMin: cur.total, avgMin: Math.round(cur.total / elapsed),
    playedDays: cur.played, overDays: cur.over, extendedDays: cur.ext, bonusMin: cur.bonus, top,
    prevTotalMin: prev.days[0].day > oldest ? prev.total : null, hasOlder: offset < 7 && dayKey(new Date(monday - 7 * 864e5)) > oldest
  };
}
const weekOffset = (url) => { const n = Number(url.searchParams.get('offset') || 0); return Number.isInteger(n) && n >= 0 && n <= 7 ? n : fail(400, 'Woche ungültig (0 bis 7)'); };
function addBonus(uid, m) { ptRec(uid).bonus += m; histDay(uid).bonus += m; }
function ptRec(uid) { const t = localNow(); const all = D().playtime || (D().playtime = {}); if (!all[uid] || all[uid].day !== t.day) all[uid] = { day: t.day, sec: 0, bonus: 0, lastTick: 0 }; return all[uid]; }
function playStatus(u) {
  const r = ptRec(u.id), t = localNow(), used = Math.floor(r.sec / 60), child = u.role === 'child';
  const limit = child && u.limitMin ? u.limitMin + (t.weekend ? (u.weekendBonus || 0) : 0) + (r.bonus || 0) : null;
  const from = child ? hm(u.windowFrom) : null, to = child ? hm(u.windowTo) : null;
  let allowed = true, reason = null;
  if (from !== null && to !== null && (t.min < from || t.min >= to)) { allowed = false; reason = 'window'; }
  if (limit !== null && used >= limit) { allowed = false; reason = reason || 'limit'; }
  let remaining = limit === null ? null : Math.max(0, limit - used);
  if (to !== null && allowed) remaining = remaining === null ? to - t.min : Math.min(remaining, to - t.min);
  return { usedMin: used, limitMin: limit, remainingMin: remaining, windowFrom: child ? u.windowFrom || null : null, windowTo: child ? u.windowTo || null : null, bonusMin: r.bonus || 0, allowed, reason };
}
function playBlockedText(st) { return st.reason === 'window' ? 'Spielen ist nur von ' + st.windowFrom + ' bis ' + st.windowTo + ' Uhr erlaubt' : 'Für heute ist die Spielzeit vorbei'; }
route('GET', '/api/me/playtime', {}, (req, u) => ({ playtime: playStatus(u) }));
route('POST', '/api/me/playtime/tick', {}, (req, u, b) => {
  const r = ptRec(u.id), game = clean(b.game, 40);
  if (now() - (r.lastTick || 0) >= 50000) { // höchstens ein Takt je Minute zählt
    r.sec += 60; r.lastTick = now();
    const hd = histDay(u.id); hd.sec += 60; hd.lim = baseLimit(u, localNow().weekend);
    if (/^g\d{1,9}$/.test(game)) hd.games[game] = (hd.games[game] || 0) + 60;
    store.save();
  }
  if (/^[a-z0-9-]+$/.test(game)) {
    playing.set(u.id, { game, at: now() });
    // „Zuletzt gespielt“ auch dann, wenn der Browser ohne Schließen des Spiels beendet wird
    const pr = D().progress[u.id] || (D().progress[u.id] = { best: {}, time: {}, plays: {}, last: null });
    (pr.at || (pr.at = {}))[game] = now(); pr.last = { id: game, at: now() }; store.save();
  }
  return { playtime: playStatus(u) };
});
route('GET', '/api/me/playtime/history', {}, (req, u, b, res, p, url) => ({ history: history(u, url.searchParams.get('days') === '30' ? 30 : 7) }));
route('GET', '/api/me/playtime/week', {}, (req, u, b, res, p, url) => ({ week: week(u, weekOffset(url)) }));
route('POST', '/api/me/playtime/stop', {}, (req, u) => { playing.delete(u.id); return { ok: true }; });
// … oder am Gerät des Kindes mit dem Passwort eines Elternteils bzw. Admins
route('POST', '/api/me/playtime/extend', {}, async (req, u, b) => {
  if (u.role !== 'child') fail(400, 'Nur für Kinderprofile');
  if (limited('pt-ext:' + u.id, 5, 10 * 60000)) fail(429, 'Zu viele Versuche – bitte später erneut');
  const pw = String(b.password || ''); const parents = Object.values(D().users).filter((x) => !x.disabled && x.pwHash && (x.id === u.parentId || x.role === 'admin'));
  let ok = null; for (const x of parents) if (await verifyPw(pw, x.pwHash)) { ok = x; break; }
  if (!ok) fail(403, parents.length ? 'Passwort stimmt nicht' : 'Kein Eltern-Passwort hinterlegt – bitte im Eltern-Konto verlängern');
  addBonus(u.id, 15); store.save(); audit(ok, 'spielzeit-verlängert', u.name + ' +15 Min. (am Gerät)'); return { playtime: playStatus(u) };
});

/* Übersicht für eine Kachel im Heimnetz-Portal (9.5): nur angemeldet, keine Spieldateien, keine fremden Kontodaten */
route('GET', '/api/portal/summary', {}, (req, u) => {
  const at = (D().progress[u.id] || {}).at || {};
  const lastPlayed = Object.entries(at).sort((a, b) => b[1] - a[1]).map(([k, t]) => ({ g: lib()[String(k).replace(/^g/, '')], t }))
    .filter((x) => x.g && canSee(u, x.g)).slice(0, 3)
    .map((x) => ({ id: x.g.id, title: x.g.title, system: (SYS[x.g.system] || {}).name || x.g.system, at: new Date(x.t).toISOString(), cover: x.g.cover ? '/api/library/' + x.g.id + '/cover?v=' + x.g.cover.v : null, play: '/#play/' + x.g.id }));
  const recent = now() - 120000;
  return { version: VERSION, status: 'ok', games: Object.values(lib()).filter((g) => canSee(u, g)).length, lastPlayed,
    playingNow: [...playing.values()].filter((x) => x.at >= recent).length, netplayRooms: netRooms.size, couchSessions: couches.size,
    playtimeToday: u.role === 'child' ? playStatus(u) : null,
    // 9.7: häufig gespielte Spiele dieser Woche (für die Portal-Kachel); nur Spiele, die die Person sehen darf
    week: (() => { const w = week(u, 0); return { from: w.from, to: w.to, totalMin: w.totalMin, top: w.top.filter((x) => canSee(u, lib()[String(x.gid)])).map((x) => ({ id: x.gid, title: x.title, min: x.min, cover: x.cover, play: '/#play/' + x.gid })) }; })() };
});

module.exports = { LIMITS, hm, ptRec, playStatus, playBlockedText, history, week, weekOffset, addBonus };
