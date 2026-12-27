'use strict';
// Spielzeit-Grenze für Kinderprofile (9.5) und Übersicht für eine Portal-Kachel
const { VERSION, PORTAL_NAME } = require('./config');
const { store, D, now, newId, clean, limited, audit, pub, displayOf } = require('./core');
const { fail, route } = require('./http');
const { verifyPw } = require('./auth');
const { couches, netRooms, sendTo, notify } = require('./realtime');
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
/* Familiensperre (10.4): das Portal sperrt alle Kinderkonten bis zu einer Uhrzeit (höchstens 16 h). D().familyLock = { until, by, at } */
const LOCK_MAX_MIN = 16 * 60;
function hmOf(ts) { const o = {}; new Intl.DateTimeFormat('en-CA', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ts)).forEach((x) => { o[x.type] = x.value; }); return o.hour + ':' + o.minute; }
function familyLock() { const l = D().familyLock; if (!l) return null; if (!(l.until > now())) { delete D().familyLock; store.save(); return null; } return l; }
function lockView() { const l = familyLock(); return l ? { until: hmOf(l.until), untilAt: l.until, by: l.by || null, at: l.at } : null; }
function kidsOf(u) { return Object.values(D().users).filter((c) => c.role === 'child' && !c.disabled && (!u || c.parentId === u.id || u.role === 'admin')); }
function setLock(untilHm, by, actor) {
  const t = hm(untilHm); if (t === null) fail(400, 'Uhrzeit als HH:MM angeben');
  let d = (t - localNow().min + 1440) % 1440; if (d === 0) d = 1440;
  if (d > LOCK_MAX_MIN) fail(400, 'Die Sperre darf höchstens 16 Stunden dauern');
  const until = Math.floor(now() / 60000) * 60000 + d * 60000;
  D().familyLock = { until, by: clean(by, 40) || PORTAL_NAME, at: now() };
  // Offene Anfragen haben sich damit erledigt
  for (const r of Object.values(timeReqs())) if (r.status === 'open') { r.status = 'expired'; r.decidedAt = now(); pushReq(r); }
  store.save(); audit(actor, 'familiensperre', 'bis ' + hmOf(until) + ' (' + D().familyLock.by + ')');
  for (const c of kidsOf(null)) sendTo(c.id, { t: 'playtime' });
  return lockView();
}
function clearLock(by, actor) {
  const had = !!familyLock(); delete D().familyLock; store.save();
  if (had) { audit(actor, 'familiensperre-aufgehoben', clean(by, 40) || PORTAL_NAME); for (const c of kidsOf(null)) sendTo(c.id, { t: 'playtime' }); }
  return { lock: null, removed: had };
}
function addBonus(uid, m) { ptRec(uid).bonus += m; histDay(uid).bonus += m; }
function ptRec(uid) { const t = localNow(); const all = D().playtime || (D().playtime = {}); if (!all[uid] || all[uid].day !== t.day) all[uid] = { day: t.day, sec: 0, bonus: 0, lastTick: 0 }; return all[uid]; }
function playStatus(u) {
  const r = ptRec(u.id), t = localNow(), used = Math.floor(r.sec / 60), child = u.role === 'child';
  const limit = child && u.limitMin ? u.limitMin + (t.weekend ? (u.weekendBonus || 0) : 0) + (r.bonus || 0) : null;
  const from = child ? hm(u.windowFrom) : null, to = child ? hm(u.windowTo) : null;
  const outside = from !== null && to !== null && (t.min < from || t.min >= to), exc = outside && r.windowUntil > t.min; // erlaubte Ausnahme (10.3)
  let allowed = true, reason = null;
  if (outside && !exc) { allowed = false; reason = 'window'; }
  if (limit !== null && used >= limit) { allowed = false; reason = reason || 'limit'; }
  const lk = child ? familyLock() : null;
  if (lk) { allowed = false; reason = 'lock'; }
  let remaining = limit === null ? null : Math.max(0, limit - used);
  if (to !== null && allowed) { const end = exc ? r.windowUntil : to; remaining = remaining === null ? end - t.min : Math.min(remaining, end - t.min); }
  const st = { usedMin: used, limitMin: limit, remainingMin: remaining, windowFrom: child ? u.windowFrom || null : null, windowTo: child ? u.windowTo || null : null, bonusMin: r.bonus || 0, allowed, reason, lockUntil: lk ? hmOf(lk.until) : null };
  if (child) Object.assign(st, requestState(u, st, t));
  return st;
}

/* ---------- Zeit-Anfragen (10.3): Das Kind bittet um 15 oder 30 Minuten, ein Elternteil oder Admin entscheidet ----------
   D().timeRequests[id] = { id, child, day, minutes, reason: limit|window, game, at, status: open|approved|denied|expired|withdrawn, by, grantedMin, decidedAt }.
   Pro Kind höchstens eine offene Anfrage; sie verfällt nach 30 Minuten oder am Tagesende. Einträge bleiben 7 Tage (Liste „Anfragen“). */
const REQ_ASK = [15, 30], REQ_GRANT = [15, 30, 60], REQ_TTL = 30 * 60000, REQ_KEEP = 7 * 864e5;
const REQ_PER_DAY = [0, 1, 2, 3, 5], EXC_UNTIL = ['20:00', '21:00', '22:00'];
function timeReqs() { return D().timeRequests || (D().timeRequests = {}); }
function deciders(c) { return Object.values(D().users).filter((x) => !x.disabled && (x.id === c.parentId || x.role === 'admin')); }
function mayDecide(u, c) { return !!c && c.role === 'child' && u.role !== 'child' && (c.parentId === u.id || u.role === 'admin'); }
function reqView(r) {
  const c = D().users[r.child] || {}, by = r.by ? D().users[r.by] : null;
  return { id: r.id, child: r.child, childDisplay: c.display || 'Gelöschtes Konto', childName: c.name || '', parentName: (D().users[c.parentId] || {}).name || null, color: c.color || null,
    minutes: r.minutes, reason: r.reason, game: r.game || null, at: r.at, status: r.status, by: by ? by.display : null, grantedMin: r.grantedMin || null, decidedAt: r.decidedAt || null };
}
function todaysReqs(uid) { const day = localNow().day; return Object.values(timeReqs()).filter((r) => r.child === uid && r.day === day).sort((a, b) => b.at - a.at); }
function requestState(u, st, t) {
  const list = todaysReqs(u.id), perDay = pub(u).requestsPerDay, excU = pub(u).exceptionUntil, last = list[0] || null;
  const left = Math.max(0, perDay - list.filter((r) => r.status !== 'withdrawn').length), open = list.some((r) => r.status === 'open');
  const can = !st.allowed && left > 0 && !open && (st.reason === 'limit' || (st.reason === 'window' && excU !== null && hm(excU) !== null && t.min < hm(excU)));
  return { requestsLeft: left, canRequest: can, request: last ? reqView(last) : null };
}
function pushReq(r) {
  const c = D().users[r.child]; const msg = { t: 'timereq', request: reqView(r) };
  if (c) { sendTo(c.id, msg); sendTo(c.id, { t: 'playtime' }); for (const d of deciders(c)) sendTo(d.id, msg); }
}
function sweepReqs() {
  const t = now(), day = localNow().day; let changed = false;
  for (const [id, r] of Object.entries(timeReqs())) {
    if (!D().users[r.child] || t - r.at > REQ_KEEP) { delete timeReqs()[id]; changed = true; continue; }
    if (r.status === 'open' && (t - r.at > REQ_TTL || r.day !== day)) { r.status = 'expired'; r.decidedAt = t; changed = true; pushReq(r); }
  }
  if (changed) store.save();
}
setInterval(sweepReqs, 60000).unref();
// Gewährte Minuten: ab jetzt genau so viele Minuten mehr; außerhalb des Zeitfensters zusätzlich eine Ausnahme bis höchstens exceptionUntil
function grant(c, m) {
  const st = playStatus(c), t = localNow(), r = ptRec(c.id);
  if (st.limitMin !== null) { const need = Math.max(0, st.usedMin + m - st.limitMin); if (need) addBonus(c.id, need); }
  const from = hm(c.windowFrom), to = hm(c.windowTo);
  if (from !== null && to !== null && (t.min < from || t.min >= to)) {
    const cap = hm(pub(c).exceptionUntil); let until = t.min + m; if (cap !== null && t.min >= to) until = Math.min(until, cap);
    r.windowUntil = Math.max(r.windowUntil || 0, until);
  }
}
function playBlockedText(st) { return st.reason === 'lock' ? 'Schlafenszeit – RetroHub ist bis ' + st.lockUntil + ' Uhr gesperrt' : st.reason === 'window' ? 'Spielen ist nur von ' + st.windowFrom + ' bis ' + st.windowTo + ' Uhr erlaubt' : 'Für heute ist die Spielzeit vorbei'; }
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

route('POST', '/api/me/playtime/request', {}, (req, u, b) => {
  if (u.role !== 'child') fail(400, 'Nur für Kinderprofile');
  sweepReqs(); const m = Number(b.minutes); if (!REQ_ASK.includes(m)) fail(400, 'Bitte 15 oder 30 Minuten wählen');
  if (limited('treq:' + u.id, 10, 3600e3)) fail(429, 'Zu viele Anfragen – bitte später erneut');
  const st = playStatus(u);
  if (st.allowed) fail(409, 'Du darfst gerade spielen');
  if (st.request && st.request.status === 'open') fail(409, 'Es gibt schon eine offene Anfrage');
  if (!st.canRequest) fail(409, st.requestsLeft ? 'Heute ist keine Ausnahme mehr möglich' : 'Heute keine Anfragen mehr möglich');
  const pl = playing.get(u.id), g = pl && /^g(\d+)/.exec(pl.game), game = g && lib()[g[1]] ? lib()[g[1]].title : null;
  const r = { id: newId('r'), child: u.id, day: localNow().day, minutes: m, reason: st.reason, game, at: now(), status: 'open', by: null };
  timeReqs()[r.id] = r; store.save();
  const text = st.reason === 'window' ? u.display + ' bittet um eine Ausnahme: ' + m + ' Minuten spielen' : u.display + ' möchte ' + m + ' Minuten länger spielen';
  for (const d of deciders(u)) notify(d.id, 'timereq', text, { id: r.id, child: u.id });
  audit(u, 'spielzeit-anfrage', m + ' Min. (' + (st.reason === 'window' ? 'Ausnahme' : 'Grenze') + ')'); pushReq(r);
  return { request: reqView(r), playtime: playStatus(u) };
});
route('DELETE', '/api/me/playtime/request', {}, (req, u) => {
  const r = todaysReqs(u.id).find((x) => x.status === 'open'); if (!r) fail(404, 'Keine offene Anfrage');
  r.status = 'withdrawn'; r.decidedAt = now(); store.save(); pushReq(r); return { playtime: playStatus(u) };
});
// Eltern und Admins: offene und die Anfragen der letzten 7 Tage
route('GET', '/api/time-requests', { role: 'adult' }, (req, u) => {
  sweepReqs();
  const list = Object.values(timeReqs()).filter((r) => mayDecide(u, D().users[r.child])).sort((a, b) => (a.status === 'open') === (b.status === 'open') ? b.at - a.at : a.status === 'open' ? -1 : 1);
  return { requests: list.slice(0, 100).map(reqView) };
});
route('POST', '/api/time-requests/:id', { role: 'adult' }, (req, u, b, res, p) => decide(u, p.id, b, ''));
// Portal mit Steuer-Schlüssel (10.4): im Namen des Portal-Benutzers, gleiche Prüfung wie in der Oberfläche
route('POST', '/api/portal/time-requests/:id', {}, (req, u, b, res, p) => {
  if (!req.portalCtrl) fail(403, 'Dafür ist der Steuer-Schlüssel nötig');
  return decide(u, p.id, b, ' (über ' + PORTAL_NAME + ')');
});
function decide(u, id, b, via) {
  sweepReqs(); const r = timeReqs()[id], c = r && D().users[r.child];
  if (!r || !mayDecide(u, c)) fail(404, 'Anfrage nicht gefunden');
  if (r.status !== 'open') fail(409, r.status === 'expired' ? 'Die Anfrage ist abgelaufen' : r.status === 'withdrawn' ? 'Die Anfrage wurde zurückgezogen' : 'Schon erledigt von ' + displayOf(r.by));
  if (b.decision === 'approve') {
    const m = Number(b.minutes); if (!REQ_GRANT.includes(m)) fail(400, 'Bitte 15, 30 oder 60 Minuten wählen');
    grant(c, m); Object.assign(r, { status: 'approved', by: u.id, grantedMin: m, decidedAt: now() });
    notify(c.id, 'timereq-answer', u.display + ' hat ja gesagt: ' + m + ' Minuten mehr'); audit(u, 'spielzeit-anfrage-erlaubt', c.name + ' +' + m + ' Min.' + via);
  } else if (b.decision === 'deny') {
    Object.assign(r, { status: 'denied', by: u.id, decidedAt: now() });
    notify(c.id, 'timereq-answer', u.display + ' hat nein gesagt'); audit(u, 'spielzeit-anfrage-abgelehnt', c.name + via);
  } else fail(400, 'Entscheidung fehlt (approve oder deny)');
  store.save(); pushReq(r); return { request: reqView(r), playtime: playStatus(c) };
}
// Familiensperre: Portal (Steuer-Schlüssel) setzt/hebt auf, Eltern und Admins heben in der Oberfläche auf
route('PUT', '/api/portal/lock', { auth: false }, (req, u, b) => { if (!req.portalCtrl) fail(403, 'Dafür ist der Steuer-Schlüssel nötig'); return { lock: setLock(b.until, b.by, null) }; });
route('DELETE', '/api/portal/lock', { auth: false }, (req, u, b) => { if (!req.portalCtrl) fail(403, 'Dafür ist der Steuer-Schlüssel nötig'); return clearLock(b.by, null); });
route('GET', '/api/family-lock', { role: 'adult' }, () => ({ lock: lockView() }));
route('DELETE', '/api/family-lock', { role: 'adult' }, (req, u) => clearLock(u.display, u));
/* Kinder eines Erwachsenen für die Portal-Kachel (10.4): heute, gerade gespielt (nur sichtbare Spiele), diese Woche */
function childView(viewer, c) {
  const st = playStatus(c), pl = playing.get(c.id), recent = pl && pl.at >= now() - 120000;
  const gm = recent && /^g(\d+)/.exec(pl.game), g = gm && lib()[gm[1]];
  const w = week(c, 0), top = w.top.find((x) => canSee(viewer, lib()[String(x.gid)]));
  const reqs = Object.values(timeReqs()).filter((r) => r.child === c.id && r.day >= w.from && r.status !== 'withdrawn');
  return { id: c.id, display: c.display, color: c.color || null, usedMin: st.usedMin, limitMin: st.limitMin, remainingMin: st.remainingMin,
    allowed: st.allowed, reason: st.reason, windowFrom: st.windowFrom, windowTo: st.windowTo, lockUntil: st.lockUntil,
    playing: recent ? { title: g && canSee(viewer, g) ? g.title : null } : null,
    week: { totalMin: w.totalMin, topTitle: top ? top.title : null, asked: reqs.length, approved: reqs.filter((r) => r.status === 'approved').length } };
}
function kidsState() { return kidsOf(null).map((c) => { const st = playStatus(c), pl = playing.get(c.id); return { name: c.name, display: c.display, playing: !!(pl && pl.at >= now() - 120000), allowed: st.allowed, reason: st.reason }; }); }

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
    children: u.role === 'child' ? null : kidsOf(u).map((c) => childView(u, c)), lock: lockView(),
    // 9.7: häufig gespielte Spiele dieser Woche (für die Portal-Kachel); nur Spiele, die die Person sehen darf
    week: (() => { const w = week(u, 0); return { from: w.from, to: w.to, totalMin: w.totalMin, top: w.top.filter((x) => canSee(u, lib()[String(x.gid)])).map((x) => ({ id: x.gid, title: x.title, min: x.min, cover: x.cover, play: '/#play/' + x.gid })) }; })() };
});

module.exports = { lockView, kidsState, LIMITS, REQ_PER_DAY, EXC_UNTIL, hm, ptRec, playStatus, playBlockedText, history, week, weekOffset, addBonus, timeReqs, reqView, sweepReqs };
