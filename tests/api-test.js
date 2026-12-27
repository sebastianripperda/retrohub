'use strict';
/* Integrationstest für den RetroHub-Server: startet eine eigene Instanz mit leerem Datenverzeichnis.
   Aufruf: node tests/api-test.js   (Exitcode 0 = alles bestanden) */
const http = require('http'); const net = require('net'); const crypto = require('crypto'); const fs = require('fs'); const os = require('os'); const path = require('path'); const { spawn } = require('child_process');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-test-')); const PORT = 33000 + Math.floor(Math.random() * 2000);
const results = []; let failed = 0;
const check = (name, cond, info) => { results.push([cond ? 'PASS' : 'FAIL', name, info || '']); if (!cond) failed++; console.log((cond ? 'PASS ' : 'FAIL ') + name + (info ? ' — ' + info : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/* Prüfungen, die tar und Unix-Dateirechte brauchen: unter Windows übersprungen (Entwicklung), im CI/Container geprüft */
const WIN = process.platform === 'win32'; let skipped = 0;
const unixCheck = (name, cond, info) => { if (!WIN) return check(name, cond, info); skipped++; results.push(['SKIP', name, 'nur unter Linux']); console.log('SKIP ' + name + ' — nur unter Linux'); };

function req(method, p, body, cookie, extra) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const h = Object.assign({ Host: 'retrohub.test', 'Content-Type': 'application/json' }, method !== 'GET' ? { 'X-RetroHub': '1' } : {}, cookie ? { Cookie: cookie } : {}, extra || {});
    if (data) h['Content-Length'] = Buffer.byteLength(data);
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path: p, headers: h }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (e) { /* kein JSON */ } const sc = res.headers['set-cookie']; resolve({ status: res.statusCode, body: j, cookie: sc ? sc[0].split(';')[0] : null, headers: res.headers }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
function raw(method, p2, buf, cookie, headers) {
  return new Promise((resolve, reject) => {
    const h = Object.assign({ Host: 'retrohub.test', 'X-RetroHub': '1', 'Content-Type': 'application/octet-stream', 'Content-Length': buf ? buf.length : 0 }, cookie ? { Cookie: cookie } : {}, headers || {});
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path: p2, headers: h }, (res) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => { const b = Buffer.concat(c); let j = null; try { j = JSON.parse(b.toString()); } catch (e) { /* binär */ } resolve({ status: res.statusCode, body: j, buf: b, headers: res.headers }); }); });
    r.on('error', reject); if (buf) r.write(buf); r.end();
  });
}
function wsConnect(cookie, origin) {
  return new Promise((resolve, reject) => {
    const s = net.connect(PORT, '127.0.0.1'); const key = crypto.randomBytes(16).toString('base64');
    s.write('GET /ws HTTP/1.1\r\nHost: retrohub.test\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ' + key + '\r\n' + (origin ? 'Origin: ' + origin + '\r\n' : '') + (cookie ? 'Cookie: ' + cookie + '\r\n' : '') + '\r\n');
    let buf = Buffer.alloc(0), upgraded = false; const msgs = []; const waiters = [];
    const api = {
      msgs, status: null,
      send(o) { const p = Buffer.from(JSON.stringify(o)); const m = crypto.randomBytes(4); const head = p.length < 126 ? Buffer.from([0x81, 0x80 | p.length]) : Buffer.from([0x81, 0x80 | 126, p.length >> 8, p.length & 255]); const x = Buffer.from(p); for (let i = 0; i < x.length; i++) x[i] ^= m[i & 3]; s.write(Buffer.concat([head, m, x])); },
      wait(pred, ms = 4000) { return new Promise((res, rej) => { const f = msgs.find(pred); if (f) return res(f); const w = { pred, res }; waiters.push(w); setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) { waiters.splice(i, 1); rej(new Error('Zeitüberschreitung')); } }, ms); }); },
      clear() { msgs.length = 0; }, close() { s.destroy(); }
    };
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (!upgraded) { const i = buf.indexOf('\r\n\r\n'); if (i < 0) return; const head = buf.slice(0, i).toString(); api.status = +head.split(' ')[1]; buf = buf.slice(i + 4); if (api.status !== 101) { s.destroy(); return resolve(api); } upgraded = true; resolve(api); }
      while (buf.length >= 2) {
        let len = buf[1] & 127, off = 2; if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        if (buf.length < off + len) return;
        const op = buf[0] & 15, payload = buf.slice(off, off + len); buf = buf.slice(off + len);
        if (op === 1) { const m = JSON.parse(payload.toString()); msgs.push(m); for (const w of waiters.slice()) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.res(m); } }
      }
    });
    s.on('error', reject);
  });
}

/* Anmeldung über einen Anmelde-Proxy (Remote-User), eigene Server-Instanz mit RETROHUB_REMOTE_USER=1 */
async function portalTests() {
  const DATA2 = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-test-portal-')); const PORT2 = PORT + 1;
  const call = (method, p, body, cookies, extra) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const h = Object.assign({ Host: 'retrohub.test', 'Content-Type': 'application/json' }, method !== 'GET' ? { 'X-RetroHub': '1' } : {}, cookies && cookies.length ? { Cookie: cookies.join('; ') } : {}, extra || {});
    if (data) h['Content-Length'] = Buffer.byteLength(data);
    const r = http.request({ host: '127.0.0.1', port: PORT2, method, path: p, headers: h }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (e) { /* kein JSON */ } resolve({ status: res.statusCode, body: j, setCookies: res.headers['set-cookie'] || [] }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  const cookieOf = (r, name) => { const c = r.setCookies.find((x) => x.startsWith(name + '=')); return c ? c.split(';')[0] : null; };
  const RU = (n, more) => Object.assign({ 'Remote-User': n }, more || {});
  const PKEY = crypto.randomBytes(32).toString('base64url'); fs.writeFileSync(path.join(DATA2, 'portal-api.key'), PKEY + '\n');
  const CKEY = crypto.randomBytes(32).toString('base64url'); fs.writeFileSync(path.join(DATA2, 'portal-control.key'), CKEY + '\n');
  const srv2 = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'server.js')], { env: Object.assign({}, process.env, { RETROHUB_DATA: DATA2, RETROHUB_PORT: String(PORT2), RETROHUB_REMOTE_USER: '1', RETROHUB_PORTAL_API_KEYFILE: path.join(DATA2, 'portal-api.key'), RETROHUB_PORTAL_CONTROL_KEYFILE: path.join(DATA2, 'portal-control.key'), RETROHUB_PORTAL_URL: 'https://portal.example.test', RETROHUB_PORTAL_NAME: 'Testportal', RETROHUB_REMOTE_SKIP: 'dienst, backup' }), stdio: ['ignore', 'pipe', 'pipe'] });
  let log2 = ''; srv2.stdout.on('data', (d) => { log2 += d; }); srv2.stderr.on('data', (d) => { log2 += d; });
  try {
    for (let i = 0; i < 50; i++) { try { if ((await call('GET', '/api/health')).status === 200) break; } catch (e) { /* noch nicht da */ } await sleep(100); }
    let r = await call('GET', '/api/session', null, null, RU('anna'));
    check('Portal: vor der Ersteinrichtung wird kein Konto angelegt', r.body.user === null && r.body.setupRequired === true && !cookieOf(r, 'rh_session'));
    const code = fs.readFileSync(path.join(DATA2, 'data', 'setup-code'), 'utf8').trim();
    r = await call('POST', '/api/register', { name: 'admin', password: 'sehrgeheim1', setupCode: code });
    const adminPw = cookieOf(r, 'rh_session'); check('Portal: Admin per Einrichtungscode angelegt', r.status === 200 && !!adminPw);

    r = await call('GET', '/api/session', null, null, RU('admin'));
    const adminPortal = cookieOf(r, 'rh_session');
    check('Portal: bekannter Name wird angemeldet', r.body.user && r.body.user.name === 'admin' && !!adminPortal && r.body.portal.active === true && r.body.portal.url === 'https://portal.example.test' && r.body.portal.label === 'Testportal');
    r = await call('GET', '/api/session', null, null, RU('dienst'));
    check('Portal: Namen aus RETROHUB_REMOTE_SKIP werden nicht angemeldet', r.body.user === null && r.body.portal === null && !cookieOf(r, 'rh_session'));
    r = await call('POST', '/api/login/portal', {}, null, RU('backup'));
    check('Portal: … auch nicht über /api/login/portal', r.status === 400);
    r = await call('GET', '/api/me/data', null, [adminPortal]); check('Portal: Sitzung gilt danach per Cookie (ohne Header)', r.status === 200);

    r = await call('GET', '/api/session', null, null, RU('ben'));
    const ben = cookieOf(r, 'rh_session');
    check('Portal: unbekannter Name wird als Benutzer angelegt', r.body.user && r.body.user.name === 'ben' && r.body.user.role === 'user' && r.body.hasPassword === false && !!ben);
    r = await call('GET', '/api/session', null, null, RU('Ben'));
    check('Portal: Groß-/Kleinschreibung legt kein zweites Konto an', r.body.user && r.body.user.name === 'ben');
    r = await call('GET', '/api/admin/users', null, [adminPortal]);
    check('Portal: Konto erscheint in der Benutzerverwaltung', r.status === 200 && (r.body.users || []).filter((x) => x.name === 'ben').length === 1);

    let badHits = 0;
    for (const bad of ['a', 'Bad Name', 'x'.repeat(30), '../admin', 'admin;x']) { r = await call('GET', '/api/session', null, null, { 'Remote-User': bad }); if (r.body.user || r.body.portal) badHits++; }
    r = { body: { user: badHits ? {} : null, portal: null } };
    check('Portal: ungültige Namen werden ignoriert', r.body.user === null && r.body.portal === null);

    r = await call('GET', '/api/session', null, [ben], RU('anna'));
    check('Portal: Portal-Sitzung wechselt bei anderem Portal-Benutzer', r.body.user && r.body.user.name === 'anna');
    r = await call('GET', '/api/session', null, [adminPw], RU('anna'));
    check('Portal: Passwort-Sitzung bleibt trotz anderem Portal-Benutzer', r.body.user && r.body.user.name === 'admin' && !cookieOf(r, 'rh_session'));

    const users = (await call('GET', '/api/admin/users', null, [adminPw])).body.users;
    const benId = users.find((x) => x.name === 'ben').id;
    await call('PATCH', '/api/admin/users/' + benId, { disabled: true }, [adminPw]);
    r = await call('GET', '/api/session', null, null, RU('ben'));
    check('Portal: gesperrtes Konto wird nicht angemeldet', r.body.user === null && !cookieOf(r, 'rh_session'));
    r = await call('POST', '/api/login/portal', {}, null, RU('ben'));
    check('Portal: gesperrtes Konto auch nicht über /api/login/portal', r.status === 403);

    r = await call('GET', '/api/session', null, null, RU('anna'));
    const anna = cookieOf(r, 'rh_session');
    r = await call('POST', '/api/logout', {}, [anna], RU('anna'));
    const noauto = cookieOf(r, 'rh_noauto'); check('Portal: Abmelden setzt rh_noauto', noauto === 'rh_noauto=1');
    r = await call('GET', '/api/session', null, [noauto], RU('anna'));
    check('Portal: nach Abmelden keine automatische Anmeldung', r.body.user === null && r.body.portal && r.body.portal.name === 'anna' && !cookieOf(r, 'rh_session'));
    r = await call('POST', '/api/login/portal', {}, [noauto], RU('anna'));
    check('Portal: Knopf „über das Portal anmelden“ meldet wieder an', r.status === 200 && r.body.user.name === 'anna' && !!cookieOf(r, 'rh_session') && r.setCookies.some((c) => /^rh_noauto=;.*Max-Age=0/.test(c)));
    const anna2 = cookieOf(r, 'rh_session');
    r = await call('POST', '/api/login/portal', {}, null, null);
    check('Portal: /api/login/portal ohne Header abgelehnt', r.status === 400);

    r = await call('PATCH', '/api/me', { newPassword: 'neuesgeheim1' }, [anna2]);
    check('Portal: Konto ohne Passwort kann eins festlegen', r.status === 200);
    r = await call('POST', '/api/login', { name: 'anna', password: 'neuesgeheim1' });
    check('Portal: danach Anmeldung mit Passwort möglich', r.status === 200);
    r = await call('PATCH', '/api/me', { newPassword: 'nochmalneu1' }, [anna2]);
    check('Portal: zweites Ändern verlangt das aktuelle Passwort', r.status === 403);
    // Sprache der Oberfläche im Konto (10.0)
    r = await call('GET', '/api/session', null, [anna2]); check('Sprache: Standard „auto“', r.body.user && r.body.user.lang === 'auto');
    r = await call('PATCH', '/api/me', { lang: 'en' }, [anna2]); check('Sprache: Englisch wird gespeichert', r.status === 200 && r.body.user.lang === 'en');
    r = await call('PATCH', '/api/me', { lang: 'fr' }, [anna2]); check('Sprache: unbekannte Sprache abgelehnt', r.status === 400);
    r = await call('PATCH', '/api/me', { lang: 'auto' }, [anna2]); check('Sprache: zurück auf „auto“', r.status === 200 && r.body.user.lang === 'auto');

    r = await call('GET', '/api/session', null, null, RU('admin', { 'X-Forwarded-Proto': 'https' }));
    check('Portal: Cookie bei HTTPS mit Secure', r.setCookies.some((c) => c.startsWith('rh_session=') && /; Secure/.test(c)));
    r = await call('GET', '/api/admin/audit', null, [adminPw]); const log = JSON.stringify(r.body);
    check('Portal: Anlage und Anmeldung werden protokolliert', log.includes('angelegt-über-portal') && log.includes('angemeldet-über-portal'));
    // Lese-Schlüssel für Portal-Kacheln (9.5.1)
    const PK = (u, k) => ({ Authorization: 'Bearer ' + (k || PKEY), 'X-Portal-User': u });
    r = await call('GET', '/api/portal/summary', null, null, PK('anna')); check('Portal-Schlüssel: Übersicht für das genannte Konto', r.status === 200 && r.body.status === 'ok' && Array.isArray(r.body.lastPlayed) && !r.setCookies.some((c) => c.startsWith('rh_session=')));
    r = await call('GET', '/api/portal/summary', null, null, PK('anna', 'x'.repeat(43))); check('Portal-Schlüssel: falscher Schlüssel abgelehnt', r.status === 401);
    r = await call('GET', '/api/portal/summary', null, null, PK('niemand')); check('Portal-Schlüssel: unbekannter Name ergibt 404', r.status === 404);
    r = await call('GET', '/api/library', null, null, PK('admin')); check('Portal-Schlüssel gilt nicht für andere Routen', r.status === 403);
    r = await call('GET', '/api/admin/users', null, null, PK('admin')); check('Portal-Schlüssel gibt keine Admin-Rechte', r.status === 403);
    r = await call('GET', '/api/library/1/cover', null, null, PK('anna')); check('Portal-Schlüssel: Cover-Route erreichbar (hier ohne Spiel 404)', r.status === 404);
    // Zustand für das Portal (10.3): nur mit Schlüssel, ohne Benutzernamen, mit offenen Zeit-Anfragen
    { const HK = (k) => ({ Authorization: 'Bearer ' + (k || PKEY) });
      r = await call('GET', '/api/portal/health', null, null, HK()); const keys = (r.body && r.body.checks || []).map((c) => c.key);
      check('Portal-Zustand mit Schlüssel', r.status === 200 && ['ok', 'warn', 'err'].includes(r.body.status) && ['server', 'disk', 'backup', 'emu', 'saves'].every((k) => keys.includes(k)) && Array.isArray(r.body.requests), JSON.stringify(r.body).slice(0, 300));
      r = await call('GET', '/api/portal/health', null, null, HK('z'.repeat(43))); check('Portal-Zustand: falscher Schlüssel abgelehnt', r.status === 401);
      r = await call('GET', '/api/portal/health', null, null, null); check('Portal-Zustand ohne Schlüssel abgelehnt', r.status === 401);
      const nowMin = (() => { const o = {}; new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).forEach((x) => { o[x.type] = x.value; }); return Number(o.hour) * 60 + Number(o.minute); })();
      if (nowMin < 1300) {
        const fmt = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
        r = await call('POST', '/api/children', { name: 'kai', password: '1234', display: 'Kai' }, [adminPw]); const kid = r.body.child;
        await call('PATCH', '/api/children/' + kid.id, { windowFrom: fmt(nowMin + 60), windowTo: fmt(nowMin + 120) }, [adminPw]);
        const kc = cookieOf(await call('POST', '/api/login', { name: 'kai', password: '1234' }), 'rh_session');
        r = await call('POST', '/api/me/playtime/request', { minutes: 30 }, [kc]); check('Portal-Zustand: Kind stellt Anfrage', r.status === 200);
        r = await call('GET', '/api/portal/health', null, null, HK()); const q = (r.body.requests || [])[0];
        check('Portal-Zustand nennt offene Anfrage mit Elternteil', q && q.childDisplay === 'Kai' && q.minutes === 30 && q.parentName && q.play === '/#anfragen', JSON.stringify(q));
      } }
    // Eltern-Funktionen für das Portal (10.4): Kinder in der Übersicht, Steuer-Schlüssel, Familiensperre
    { const CK = (u, k) => Object.assign({ Authorization: 'Bearer ' + (k || CKEY) }, u ? { 'X-Portal-User': u } : {});
      const nowMin = (() => { const o = {}; new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).forEach((x) => { o[x.type] = x.value; }); return Number(o.hour) * 60 + Number(o.minute); })();
      const fmt = (m) => { m = ((m % 1440) + 1440) % 1440; return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };
      const annaS = cookieOf(await call('POST', '/api/login', { name: 'anna', password: 'neuesgeheim1' }), 'rh_session');
      r = await call('POST', '/api/children', { name: 'lena', password: '1234', display: 'Lena' }, [annaS]); const lena = r.body.child;
      await call('PATCH', '/api/children/' + lena.id, { limitMin: 30 }, [annaS]);
      r = await call('GET', '/api/portal/summary', null, null, PK('anna')); const ch = r.body.children || [];
      check('Portal 10.4: Elternteil sieht nur eigene Kinder', r.status === 200 && ch.length === 1 && ch[0].display === 'Lena' && ch[0].usedMin === 0 && ch[0].limitMin === 30 && ch[0].allowed === true && ch[0].playing === null && ch[0].week && ch[0].week.asked === 0, JSON.stringify(ch));
      r = await call('GET', '/api/portal/summary', null, null, PK('admin')); check('Portal 10.4: Admin sieht alle Kinder', (r.body.children || []).some((c) => c.display === 'Lena'));
      r = await call('GET', '/api/portal/summary', null, null, PK('lena')); check('Portal 10.4: Kind bekommt keine Kinderliste', r.status === 200 && r.body.children === null && r.body.lock === null);
      r = await call('GET', '/api/portal/health', null, null, { Authorization: 'Bearer ' + PKEY }); const hk = (r.body.kids || []).find((k) => k.name === 'lena');
      check('Portal 10.4: Zustand nennt Kinder und Sperre', hk && hk.display === 'Lena' && hk.playing === false && hk.allowed === true && r.body.lock === null, JSON.stringify(r.body.kids));
      // Steuer-Schlüssel: nur seine Routen, Lese-Schlüssel darf nicht steuern
      r = await call('GET', '/api/portal/summary', null, null, CK('anna')); check('Steuer-Schlüssel gilt nicht zum Lesen', r.status === 403);
      r = await call('PUT', '/api/portal/lock', { until: fmt(nowMin + 60) }, null, { Authorization: 'Bearer ' + PKEY }); check('Lese-Schlüssel darf nicht sperren', r.status === 403);
      r = await call('PUT', '/api/portal/lock', { until: fmt(nowMin + 60) }, null, CK(null, 'q'.repeat(43))); check('Steuer-Schlüssel: falscher Schlüssel abgelehnt', r.status === 401);
      r = await call('PUT', '/api/portal/lock', { until: fmt(nowMin + 60) }, [annaS]); check('Sperre nicht mit Sitzung setzbar', r.status === 403);
      r = await call('POST', '/api/portal/time-requests/r_x', { decision: 'deny' }, null, CK('carla')); check('Steuer-Schlüssel: unbekannter Name ergibt 404', r.status === 404);
      // Entscheiden über das Portal (braucht eine offene Anfrage: Zeitfenster später heute, Ausnahme bis 22:00)
      if (nowMin < 1300) {
        await call('PATCH', '/api/children/' + lena.id, { windowFrom: fmt(nowMin + 60), windowTo: fmt(nowMin + 120), exceptionUntil: '22:00' }, [annaS]);
        const lc = cookieOf(await call('POST', '/api/login', { name: 'lena', password: '1234' }), 'rh_session');
        r = await call('POST', '/api/me/playtime/request', { minutes: 15 }, [lc]); const rid = r.body.request && r.body.request.id;
        check('Portal 10.4: Kind stellt Anfrage', r.status === 200 && !!rid);
        await call('GET', '/api/session', null, null, RU('carla'));
        r = await call('POST', '/api/portal/time-requests/' + rid, { decision: 'approve', minutes: 15 }, null, Object.assign({ Authorization: 'Bearer ' + PKEY, 'X-Portal-User': 'anna' })); check('Lese-Schlüssel darf nicht entscheiden', r.status === 403);
        r = await call('POST', '/api/portal/time-requests/' + rid, { decision: 'approve', minutes: 15 }, null, CK('carla')); check('Portal: fremdes Elternteil darf nicht entscheiden', r.status === 404);
        r = await call('POST', '/api/portal/time-requests/' + rid, { decision: 'approve', minutes: 15 }, null, CK('anna'));
        check('Portal: Elternteil erlaubt über den Steuer-Schlüssel', r.status === 200 && r.body.request.status === 'approved' && r.body.request.grantedMin === 15 && r.body.playtime.allowed === true, JSON.stringify(r.body));
        r = await call('POST', '/api/portal/time-requests/' + rid, { decision: 'deny' }, null, CK('admin')); check('Portal: zweite Entscheidung ergibt 409', r.status === 409 && /Schon erledigt/.test(r.body.error));
        r = await call('GET', '/api/me/playtime', null, [lc]); check('Portal: Kind darf danach spielen', r.body.playtime.allowed === true);
        r = await call('GET', '/api/portal/summary', null, null, PK('anna')); const w = ((r.body.children || [])[0] || {}).week || {};
        check('Portal 10.4: Woche zählt Anfragen', w.asked === 1 && w.approved === 1, JSON.stringify(w));
        r = await call('GET', '/api/admin/audit', null, [adminPw]); check('Portal: Entscheidung protokolliert „über Testportal“', JSON.stringify(r.body).includes('lena +15 Min. (über Testportal)'));
        // Familiensperre
        r = await call('PUT', '/api/portal/lock', { until: fmt(nowMin + 90), by: 'ben' }, null, CK());
        check('Sperre: Portal setzt Familiensperre', r.status === 200 && r.body.lock && r.body.lock.until === fmt(nowMin + 90) && r.body.lock.by === 'ben', JSON.stringify(r.body));
        r = await call('GET', '/api/me/playtime', null, [lc]); const pt = r.body.playtime;
        check('Sperre: Kind gesperrt mit Uhrzeit', pt.allowed === false && pt.reason === 'lock' && pt.lockUntil === fmt(nowMin + 90) && pt.canRequest === false, JSON.stringify(pt));
        r = await call('POST', '/api/me/playtime/request', { minutes: 15 }, [lc]); check('Sperre: keine Anfrage möglich', r.status === 409);
        r = await call('GET', '/api/me/playtime', null, [annaS]); check('Sperre: Erwachsene spielen weiter', r.body.playtime.allowed === true);
        r = await call('GET', '/api/portal/health', null, null, { Authorization: 'Bearer ' + PKEY });
        check('Sperre: Zustand nennt Sperre und Grund', r.body.lock && r.body.lock.until === fmt(nowMin + 90) && (r.body.kids || []).find((k) => k.name === 'lena').reason === 'lock');
        r = await call('GET', '/api/family-lock', null, [annaS]); check('Sperre: Eltern sehen sie', r.status === 200 && r.body.lock && r.body.lock.by === 'ben');
        r = await call('DELETE', '/api/family-lock', {}, [lc]); check('Sperre: Kind kann nicht aufheben', r.status === 403);
        r = await call('DELETE', '/api/family-lock', {}, [annaS]); check('Sperre: Elternteil hebt auf', r.status === 200 && r.body.removed === true);
        r = await call('GET', '/api/me/playtime', null, [lc]); check('Sperre: danach wieder frei', r.body.playtime.reason !== 'lock' && r.body.playtime.lockUntil === null);
        r = await call('PUT', '/api/portal/lock', { until: fmt(nowMin + 17 * 60) }, null, CK()); check('Sperre: höchstens 16 Stunden', r.status === 400);
        r = await call('PUT', '/api/portal/lock', { until: '25:99' }, null, CK()); check('Sperre: unsinnige Uhrzeit abgelehnt', r.status === 400);
        await call('PUT', '/api/portal/lock', { until: fmt(nowMin + 30) }, null, CK());
        r = await call('DELETE', '/api/portal/lock', { by: 'ben' }, null, CK()); check('Sperre: Portal hebt auf', r.status === 200 && r.body.removed === true);
        r = await call('GET', '/api/admin/audit', null, [adminPw]); const al = JSON.stringify(r.body);
        check('Sperre: Setzen und Aufheben protokolliert', al.includes('familiensperre') && al.includes('familiensperre-aufgehoben'));
      }
      r = await call('GET', '/api/admin/audit', null, [adminPw]); check('Steuer-Schlüssel steht nicht im Protokoll', !JSON.stringify(r.body).includes(CKEY) && !log2.includes(CKEY));
    }
    r = await call('GET', '/api/admin/audit', null, [adminPw]); check('Portal-Schlüssel steht nicht im Protokoll', !JSON.stringify(r.body).includes(PKEY) && !log2.includes(PKEY));
  } catch (e) { check('Portal: unerwarteter Fehler', false, e.stack); console.log(log2.slice(-2000)); }
  finally { try { srv2.kill('SIGTERM'); } catch (e) { /* schon beendet */ } }
}

/* Update-Pakete für Tests (9.8): tar schreiben, signieren */
function tarOf(files) {
  const parts = [];
  for (const [name, data] of files) {
    const b = Buffer.isBuffer(data) ? data : Buffer.from(String(data)); const h = Buffer.alloc(512);
    h.write(name, 0); h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116); h.write(b.length.toString(8).padStart(11, '0') + '\0', 124); h.write('00000000000\0', 136);
    h.write('        ', 148); h.write('0', 156); h.write('ustar\0', 257); h.write('00', 263); let sum = 0; for (const x of h) sum += x; h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    parts.push(h, b, Buffer.alloc((512 - (b.length % 512)) % 512));
  }
  return Buffer.concat(parts.concat([Buffer.alloc(1024)]));
}
const UPKEY = crypto.generateKeyPairSync('ed25519'), OTHERKEY = crypto.generateKeyPairSync('ed25519');
function rhpkg(version, opt) {
  opt = opt || {};
  const payload = require('zlib').gzipSync(tarOf([['VERSION', version + '\n'], ['server/server.js', opt.badJs ? 'const = ;' : "'use strict';\n"], ['lib/setup-in-ct.sh', '#!/bin/bash\n']].concat(opt.evil ? [['../boese.txt', 'x']] : [])));
  const man = Buffer.from(JSON.stringify({ name: 'retrohub', version, created: '2027-01-01T00:00:00Z', requiresInstaller: !!opt.installer, payload: { sha256: crypto.createHash('sha256').update(payload).digest('hex'), size: payload.length }, changes: ['Neu: Test'] }));
  const sig = crypto.sign(null, man, (opt.key || UPKEY).privateKey).toString('base64');
  return tarOf([['manifest.json', man], ['manifest.sig', sig], ['payload.tar.gz', payload]]);
}

(async () => {
  // Schein-GitHub für die Versionsprüfung (der Test fragt nie das Internet an)
  const fakeGh = { status: 200, body: null, hits: 0, ua: '' };
  const gh = http.createServer((q, s) => { fakeGh.hits++; fakeGh.ua = q.headers['user-agent'] || ''; const ok = q.url === '/repos/sebastianripperda/retrohub/releases/latest';
    if (q.url === '/sebastianripperda/retrohub/releases/download/v99.1.0/RetroHub-v99.1.0.rhpkg') { s.writeHead(302, { Location: '/files/paket.rhpkg' }); return s.end(); }
    if (q.url === '/files/paket.rhpkg') { s.writeHead(200, { 'Content-Type': 'application/octet-stream' }); return s.end(rhpkg('99.1.0')); } s.writeHead(ok ? fakeGh.status : 404, { 'Content-Type': 'application/json' }); s.end(JSON.stringify(fakeGh.body || {})); });
  await new Promise((r) => gh.listen(0, '127.0.0.1', r)); gh.unref();
  fs.writeFileSync(path.join(DATA, 'update-pubkey.pem'), UPKEY.publicKey.export({ type: 'spki', format: 'pem' })); fs.mkdirSync(path.join(DATA, 'update-state')); fs.mkdirSync(path.join(DATA, 'updates'));
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'server.js')], { env: Object.assign({}, process.env, { RETROHUB_DATA: DATA, RETROHUB_PORT: String(PORT), RETROHUB_LEAVE_GRACE: '300', RETROHUB_IMPORT: path.join(DATA, 'import'), RETROHUB_UPDATE_API: 'http://127.0.0.1:' + gh.address().port, RETROHUB_UPDATE_DL: 'http://127.0.0.1:' + gh.address().port, RETROHUB_UPDATE_PUBKEY: path.join(DATA, 'update-pubkey.pem'), RETROHUB_UPDATE_STATE: path.join(DATA, 'update-state') }), stdio: ['ignore', 'pipe', 'pipe'] });
  let srvLog = ''; srv.stdout.on('data', (d) => { srvLog += d; }); srv.stderr.on('data', (d) => { srvLog += d; });
  try {
    for (let i = 0; i < 50; i++) { try { if ((await req('GET', '/api/health')).status === 200) break; } catch (e) { /* noch nicht da */ } await sleep(100); }
    const code = fs.readFileSync(path.join(DATA, 'data', 'setup-code'), 'utf8').trim();
    check('Einrichtungscode beim ersten Start erzeugt', /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(code), code.replace(/./g, '•'));
    let r = await req('GET', '/api/session'); check('Session meldet Ersteinrichtung', r.body.setupRequired === true && r.body.user === null);
    r = await req('POST', '/api/register', { name: 'admin', password: 'sehrgeheim1', setupCode: 'XXXX-XXXX' }); check('Erstregistrierung ohne gültigen Code abgelehnt', r.status === 403, r.body.error);
    r = await req('POST', '/api/register', { name: 'admin', password: 'sehrgeheim1', display: 'Alex', setupCode: code }); const A = r.cookie;
    check('Erstes Konto wird Admin, Sitzungscookie HttpOnly', r.status === 200 && r.body.user.role === 'admin' && /HttpOnly/.test(r.headers['set-cookie'][0]), r.headers['set-cookie'][0].split(';').slice(1).join(';'));
    check('Einrichtungscode nach Nutzung gelöscht', !fs.existsSync(path.join(DATA, 'data', 'setup-code')));
    r = await req('POST', '/api/register', { name: 'mallory', password: 'sehrgeheim1' }); check('Registrierung standardmäßig geschlossen', r.status === 403, r.body.error);
    r = await req('PUT', '/api/admin/settings', { registration: 'open' }, A); check('Admin öffnet Registrierung', r.body.registration === 'open');
    r = await req('POST', '/api/register', { name: 'jonas', password: 'passwort12', display: 'Jonas' }); const J = r.cookie; check('Registrierung zweites Konto', r.status === 200 && r.body.user.role === 'user');
    r = await req('POST', '/api/register', { name: 'jonas', password: 'passwort12' }); check('Doppelter Benutzername abgelehnt', r.status === 409);
    r = await req('POST', '/api/register', { name: 'x', password: 'kurz' }); check('Ungültiger Name/Passwort abgelehnt', r.status === 400, r.body.error);
    r = await req('POST', '/api/login', { name: 'jonas', password: 'falsch' }); check('Falsches Passwort abgelehnt', r.status === 401);
    r = await req('POST', '/api/login', { name: 'JONAS', password: 'passwort12' }); check('Anmeldung (Name ohne Groß/Klein)', r.status === 200 && !!r.cookie);
    r = await req('POST', '/api/me/progress', { game: 'snake', score: 12, seconds: 30, round: true }, A, { 'X-RetroHub': '' }); check('CSRF: Schreibzugriff ohne X-RetroHub abgelehnt', r.status === 403);
    r = await req('POST', '/api/me/progress', { game: 'snake', score: 12, seconds: 30, round: true }, A, { Origin: 'http://evil.example' }); check('CSRF: fremder Origin abgelehnt', r.status === 403);
    r = await req('GET', '/api/admin/users', null, J); check('Rechte: Nutzer kommt nicht in Admin-API', r.status === 403);
    r = await req('GET', '/api/me/data'); check('Ohne Anmeldung 401', r.status === 401);
    // Fortschritt & Favoriten
    await req('POST', '/api/me/progress', { game: 'snake', score: 12, seconds: 30, round: true }, A);
    r = await req('POST', '/api/me/progress', { game: 'snake', score: 7, seconds: 20, round: true }, A);
    check('Spielstand serverseitig (Rekord bleibt Maximum)', r.body.progress.best.snake === 12 && r.body.progress.plays.snake === 2 && r.body.progress.time.snake === 50);
    r = await req('PUT', '/api/me/favorites', { favorites: ['snake', '2048', 'snake'] }, A); check('Favoriten gespeichert, Duplikate entfernt', JSON.stringify(r.body.favorites) === '["snake","2048"]');
    // Kinderprofil
    r = await req('POST', '/api/children', { name: 'mia', password: '1234', display: 'Mia' }, A); check('Kinderprofil anlegen', r.status === 200 && r.body.child.role === 'child');
    r = await req('POST', '/api/login', { name: 'mia', password: '1234' }); const M = r.cookie;
    r = await req('GET', '/api/chat/allgemein', null, M); check('Kinderprofil: Chat gesperrt', r.status === 403);
    r = await req('POST', '/api/friends/request', { name: 'jonas' }, M); check('Kinderprofil: Freundschaften gesperrt', r.status === 403);
    // Freunde
    r = await req('POST', '/api/friends/request', { name: 'jonas' }, A); check('Freundschaftsanfrage', r.body.status === 'pending');
    r = await req('POST', '/api/friends/request', { name: 'mia' }, A); check('Kinder nicht als Freunde anfragbar', r.status === 404);
    r = await req('GET', '/api/notifications', null, J); check('Benachrichtigung über Anfrage', r.body.notifications[0] && r.body.notifications[0].type === 'friend-request');
    r = await req('GET', '/api/friends', null, J); const aid = r.body.incoming[0].id;
    r = await req('POST', '/api/friends/' + aid + '/accept', {}, J); r = await req('GET', '/api/friends', null, A); check('Anfrage angenommen', r.body.friends.length === 1 && r.body.friends[0].name === 'jonas');
    const jid = r.body.friends[0].id;
    // Echtzeit
    const wa = await wsConnect(A), wj = await wsConnect(J);
    check('WebSocket: Upgrade mit Sitzung', wa.status === 101 && wj.status === 101);
    const wn = await wsConnect(null); check('WebSocket: ohne Sitzung 401', wn.status === 401);
    const wo = await wsConnect(A, 'http://evil.example'); check('WebSocket: fremder Origin 403', wo.status === 403);
    await wa.wait((m) => m.t === 'hello'); await wj.wait((m) => m.t === 'hello');
    r = await req('POST', '/api/chat/allgemein', { text: '<b>Hallo</b> zusammen' }, A);
    const cm = await wj.wait((m) => m.t === 'chat' && m.channel === 'allgemein'); check('Chat in Echtzeit an andere Nutzer', cm.message.text === '<b>Hallo</b> zusammen' && cm.message.display === 'Alex');
    r = await req('POST', '/api/chat/dm:' + jid, { text: 'Lust auf eine Runde?' }, A);
    const dm = await wj.wait((m) => m.t === 'chat' && m.dm); check('Direktnachricht in Echtzeit', dm.channel === 'dm:' + aid && dm.message.text === 'Lust auf eine Runde?');
    const dn = await wj.wait((m) => m.t === 'notify' && m.n.type === 'dm'); check('Benachrichtigung bei Direktnachricht', !!dn);
    r = await req('POST', '/api/chat/dm:' + jid, { text: 'x' }, M); check('Direktnachricht nur unter Freunden', r.status === 403);
    // ---------- Spielebibliothek (9.0) ----------
    r = await req('GET', '/api/systems', null, J); check('35 Systeme gelistet, ohne Kerne nicht spielbereit', r.body.systems.length === 35 && r.body.systems.every((s) => !s.ready), r.body.systems.length + ' Systeme');
    { const sy = (k) => r.body.systems.find((s) => s.key === k);
      check('Systeme ohne Spielstände gekennzeichnet (Jaguar), DOS und andere nicht', sy('jaguar').noStates === true && sy('dos').noStates === false && sy('nes').noStates === false);
      check('Saturn als experimentell gekennzeichnet', typeof sy('segaSaturn').experimental === 'string' && sy('nes').experimental === null); }
    { const src = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'games', 'sources.json'), 'utf8')).emulators.find((e) => e.id === 'core-dosbox_pure');
      check('DOS-Kern: Korrektur für WebGL2-Variante hinterlegt', !!(src.patches || []).find((pt) => pt.file === 'cores/reports/dosbox_pure.json' && pt.replace.includes('"defaultWebGL2": true'))); }
    check('BIOS-Pflicht korrekt markiert (Mega-CD, Lynx, PC-FX, ColecoVision, 3DO)', r.body.systems.filter((s) => s.bios === 'required').map((s) => s.key).sort().join() === '3do,coleco,lynx,pcfx,segaCD');
    r = await req('GET', '/api/library', null, J); check('Bibliothek startet leer (keine vorinstallierten Spiele)', r.body.games.length === 0);
    const up = (q, buf, ck) => raw('POST', '/api/admin/library/upload?' + new URLSearchParams(Object.assign({ rights: '1' }, q)), buf, ck || A);
    const nes = Buffer.concat([Buffer.from('NES\x1a', 'binary'), crypto.randomBytes(40976)]);
    r = await up({ system: 'nes', filename: 'Mein Spiel.nes', title: 'Mein NES-Spiel' }, nes); const gid = r.body.game && r.body.game.id;
    check('Upload NES als Spiel (Admin, Rechte bestätigt)', r.status === 200 && Number.isInteger(gid) && r.body.game.system === 'nes', r.status);
    r = await up({ system: 'nes', filename: 'x.nes' }, crypto.randomBytes(2000)); check('NES ohne gültigen Dateikopf abgelehnt', r.status === 400, r.body.error);
    r = await up({ system: 'snes', filename: 'x.nes' }, nes); check('Dateiendung muss zum System passen', r.status === 400, r.body.error);
    r = await up({ system: 'nes', filename: 'x.nes', rights: '0' }, nes); check('Upload ohne Rechtebestätigung abgelehnt', r.status === 400);
    r = await up({ system: 'nes', filename: 'x.nes' }, nes, J); check('Upload nur für Admins', r.status === 403);
    r = await up({ system: 'nes', filename: 'kopie.nes' }, nes); check('Doppelte Datei erkannt (SHA-256)', r.status === 409, r.body.error);
    r = await up({ system: 'gb', filename: 'gross.gb' }, Buffer.concat([Buffer.alloc(0x104), Buffer.from('ceed6666', 'hex'), crypto.randomBytes(9 << 20)])); check('Größenlimit je System (Game Boy 8 MB)', r.status === 413, r.body && r.body.error);
    r = await up({ system: 'gamecube', filename: 'x.iso' }, nes); check('Nicht unterstütztes System (GameCube) abgelehnt', r.status === 400);
    const zipGame = crypto.randomBytes(5000); r = await up({ system: 'snes', filename: 'archiv.zip', title: 'Gepackt' }, zipGame); check('ZIP-Archiv für jedes System erlaubt', r.status === 200);
    const cue = Buffer.from('FILE "spiel.bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\n'), bin = crypto.randomBytes(300000);
    r = await up({ system: 'psx', filename: 'spiel.cue', title: 'Disc-Spiel' }, cue); const pid = r.body.game.id;
    r = await up({ system: 'psx', filename: 'spiel.bin', game: String(pid) }, bin); check('Weitere Datei an Spiel anhängen', r.status === 200 && r.body.game.files.length === 2);
    r = await up({ system: 'snes', filename: 'falsch.smc', game: String(pid) }, crypto.randomBytes(1000)); check('Anhängen nur an Spiel desselben Systems', r.status === 400);
    const z = await raw('GET', '/api/library/' + pid + '/data', null, J);
    const parseZip = (b) => { const eocd = b.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06])); const n = b.readUInt16LE(eocd + 10); let off = b.readUInt32LE(eocd + 16); const out = {}; for (let i = 0; i < n; i++) { const csize = b.readUInt32LE(off + 20), nl = b.readUInt16LE(off + 28), el = b.readUInt16LE(off + 30), cl = b.readUInt16LE(off + 32), lo = b.readUInt32LE(off + 42); const name = b.slice(off + 46, off + 46 + nl).toString(); const lnl = b.readUInt16LE(lo + 26), lel = b.readUInt16LE(lo + 28); out[name] = b.slice(lo + 30 + lnl + lel, lo + 30 + lnl + lel + csize); off += 46 + nl + el + cl; } return out; };
    let zf = {}; try { zf = parseZip(z.buf); } catch (e) { zf = {}; }
    check('Mehrteiliges Spiel wird als ZIP geliefert, Inhalt bitgenau', z.status === 200 && zf['spiel.cue'] && zf['spiel.cue'].equals(cue) && zf['spiel.bin'] && zf['spiel.bin'].equals(bin), Object.keys(zf).join(', '));
    let zipOk = false; try { const tmpz = path.join(DATA, 'test.zip'); fs.writeFileSync(tmpz, z.buf); require('child_process').execFileSync('unzip', ['-tq', tmpz]); zipOk = true; } catch (e) { zipOk = false; }
    check('ZIP ist standardkonform (unzip -t, CRC geprüft)', zipOk);
    const one = await raw('GET', '/api/library/' + gid + '/data', null, J); check('Einzeldatei bitgenau geliefert', one.status === 200 && one.buf.equals(nes));
    r = await raw('GET', '/api/library/' + gid + '/data'); check('Spieldaten nur mit Anmeldung', r.status === 401);
    const ip = Object.values(os.networkInterfaces()).flat().find((x) => x.family === 'IPv4' && !x.internal);
    if (ip) {
      const gbRom = Buffer.concat([Buffer.alloc(0x104), Buffer.from('ceed6666', 'hex'), crypto.randomBytes(32768)]);
      const fsrv = http.createServer((q, s) => { if (q.url === '/redir') { s.writeHead(302, { Location: '/spiel.gbc' }); return s.end(); } if (q.url === '/spiel.gbc') { s.writeHead(200, { 'Content-Length': gbRom.length }); return s.end(gbRom); } s.writeHead(404); s.end(); });
      await new Promise((ok) => fsrv.listen(0, '0.0.0.0', ok)); const fport = fsrv.address().port;
      r = await req('POST', '/api/admin/library/url', { url: 'http://' + ip.address + ':' + fport + '/redir', system: 'gb', title: 'Von URL', rights: true }, A); const jid2 = r.body.job.id;
      let jb = null; for (let i = 0; i < 50; i++) { jb = (await req('GET', '/api/admin/jobs/' + jid2, null, A)).body.job; if (jb.state !== 'läuft') break; await sleep(100); }
      check('URL-Import (mit Weiterleitung) legt Spiel an', jb.state === 'fertig' && jb.game && jb.game.files[0].name === 'spiel.gbc' && jb.received === gbRom.length, jb.state + ' ' + (jb.error || ''));
      r = await req('POST', '/api/admin/library/url', { url: 'http://' + ip.address + ':' + fport + '/fehlt.gbc', system: 'gb', rights: true }, A); for (let i = 0; i < 30; i++) { jb = (await req('GET', '/api/admin/jobs/' + r.body.job.id, null, A)).body.job; if (jb.state !== 'läuft') break; await sleep(100); }
      check('URL-Import: HTTP-Fehler wird gemeldet', jb.state === 'fehler' && /404/.test(jb.error), jb.error);
      fsrv.close();
    } else check('URL-Import (keine Netzwerkadresse in Testumgebung)', true, 'übersprungen');
    for (const [u2, why] of [['http://127.0.0.1:' + PORT + '/api/health', 'Loopback'], ['ftp://example.org/x.gb', 'Protokoll'], ['file:///etc/passwd', 'Datei']]) {
      r = await req('POST', '/api/admin/library/url', { url: u2, system: 'gb', rights: true }, A); let jb2 = null; for (let i = 0; i < 30; i++) { jb2 = (await req('GET', '/api/admin/jobs/' + r.body.job.id, null, A)).body.job; if (jb2.state !== 'läuft') break; await sleep(50); }
      check('URL-Import blockiert (' + why + ')', jb2.state === 'fehler', jb2.error);
    }
    r = await req('POST', '/api/admin/library/url', { url: 'http://example.org/x.gb', system: 'gb' }, A); check('URL-Import ohne Rechtebestätigung abgelehnt', r.status === 400);
    const IMP = path.join(DATA, 'import'); fs.mkdirSync(path.join(IMP, 'PSX', 'Disc A'), { recursive: true });
    fs.writeFileSync(path.join(IMP, 'snes-spiel.sfc'), crypto.randomBytes(4096)); fs.writeFileSync(path.join(IMP, 'liesmich.txt'), 'x');
    fs.writeFileSync(path.join(IMP, 'PSX', 'Disc A', 'disc.cue'), 'FILE "disc (Track 1).bin" BINARY\n  TRACK 01 MODE2/2352\n'); fs.writeFileSync(path.join(IMP, 'PSX', 'Disc A', 'disc (Track 1).bin'), crypto.randomBytes(200000));
    r = await req('GET', '/api/admin/import/scan', null, A); const sc = r.body;
    check('Ordner-Scan findet passende Dateien, ignoriert andere', sc.available && sc.files.length === 3 && !sc.files.some((f) => f.name === 'liesmich.txt'), sc.files.map((f) => f.path).join('; '));
    r = await req('POST', '/api/admin/import', { rights: true, items: [{ path: 'snes-spiel.sfc', system: 'snes' }, { path: 'PSX/Disc A/disc.cue', system: 'psx', title: 'Disc A' }, { path: '../data/db.json', system: 'snes' }, { path: 'liesmich.txt', system: 'snes' }] }, A);
    check('Ordner-Import: 2 Spiele, CUE mit zugehöriger BIN gebündelt', r.body.imported.length === 2 && r.body.imported.find((g) => g.title === 'Disc A').files.length === 2);
    check('Ordner-Import: Pfad außerhalb und falsche Endung abgelehnt', r.body.errors.length === 2, r.body.errors.map((e) => e.error).join(' | '));
    const discId = r.body.imported.find((g) => g.title === 'Disc A').id;
    r = await req('GET', '/api/admin/import/scan', null, A); check('Scan markiert importierte Dateien (inkl. BIN zur CUE)', r.body.files.filter((f) => f.imported).length === 3);
    r = await req('DELETE', '/api/admin/library/' + discId, null, A); check('Löschen eines Ordner-Spiels lässt Quelldateien unangetastet', r.status === 200 && fs.existsSync(path.join(IMP, 'PSX', 'Disc A', 'disc.cue')));
    const lynxBios = crypto.randomBytes(512);
    r = await raw('POST', '/api/admin/bios/lynx?filename=lynxboot.img', lynxBios, A); check('BIOS ohne Rechtebestätigung abgelehnt', r.status === 400);
    r = await raw('POST', '/api/admin/bios/lynx?filename=lynxboot.img&rights=1', lynxBios, J); check('BIOS-Upload nur für Admins', r.status === 403);
    r = await raw('POST', '/api/admin/bios/lynx?filename=lynxboot.img&rights=1', lynxBios, A); check('BIOS hochgeladen', r.status === 200 && r.body.bios.filename === 'lynxboot.img');
    const bz = await raw('GET', '/api/bios/lynx', null, J); let bf = {}; try { bf = parseZip(bz.buf); } catch (e) { bf = {}; }
    check('BIOS wird als ZIP mit Originalnamen geliefert', bf['lynxboot.img'] && bf['lynxboot.img'].equals(lynxBios));
    r = await req('GET', '/api/systems', null, J); check('System zeigt BIOS als vorhanden', r.body.systems.find((s) => s.key === 'lynx').biosInstalled === true);
    r = await req('PATCH', '/api/admin/library/' + gid, { title: 'Umbenannt', players: 2 }, A); check('Spiel bearbeiten', r.body.game.title === 'Umbenannt' && r.body.game.players === 2);
    const zg = (await req('GET', '/api/library', null, A)).body.games.find((g) => g.title === 'Gepackt');
    const libFiles = () => fs.readdirSync(path.join(DATA, 'library')).filter((f) => !f.startsWith('.')).length; const before = libFiles();
    r = await req('DELETE', '/api/admin/library/' + zg.id, null, A); check('Löschen entfernt hochgeladene Datei', r.status === 200 && libFiles() === before - 1);
    const romId = gid; const saveSt = { cpu: { a: 1 }, mem: Array.from({ length: 512 }, (_, i) => i % 7) };
    r = await req('PUT', '/api/saves/g' + gid + '/1', { state: saveSt, label: 'Test' }, J); check('Spielstand speichern', r.status === 200);
    const stbin = crypto.randomBytes(1 << 20);
    r = await raw('PUT', '/api/saves/g' + gid + '/2/bin?label=T', stbin, J); check('Binärer Spielstand speichern', r.status === 200 && r.body.raw === stbin.length);
    r = await raw('GET', '/api/saves/g' + gid + '/2/bin', null, J); check('Binärer Spielstand bitgenau geladen', r.status === 200 && r.buf.equals(stbin));
    r = await raw('GET', '/api/saves/g' + gid + '/2/bin', null, A); check('Fremde Spielstände nicht lesbar', r.status === 404);
    r = await req('PUT', '/api/saves/g' + gid + '/2/thumb', { thumb: 'data:image/jpeg;base64,/9j/4AAQ' }, J); check('Vorschaubild zum binären Stand', r.status === 200);
    r = await req('PUT', '/api/saves/g' + gid + '/auto', { state: { x: 1 } }, M); check('Kinderprofil speichert Spielstand', r.status === 200);
    // Spielstand-Verlauf (10.3): Überschreiben, Löschen und Wiederherstellen sind rückgängig machbar
    { const G = '/api/saves/g' + gid, hist = async (c) => (await req('GET', G + '/history', null, c || J)).body;
      r = await req('PUT', G + '/1', { state: { v: 2 }, label: 'Zwei' }, J);
      let h = await hist(); check('Verlauf: überschriebener Stand landet im Verlauf', r.status === 200 && h.history.length === 1 && h.history[0].slot === '1' && h.history[0].label === 'Test' && h.max === 10 && h.days === 30, JSON.stringify(h).slice(0, 200));
      const first = h.history[0].id;
      r = await req('POST', G + '/history/' + first + '/restore', { slot: '3' }, J); const s3 = await req('GET', G + '/3', null, J);
      check('Verlauf: in anderen Platz wiederherstellen', r.status === 200 && JSON.stringify(s3.body.state) === JSON.stringify(saveSt));
      r = await req('POST', G + '/history/' + first + '/restore', { slot: '1' }, J); h = await hist(); const s1 = await req('GET', G + '/1', null, J);
      check('Verlauf: Wiederherstellen legt den bisherigen Inhalt selbst in den Verlauf', r.status === 200 && JSON.stringify(s1.body.state) === JSON.stringify(saveSt) && h.history.some((x) => x.label === 'Zwei') && h.history.some((x) => x.id === first), h.history.length + ' Einträge');
      r = await raw('PUT', G + '/2/bin?label=Neu', crypto.randomBytes(4096), J); h = await hist(); const bh = h.history.find((x) => x.kind === 'bin');
      check('Verlauf: binärer Stand landet im Verlauf', r.status === 200 && bh && bh.slot === '2');
      r = await req('POST', G + '/history/' + bh.id + '/restore', {}, J); const b2 = await raw('GET', G + '/2/bin', null, J);
      check('Verlauf: binärer Stand bitgenau zurück', r.status === 200 && b2.buf.equals(stbin));
      r = await req('DELETE', G + '/3', null, J); h = await hist(); check('Verlauf: gelöschter Stand landet im Verlauf', r.status === 200 && h.history[0].slot === '3' && (await req('GET', G + '/3', null, J)).status === 404);
      for (let i = 0; i < 3; i++) await req('PUT', G + '/sram', { state: { sram: i } }, J);
      h = await hist(); check('Verlauf: Spielspeicher höchstens eine Version je 30 Minuten', h.history.filter((x) => x.slot === 'sram').length === 1);
      const sr = h.history.find((x) => x.slot === 'sram');
      r = await req('POST', G + '/history/' + sr.id + '/restore', { slot: '1' }, J); check('Verlauf: Spielspeicher passt nicht in einen Platz', r.status === 400);
      r = await req('POST', G + '/history/' + first + '/restore', { slot: 'sram' }, J); check('Verlauf: Platz passt nicht in den Spielspeicher', r.status === 400);
      for (let i = 0; i < 12; i++) await req('PUT', G + '/auto', { state: { n: i } }, J);
      h = await hist(); check('Verlauf: höchstens 10 Einträge je Spiel', h.history.length === 10, h.history.length);
      check('Verlauf: neueste Einträge bleiben', h.history[0].slot === 'auto');
      r = await req('GET', G + '/history', null, A); check('Verlauf: fremder Verlauf ist leer', r.status === 200 && r.body.history.length === 0);
      r = await req('POST', G + '/history/' + h.history[0].id + '/restore', { slot: '1' }, A); check('Verlauf: fremden Eintrag nicht wiederherstellbar', r.status === 404);
      r = await req('POST', G + '/history/..%2Fx/restore', { slot: '1' }, J); check('Verlauf: ungültige ID abgelehnt', r.status === 400 || r.status === 404);
      r = await req('DELETE', G + '/history/' + h.history[0].id, null, J); check('Verlauf: Eintrag löschen', r.status === 200 && (await hist()).history.length === 9);
      for (const sl of ['auto', 'sram']) await req('DELETE', G + '/' + sl, null, J);
      const s1b = await req('GET', G + '/1', null, J); check('Verlauf: Platz 1 wieder im Ausgangszustand', JSON.stringify(s1b.body.state) === JSON.stringify(saveSt)); }
    const tv = await wsConnect(A); await tv.wait((m) => m.t === 'hello'); tv.send({ t: 'couch.create', gameId: gid });
    const cv = (await tv.wait((m) => m.t === 'couch' && m.couch)).couch; check('Couch-Session für ein Spiel', cv.gameId === gid && /^[A-Z2-9]{4}$/.test(cv.code), cv.code);
    const wm = await wsConnect(M); await wm.wait((m) => m.t === 'hello');
    wj.send({ t: 'couch.join', code: cv.code.toLowerCase() }); wm.send({ t: 'couch.join', code: cv.code });
    const cv2 = (await tv.wait((m) => m.t === 'couch' && m.couch && m.couch.players.length === 2)).couch;
    check('Zwei Handys als Controller 1 und 2', cv2.players.map((p) => p.slot).sort().join() === '0,1');
    tv.clear(); wj.send({ t: 'pad', button: 8, value: 1 }); const pd = await tv.wait((m) => m.t === 'pad');
    const jslot = cv2.players.find((p) => p.id === jid).slot; check('Tastendruck vom Handy erreicht den Fernseher', pd.slot === jslot && pd.button === 8 && pd.value === 1, JSON.stringify(pd));
    tv.clear(); wj.send({ t: 'pad', button: 99, value: 1 }); wj.send({ t: 'pad', button: 4, value: 'x' }); await sleep(200); check('Ungültige Tasten werden verworfen', !tv.msgs.some((m) => m.t === 'pad'));
    wa.send({ t: 'couch.join', code: 'ZZZZ' }); const ce = await wa.wait((m) => m.t === 'error'); check('Unbekannter Couch-Code gemeldet', /ZZZZ/.test(ce.message));
    wm.send({ t: 'couch.leave' }); await tv.wait((m) => m.t === 'couch' && m.couch && m.couch.players.length === 1); check('Controller verlässt Session', true);
    tv.send({ t: 'couch.close' }); await wj.wait((m) => m.t === 'couch' && m.couch === null); check('Session beenden trennt Controller', true); tv.close(); wm.close();
    let ioc = null; try { ioc = require(process.env.SIO_CLIENT || 'socket.io-client').io; } catch (e) { ioc = null; }
    if (ioc) {
      const conn = (ck) => ioc('http://127.0.0.1:' + PORT + '/netplay', { transports: ['polling', 'websocket'], extraHeaders: Object.assign({ Host: 'retrohub.test' }, ck ? { Cookie: ck } : {}), reconnection: false, forceNew: true });
      const once = (s, ev) => new Promise((res) => s.once(ev, res));
      const anon = conn(null); const err = await Promise.race([once(anon, 'connect_error'), sleep(3000).then(() => null)]); check('Netplay ohne Anmeldung abgewiesen', err && /anmelden/.test(err.message)); anon.close();
      const h = conn(A), g2 = conn(J); await Promise.all([once(h, 'connect'), once(g2, 'connect')]);
      const ex = { domain: 'retrohub.test', game_id: gid, room_name: 'Abendrunde', player_name: 'x', userid: 'u-host', sessionid: 'sess-1' };
      const oe = await new Promise((res) => h.emit('open-room', { extra: ex, maxPlayers: 2, password: '' }, res)); check('Netplay-Raum öffnen', oe === null || oe === undefined, String(oe));
      const lst = await raw('GET', '/netplay/list?domain=retrohub.test&game_id=' + gid, null, J); check('Raumliste im EmulatorJS-Format', lst.body && lst.body['sess-1'] && lst.body['sess-1'].room_name === 'Abendrunde' && lst.body['sess-1'].current === 1 && lst.body['sess-1'].max === 2, JSON.stringify(lst.body));
      const rr = await req('GET', '/api/netplay/rooms', null, J); check('Lobby-Ansicht sieht Netplay-Raum mit Spieltitel', rr.body.rooms[0] && rr.body.rooms[0].gameTitle === 'Umbenannt' && rr.body.rooms[0].host === 'Alex');
      const upd = once(h, 'users-updated');
      const jr = await new Promise((res) => g2.emit('join-room', { extra: Object.assign({}, ex, { userid: 'u-gast' }) }, (e, users) => res([e, users])));
      check('Netplay-Raum beitreten', !jr[0] && Object.keys(jr[1]).length === 2); const uu = await upd; check('Mitspieler-Liste wird verteilt (Anzeigenamen vom Server)', Object.keys(uu).length === 2, Object.values(uu).map((x) => x.player_name).join(','));
      let selfGot = false; h.on('data-message', () => { selfGot = true; }); const dm = once(g2, 'data-message'); h.emit('data-message', { 'sync-control': [{ frame: 5, connected_input: [0, 8, 1] }] });
      const dd = await dm; await sleep(200); check('Eingaben werden an Mitspieler weitergereicht, nicht zurück', dd['sync-control'][0].frame === 5 && !selfGot);
      const gk = conn(M); await once(gk, 'connect'); const kidJoin = await new Promise((res) => gk.emit('join-room', { extra: Object.assign({}, ex, { userid: 'u-kind' }) }, (e) => res(e))); check('Kind kann Raum eines nicht freigegebenen Spiels nicht betreten', /nicht gefunden/.test(String(kidJoin)), String(kidJoin)); gk.close();
      const g3 = conn(J); await once(g3, 'connect'); const full = await new Promise((res) => g3.emit('join-room', { extra: Object.assign({}, ex, { userid: 'u-drei' }) }, (e) => res(e))); check('Voller Raum lehnt ab', /voll/.test(String(full)), String(full)); g3.close();
      const gone = once(g2, 'disconnect'); h.close(); await Promise.race([gone, sleep(3000)]); await sleep(200);
      const lst2 = await raw('GET', '/netplay/list?game_id=' + gid, null, J); check('Raum endet, wenn der Gastgeber geht', Object.keys(lst2.body || {}).length === 0); g2.close();
    } else check('Netplay-Test (socket.io-client nicht installiert)', true, 'übersprungen');
    // ---------- 9.1: Altersfreigabe, Metadaten, Cover, Discs ----------
    r = await req('GET', '/api/library', null, M); check('Kind sieht keine nicht eingestuften Spiele', r.status === 200 && r.body.games.length === 0, r.body.games.length);
    r = await raw('GET', '/api/library/' + gid + '/data', null, M); check('Kind kann nicht eingestuftes Spiel nicht laden', r.status === 403);
    r = await req('PATCH', '/api/admin/library/' + gid, { rating: 6, year: 1999, genre: 'Puzzle', desc: 'Gedächtnisspiel' }, A); check('Freigabe und Metadaten setzen', r.status === 200 && r.body.game.rating === 6 && r.body.game.year === 1999 && r.body.game.genre === 'Puzzle');
    r = await req('PATCH', '/api/admin/library/' + gid, { rating: 7 }, A); check('Ungültige Freigabe abgelehnt', r.status === 400);
    r = await req('PATCH', '/api/admin/library/' + gid, { year: 1900 }, A); check('Ungültiges Jahr abgelehnt', r.status === 400);
    r = await req('PATCH', '/api/admin/library/' + gid, { rating: 6 }, J); check('Freigabe nur durch Admins', r.status === 403);
    r = await req('GET', '/api/library', null, M); check('Kind sieht Spiel ab 6 (Standardgrenze 6)', r.body.games.length === 1 && r.body.games[0].id === gid);
    r = await raw('GET', '/api/library/' + gid + '/data', null, M); check('Kind kann freigegebenes Spiel laden', r.status === 200);
    await req('PATCH', '/api/admin/library/' + pid, { rating: 12 }, A);
    r = await raw('GET', '/api/library/' + pid + '/data', null, M); check('Kind (bis 6) kann Spiel ab 12 nicht laden', r.status === 403);
    r = await req('GET', '/api/children', null, A); const kid = r.body.children.find((x) => x.name === 'mia'); check('Kinderprofil zeigt Freigabegrenze (Standard 6)', kid && kid.maxRating === 6);
    r = await req('PATCH', '/api/children/' + kid.id, { maxRating: 18 }, A); check('Grenze 18 für Kinder nicht erlaubt', r.status === 400);
    r = await req('PATCH', '/api/children/' + kid.id, { maxRating: 12 }, J); check('Fremde Eltern können Grenze nicht ändern', r.status === 404);
    r = await req('PATCH', '/api/children/' + kid.id, { maxRating: 12 }, A); check('Eltern setzen Grenze auf 12', r.status === 200 && r.body.child.maxRating === 12);
    r = await req('GET', '/api/library', null, M); check('Kind sieht jetzt auch Spiel ab 12', r.body.games.length === 2);
    await req('PATCH', '/api/children/' + kid.id, { maxRating: 6 }, A);
    { const tim = (await req('POST', '/api/children', { name: 'tim', password: '1111' }, A)).body.child;
      r = await req('PATCH', '/api/children/' + tim.id, { password: '5678', maxRating: 12 }, A); const tl = await req('POST', '/api/login', { name: 'tim', password: '5678' });
      check('PIN-Änderung und Freigabe in einem Aufruf (keine doppelte Route)', r.status === 200 && r.body.child.maxRating === 12 && tl.status === 200);
      await req('DELETE', '/api/children/' + tim.id, null, A); }
    const wk = await wsConnect(M); await wk.wait((m) => m.t === 'hello'); wk.send({ t: 'couch.create', gameId: pid }); const ke = await wk.wait((m) => m.t === 'error'); check('Kind kann Couch-Session mit nicht freigegebenem Spiel nicht starten', /nicht gefunden/.test(ke.message)); wk.close();
    // Cover
    const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), crypto.randomBytes(2000)]);
    r = await raw('POST', '/api/admin/library/' + gid + '/cover', png, A); check('Cover (PNG) hochladen', r.status === 200 && typeof r.body.game.cover === 'string');
    r = await raw('GET', '/api/library/' + gid + '/cover', null, M); check('Cover abrufbar (mit richtigem Typ)', r.status === 200 && r.buf.equals(png) && /image\/png/.test(r.headers ? r.headers['content-type'] : 'image/png'));
    r = await raw('POST', '/api/admin/library/' + gid + '/cover', Buffer.from('<svg onload=alert(1)>'), A); check('Kein Bild (z. B. SVG/Text) als Cover abgelehnt', r.status === 400);
    r = await raw('POST', '/api/admin/library/' + gid + '/cover', Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), crypto.randomBytes(2200000)]), A); check('Cover über 2 MB abgelehnt', r.status === 413);
    r = await raw('POST', '/api/admin/library/' + gid + '/cover', png, J); check('Cover nur durch Admins', r.status === 403);
    { const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), crypto.randomBytes(200)]);
      r = await raw('POST', '/api/admin/library/' + gid + '/cover?thumb=1', webp, A); check('Vorschaubild zum Cover speichern', r.status === 200 && r.body.game.coverThumb === true);
      const cv = r.body.game.cover;
      r = await raw('GET', '/api/library/' + gid + '/cover?s=t&v=' + cv, null, M); check('Vorschaubild abrufbar, lange im Browser', r.status === 200 && r.buf.equals(webp) && /webp/.test(r.headers['content-type']) && /max-age=2592000/.test(r.headers['cache-control']));
      r = await raw('GET', '/api/library/' + gid + '/cover', null, M); check('Ohne ?s=t weiter das große Cover', r.buf.equals(png) && /max-age=86400/.test(r.headers['cache-control']));
      r = await raw('POST', '/api/admin/library/' + gid + '/cover?thumb=1', Buffer.concat([webp, crypto.randomBytes(320 * 1024)]), A); check('Vorschaubild über 300 KB abgelehnt', r.status === 413);
      const before = fs.readdirSync(path.join(DATA, 'library', 'covers')).length;
      r = await raw('POST', '/api/admin/library/' + gid + '/cover', png, A); check('Neues Cover entfernt altes Vorschaubild', r.status === 200 && r.body.game.coverThumb === false && fs.readdirSync(path.join(DATA, 'library', 'covers')).length === before - 1); }
    await raw('POST', '/api/admin/library/' + pid + '/cover', png.slice(0, 1500), A);
    r = await raw('GET', '/api/library/' + pid + '/cover', null, M); check('Kind sieht Cover nicht freigegebener Spiele nicht', r.status === 403);
    // Mehrere Discs: zweites Spiel anlegen und zusammenführen
    const cue2 = Buffer.from('FILE "disc2.bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n'), bin2 = crypto.randomBytes(200000);
    r = await up({ system: 'psx', filename: 'disc2.cue', title: 'Disc 2' }, cue2); const d2 = r.body.game.id; await up({ system: 'psx', filename: 'disc2.bin', game: String(d2) }, bin2);
    r = await req('POST', '/api/admin/library/' + pid + '/merge', { from: gid }, A); check('Zusammenführen nur bei gleichem System', r.status === 400);
    r = await req('POST', '/api/admin/library/' + pid + '/merge', { from: d2 }, A); check('Discs zusammenführen', r.status === 200 && r.body.game.files.length === 4 && r.body.game.discs === 2, r.body.game && r.body.game.discs);
    r = await req('GET', '/api/library', null, A); check('Zusammengeführtes Spiel entfernt', !r.body.games.some((g) => g.id === d2));
    const mz = await raw('GET', '/api/library/' + pid + '/data', null, A); let mf = {}; try { mf = parseZip(mz.buf); } catch (e) { mf = {}; }
    const m3u = Object.keys(mf).find((n) => n.endsWith('.m3u'));
    check('Disc-Liste (.m3u) wird automatisch ins Archiv gelegt', m3u && mf[m3u].toString() === 'disc2.cue\nspiel.cue\n' && mf['disc2.bin'] && mf['spiel.bin'], m3u + ': ' + (m3u ? JSON.stringify(mf[m3u].toString()) : ''));
    // Mehrere Disketten (C64): Disk-Liste wie bei CD-Systemen, Kassetten/Programme allein bleiben einzeln
    r = await up({ system: 'c64', filename: 'abenteuer-2.d64', title: 'Diskettenspiel' }, crypto.randomBytes(174848)); const fd = r.body.game.id;
    check('Eine Diskette: keine Disk-Liste', r.body.game.discs === null);
    r = await up({ system: 'c64', filename: 'abenteuer-1.d64', game: String(fd) }, crypto.randomBytes(174848)); check('Zweite Diskette ergänzt: 2 Disketten', r.status === 200 && r.body.game.discs === 2, r.body.game && r.body.game.discs);
    { const fz = await raw('GET', '/api/library/' + fd + '/data', null, A); let ff = {}; try { ff = parseZip(fz.buf); } catch (e) { ff = {}; } const fm = Object.keys(ff).find((n) => n.endsWith('.m3u'));
      check('Disketten-Liste (.m3u) in natürlicher Reihenfolge', fm && ff[fm].toString() === 'abenteuer-1.d64\nabenteuer-2.d64\n', fm && JSON.stringify(ff[fm].toString())); }
    { const ejs = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'games', 'sources.json'), 'utf8')).emulators.find((e) => e.id === 'emulatorjs');
      check('DOS: Spielarchiv wird nicht entpackt (Korrektur hinterlegt)', ejs.patches.some((pt) => pt.file === 'src/emulator.js' && pt.replace.includes('"dos"')));
      check('Mehrere Disks: Korrektur für das Disk-Menü hinterlegt', ejs.patches.some((pt) => pt.file === 'src/emulator.js' && pt.find.includes('allSettings[option]'))); }
    { const host = fs.readFileSync(path.join(__dirname, '..', 'emu', 'host.js'), 'utf8');
      check('DOS: Spielstände per Kern-Option eingeschaltet', /dosbox_pure_savestate: 'on'/.test(host)); }
    // ---------- 9.5: Sammlungen, Spielzeit, Ersatz-Kerne, Portal-Übersicht ----------
    await req('PATCH', '/api/admin/library/' + gid, { rating: 0 }, A);
    r = await req('POST', '/api/admin/collections', { name: 'Auf Deutsch' }, A); const coll = r.body.collection; check('Sammlung anlegen', r.status === 200 && coll && coll.name === 'Auf Deutsch');
    r = await req('POST', '/api/admin/collections', { name: 'auf deutsch' }, A); check('Gleichnamige Sammlung abgelehnt', r.status === 409);
    r = await req('POST', '/api/admin/collections', { name: 'Fremd' }, J); check('Sammlungen nur durch Admins', r.status === 403);
    r = await req('POST', '/api/admin/collections', { name: 'Leer' }, A); const leer = r.body.collection;
    r = await req('PATCH', '/api/admin/library/' + gid, { collections: [coll.id, 'gibt-es-nicht'] }, A); check('Spiel einer Sammlung zuordnen, Unbekanntes ignoriert', r.status === 200 && JSON.stringify(r.body.game.collections) === JSON.stringify([coll.id]));
    r = await req('GET', '/api/collections', null, J); check('Erwachsene sehen alle Sammlungen', r.body.collections.some((c) => c.id === coll.id && c.games.includes(gid)) && r.body.collections.some((c) => c.id === leer.id));
    r = await req('GET', '/api/collections', null, M); check('Kinder sehen nur Sammlungen mit freigegebenen Spielen', r.body.collections.some((c) => c.id === coll.id) && !r.body.collections.some((c) => c.id === leer.id));
    r = await req('PATCH', '/api/admin/collections/' + leer.id, { name: 'Weihnachten' }, A); check('Sammlung umbenennen', r.status === 200 && r.body.collection.name === 'Weihnachten');
    await req('DELETE', '/api/admin/collections/' + coll.id, null, A); r = await req('GET', '/api/library', null, A);
    check('Gelöschte Sammlung verschwindet aus den Spielen', r.body.games.find((g) => g.id === gid).collections.length === 0);
    // Spielzeit
    { const kidRow = (await req('GET', '/api/children', null, A)).body.children.find((x) => x.name === 'mia');
      r = await req('PATCH', '/api/children/' + kidRow.id, { limitMin: 30 }, A); check('Spielzeit-Grenze setzen', r.status === 200 && r.body.child.limitMin === 30);
      r = await req('PATCH', '/api/children/' + kidRow.id, { limitMin: 25 }, A); check('Ungültige Spielzeit abgelehnt', r.status === 400);
      r = await req('PATCH', '/api/children/' + kidRow.id, { windowFrom: '19:00', windowTo: '08:00' }, A); check('Zeitfenster mit Ende vor Beginn abgelehnt', r.status === 400);
      r = await req('PATCH', '/api/children/' + kidRow.id, { limitMin: 60 }, J); check('Fremde Eltern können Spielzeit nicht ändern', r.status === 404);
      r = await req('GET', '/api/me/playtime', null, M); check('Kind sieht Grenze und Restzeit', r.body.playtime.limitMin >= 30 && r.body.playtime.remainingMin !== null && r.body.playtime.allowed === true);
      const u0 = r.body.playtime.usedMin;
      await req('POST', '/api/me/playtime/tick', { game: 'g' + gid }, M); r = await req('POST', '/api/me/playtime/tick', { game: 'g' + gid }, M);
      check('Spielzeit-Takt zählt höchstens einmal pro Minute', r.body.playtime.usedMin === u0 + 1, r.body.playtime.usedMin);
      r = await req('GET', '/api/portal/summary', null, M); check('Takt merkt das Spiel als zuletzt gespielt', r.body.lastPlayed[0] && r.body.lastPlayed[0].id === gid && r.body.playingNow >= 1);
      r = await req('GET', '/api/me/playtime', null, J); check('Erwachsene ohne Grenze', r.body.playtime.limitMin === null && r.body.playtime.allowed === true);
      r = await req('POST', '/api/me/playtime/extend', { password: 'falsch' }, M); check('Verlängern mit falschem Eltern-Passwort abgelehnt', r.status === 403);
      r = await req('POST', '/api/me/playtime/extend', { password: 'sehrgeheim1' }, M); check('Verlängern mit Eltern-Passwort am Gerät (+15)', r.status === 200 && r.body.playtime.bonusMin === 15);
      r = await req('POST', '/api/children/' + kidRow.id + '/playtime', { minutes: 15 }, A); check('Eltern verlängern im eigenen Konto', r.status === 200 && r.body.playtime.bonusMin === 30);
      r = await req('POST', '/api/children/' + kidRow.id + '/playtime', { minutes: 15 }, J); check('Fremde können nicht verlängern', r.status === 404);
      r = await req('GET', '/api/children/' + kidRow.id + '/playtime/history', null, A);
      { const h = r.body.history, today = h && h.days[h.days.length - 1];
        check('Spielzeit-Verlauf für Eltern: 7 Tage, heute mit Minute, Grenze und Verlängerung', r.status === 200 && h.days.length === 7 && today.min >= 1 && today.limitMin === 30 && today.bonus === 30 && h.extended === 1, JSON.stringify(today));
        check('Verlauf nennt das meistgespielte Spiel', h.top[0] && h.top[0].id === 'g' + gid && h.top[0].min >= 1, JSON.stringify(h.top)); }
      r = await req('GET', '/api/children/' + kidRow.id + '/playtime/history?days=30', null, A); check('Verlauf über 30 Tage', r.body.history.days.length === 30);
      r = await req('GET', '/api/children/' + kidRow.id + '/playtime/history', null, J); check('Fremde sehen keinen Verlauf', r.status === 404);
      r = await req('GET', '/api/me/playtime/history', null, M); check('Kind sieht eigenen Verlauf', r.status === 200 && r.body.history.days.length === 7);
      // Wochenbericht (9.7)
      r = await req('GET', '/api/children/' + kidRow.id + '/playtime/week', null, A);
      { const w = r.body.week; check('Wochenbericht: Montag bis Sonntag mit heutiger Spielzeit', r.status === 200 && w.days.length === 7 && w.days[0].weekday === 1 && w.days[6].weekday === 0 && w.totalMin >= 1 && w.offset === 0, JSON.stringify(w && w.days.map((d) => d.weekday)));
        check('Wochenbericht: Top-Spiel und Verlängerung', w.top[0] && w.top[0].id === 'g' + gid && w.extendedDays === 1 && w.bonusMin === 30 && w.prevTotalMin === 0, JSON.stringify({ top: w.top, e: w.extendedDays, b: w.bonusMin, p: w.prevTotalMin })); }
      r = await req('GET', '/api/children/' + kidRow.id + '/playtime/week?offset=1', null, A); check('Wochenbericht: Vorwoche ohne Spielzeit', r.status === 200 && r.body.week.totalMin === 0 && r.body.week.to < r.body.week.days[0].day.replace(/./g, '9') && r.body.week.to.localeCompare(new Date().toISOString().slice(0, 10)) < 0);
      r = await req('GET', '/api/children/' + kidRow.id + '/playtime/week?offset=8', null, A); check('Wochenbericht: mehr als 7 Wochen zurück abgelehnt', r.status === 400);
      r = await req('GET', '/api/children/' + kidRow.id + '/playtime/week', null, J); check('Wochenbericht: Fremde sehen nichts', r.status === 404);
      r = await req('GET', '/api/me/playtime/week', null, M); check('Wochenbericht: Kind sieht eigene Woche', r.status === 200 && r.body.week.totalMin >= 1);
      r = await req('GET', '/api/portal/summary', null, M); check('Portal-Übersicht nennt häufig gespielte Spiele der Woche', r.status === 200 && r.body.week && r.body.week.top[0] && r.body.week.top[0].id === gid && r.body.week.top[0].play === '/#play/' + gid, JSON.stringify(r.body.week));
      const nowMin = (() => { const o = {}; new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).forEach((x) => { o[x.type] = x.value; }); return Number(o.hour) * 60 + Number(o.minute); })();
      { const d1 = await raw('GET', '/api/library/' + gid + '/data', null, M); const et = d1.headers.etag;
        check('Spieldaten mit ETag und no-cache', d1.status === 200 && /^"rh-[A-Za-z0-9_-]{27}"$/.test(et || '') && d1.headers['cache-control'] === 'private, no-cache', et);
        const d2 = await raw('GET', '/api/library/' + gid + '/data', null, M, { 'If-None-Match': et }); check('Unverändertes Spiel: 304 ohne Daten', d2.status === 304 && d2.buf.length === 0);
        const d3 = await raw('GET', '/api/library/' + gid + '/data', null, M, { 'If-None-Match': '"rh-alt"' }); check('Anderer ETag: volle Daten', d3.status === 200 && d3.buf.equals(d1.buf));
        globalThis.rhEtag = et; }
      const win = nowMin < 600 ? { windowFrom: '12:00', windowTo: '13:00' } : { windowFrom: '00:00', windowTo: '01:00' };
      r = await req('PATCH', '/api/children/' + kidRow.id, win, A); check('Zeitfenster setzen', r.status === 200 && r.body.child.windowFrom === win.windowFrom);
      r = await raw('GET', '/api/library/' + gid + '/data', null, M); let er = {}; try { er = JSON.parse(r.buf.toString()); } catch (e) { er = {}; }
      check('Außerhalb des Zeitfensters keine Spieldaten für das Kind', r.status === 403 && /nur von/.test(er.error || ''), er.error);
      r = await raw('GET', '/api/library/' + gid + '/data', null, M, { 'If-None-Match': globalThis.rhEtag }); check('Gesperrt auch mit gespeichertem Spiel (kein 304)', r.status === 403);
      r = await req('GET', '/api/me/playtime', null, M); check('Status meldet Zeitfenster', r.body.playtime.allowed === false && r.body.playtime.reason === 'window');
      // Mehr Zeit erbitten (10.3): Kind fragt, Elternteil/Admin entscheidet live
      { const fmt = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'), early = nowMin < 1300;
        // vor Beginn des Zeitfensters gibt es keine Obergrenze; spät abends greift „Ausnahmen bis“ (Standard 21:00)
        r = await req('PATCH', '/api/children/' + kidRow.id, early ? { windowFrom: fmt(nowMin + 60), windowTo: fmt(nowMin + 120) } : { windowFrom: '00:00', windowTo: '01:00' }, A);
        check('Anfragen: Standard 2 pro Tag, Ausnahmen bis 21:00', r.body.child.requestsPerDay === 2 && r.body.child.exceptionUntil === '21:00');
        r = await req('PATCH', '/api/children/' + kidRow.id, { requestsPerDay: 4 }, A); check('Anfragen: ungültige Anzahl abgelehnt', r.status === 400);
        r = await req('PATCH', '/api/children/' + kidRow.id, { exceptionUntil: '23:30' }, A); check('Anfragen: ungültige Uhrzeit abgelehnt', r.status === 400);
        r = await req('POST', '/api/me/playtime/request', { minutes: 15 }, J); check('Anfragen nur für Kinderprofile', r.status === 400);
        if (!early) {
          r = await req('POST', '/api/me/playtime/request', { minutes: 15 }, M); check('Anfrage: nach „Ausnahmen bis“ keine Ausnahme mehr', r.status === 409);
        } else {
          await req('PATCH', '/api/children/' + kidRow.id, { requestsPerDay: 0 }, A);
          r = await req('POST', '/api/me/playtime/request', { minutes: 15 }, M); check('Anfrage: ausgeschaltet (0 pro Tag)', r.status === 409);
          await req('PATCH', '/api/children/' + kidRow.id, { requestsPerDay: 5 }, A);
          r = await req('GET', '/api/me/playtime', null, M); check('Anfrage möglich, wenn gesperrt', r.body.playtime.canRequest === true && r.body.playtime.requestsLeft === 5);
          r = await req('POST', '/api/me/playtime/request', { minutes: 20 }, M); check('Anfrage: nur 15 oder 30 Minuten', r.status === 400);
          const wsA = await wsConnect(A); await wsA.wait((m) => m.t === 'hello'); const wsM = await wsConnect(M); await wsM.wait((m) => m.t === 'hello');
          r = await req('POST', '/api/me/playtime/request', { minutes: 15 }, M); const rq1 = r.body.request;
          check('Anfrage gestellt', r.status === 200 && rq1.status === 'open' && rq1.reason === 'window' && rq1.minutes === 15 && r.body.playtime.canRequest === false);
          const nt = await wsA.wait((m) => m.t === 'notify' && m.n.type === 'timereq').catch(() => null); check('Eltern bekommen sofort eine Mitteilung', nt && nt.n.data.id === rq1.id && /Ausnahme/.test(nt.n.text), nt && nt.n.text);
          r = await req('POST', '/api/me/playtime/request', { minutes: 30 }, M); check('Anfrage: nur eine offene', r.status === 409);
          r = await req('GET', '/api/time-requests', null, J); check('Anfragen: Fremde sehen keine', r.status === 200 && r.body.requests.length === 0);
          r = await req('POST', '/api/time-requests/' + rq1.id, { decision: 'approve', minutes: 30 }, J); check('Anfragen: Fremde können nicht entscheiden', r.status === 404);
          r = await req('GET', '/api/time-requests', null, M); check('Anfragen-Liste nicht für Kinder', r.status === 403);
          r = await req('GET', '/api/time-requests', null, A); check('Anfragen: Liste mit offener Anfrage oben', r.status === 200 && r.body.requests[0].id === rq1.id && r.body.requests[0].childDisplay === kidRow.display);
          r = await req('POST', '/api/time-requests/' + rq1.id, { decision: 'deny' }, A); check('Anfrage ablehnen', r.status === 200 && r.body.request.status === 'denied' && r.body.request.by === 'Alex');
          const ans = await wsM.wait((m) => m.t === 'timereq' && m.request.status === 'denied').catch(() => null); check('Kind erfährt die Antwort live', !!ans);
          r = await req('POST', '/api/time-requests/' + rq1.id, { decision: 'approve', minutes: 30 }, A); check('Anfrage: schon erledigt', r.status === 409 && /Schon erledigt von Alex/.test(r.body.error));
          r = await req('POST', '/api/me/playtime/request', { minutes: 30 }, M); const rq2 = r.body.request;
          r = await req('DELETE', '/api/me/playtime/request', null, M); check('Anfrage zurückziehen', r.status === 200 && r.body.playtime.request.status === 'withdrawn' && r.body.playtime.requestsLeft === 4);
          r = await req('POST', '/api/time-requests/' + rq2.id, { decision: 'approve', minutes: 30 }, A); check('Zurückgezogene Anfrage nicht mehr entscheidbar', r.status === 409);
          r = await req('POST', '/api/me/playtime/request', { minutes: 30 }, M); const rq3 = r.body.request;
          r = await req('POST', '/api/time-requests/' + rq3.id, { decision: 'approve', minutes: 45 }, A); check('Erlauben: nur 15, 30 oder 60 Minuten', r.status === 400);
          r = await req('POST', '/api/time-requests/' + rq3.id, { decision: 'approve', minutes: 30 }, A); check('Anfrage erlauben', r.status === 200 && r.body.request.status === 'approved' && r.body.request.grantedMin === 30);
          r = await req('GET', '/api/me/playtime', null, M); check('Nach dem Ja darf das Kind 30 Minuten außerhalb des Zeitfensters spielen', r.body.playtime.allowed === true && r.body.playtime.remainingMin >= 29 && r.body.playtime.remainingMin <= 30, JSON.stringify(r.body.playtime).slice(0, 200));
          r = await raw('GET', '/api/library/' + gid + '/data', null, M); check('Nach dem Ja wieder Spieldaten', r.status === 200);
          r = await req('POST', '/api/me/playtime/request', { minutes: 15 }, M); check('Anfrage nicht nötig, solange gespielt werden darf', r.status === 409);
          r = await req('GET', '/api/notifications', null, M); check('Kind bekommt die Antwort als Mitteilung', r.body.notifications.some((n) => n.type === 'timereq-answer' && /ja gesagt: 30 Minuten/.test(n.text)));
          r = await req('GET', '/api/admin/audit', null, A); check('Anfragen im Protokoll', r.body.audit.some((x) => x.action === 'spielzeit-anfrage-erlaubt') && r.body.audit.some((x) => x.action === 'spielzeit-anfrage-abgelehnt'));
          wsA.close(); wsM.close();
        } }
      // Profilwahl am Fernseher (10.3)
      { const aid = (await req('GET', '/api/session', null, A)).body.user.id, jid = (await req('GET', '/api/session', null, J)).body.user.id, both = (a, b) => a + '; ' + b;
        r = await req('PUT', '/api/me/tv-pin', { pin: '12a4', currentPassword: 'sehrgeheim1' }, A); check('Fernseher-PIN: nur 4 Ziffern', r.status === 400);
        r = await req('PUT', '/api/me/tv-pin', { pin: '4711', currentPassword: 'falsch' }, A); check('Fernseher-PIN: nur mit aktuellem Passwort', r.status === 403);
        r = await req('PUT', '/api/me/tv-pin', { pin: '4711', currentPassword: 'sehrgeheim1' }, A); check('Fernseher-PIN setzen', r.status === 200 && r.body.hasTvPin === true);
        r = await req('PUT', '/api/me/tv-pin', { pin: '1234' }, M); check('Fernseher-PIN nicht für Kinder', r.status === 403);
        r = await req('GET', '/api/tv/candidates', null, J); check('Fernseher: Mitglied darf nur sich selbst wählen', r.body.candidates.length === 1 && r.body.candidates[0].self);
        r = await req('POST', '/api/tv/devices', { name: 'X', profiles: [kidRow.id] }, J); check('Fernseher: fremdes Kind nicht wählbar', r.status === 400);
        r = await req('POST', '/api/tv/devices', { name: 'Wohnzimmer', profiles: [kidRow.id, aid, jid] }, A); const TV = r.cookie;
        check('Fernseher einrichten setzt Geräte-Cookie', r.status === 200 && /^rh_tv=[A-Za-z0-9_-]{40,}$/.test(TV || '') && r.body.device.current === true, TV);
        r = await req('GET', '/api/tv/profiles', null, null); check('Profilwahl ohne Geräte-Cookie gesperrt', r.status === 404);
        r = await req('GET', '/api/tv/profiles', null, TV); const pv = r.body.profiles || [];
        check('Profilwahl: Kind ohne PIN, Erwachsene nur mit PIN', r.status === 200 && r.body.device.name === 'Wohnzimmer' && pv.length === 2 && pv.find((x) => x.id === kidRow.id).needsPin === false && pv.find((x) => x.id === aid).needsPin === true && !pv.some((x) => x.id === jid), JSON.stringify(pv.map((x) => x.display)));
        r = await req('GET', '/api/session', null, TV); check('Sitzung nennt den Fernseher', r.body.user === null && r.body.tv && r.body.tv.name === 'Wohnzimmer');
        r = await req('POST', '/api/tv/login', { user: kidRow.id }, TV); const TVM = both(TV, r.cookie);
        check('Kind startet am Fernseher ohne Passwort', r.status === 200 && r.body.user.id === kidRow.id);
        r = await req('GET', '/api/session', null, TVM); check('Sitzung vom Fernseher gekennzeichnet', r.body.user.id === kidRow.id && r.body.via === 'tv');
        r = await req('POST', '/api/tv/login', { user: jid }, TV); check('Erwachsene ohne PIN nicht wählbar', r.status === 404);
        r = await req('POST', '/api/tv/login', { user: aid, pin: '0000' }, TV); check('Falsche PIN abgelehnt', r.status === 403 && /noch 4 Versuche/.test(r.body.error), r.body.error);
        r = await req('POST', '/api/tv/login', { user: aid, pin: '4711' }, TV); const TVA = both(TV, r.cookie); check('Erwachsene mit Fernseher-PIN', r.status === 200 && r.body.user.id === aid);
        r = await req('GET', '/api/admin/users', null, TVA); check('Keine Administration über den Fernseher', r.status === 403 && /Fernseher/.test(r.body.error));
        r = await req('POST', '/api/tv/devices', { name: 'Neu', profiles: [aid] }, TVA); check('Fernseher lassen sich nicht vom Fernseher aus ändern', r.status === 403);
        r = await req('PUT', '/api/me/tv-pin', { pin: '1111', currentPassword: 'sehrgeheim1' }, TVA); check('PIN lässt sich nicht am Fernseher ändern', r.status === 403);
        r = await req('GET', '/api/admin/users', null, A); check('Mit Passwort-Anmeldung bleibt die Administration', r.status === 200);
        const dev = (await req('GET', '/api/tv/devices', null, A)).body.devices[0];
        r = await req('PATCH', '/api/tv/devices/' + dev.id, { name: 'Fremd' }, J); check('Fremde können den Fernseher nicht ändern', r.status === 404);
        r = await req('PATCH', '/api/tv/devices/' + dev.id, { profiles: [kidRow.id, aid], pinFor: [kidRow.id] }, A); check('PIN für Kind verlangen', r.status === 200 && r.body.device.pinFor[0] === kidRow.id);
        r = await req('POST', '/api/tv/login', { user: kidRow.id }, TV); check('Kind mit verlangter PIN: ohne PIN abgelehnt', r.status === 403);
        r = await req('POST', '/api/tv/login', { user: kidRow.id, pin: '1234' }, TV); check('Kind mit seiner PIN', r.status === 200);
        let last; for (let i = 0; i < 5; i++) last = await req('POST', '/api/tv/login', { user: aid, pin: '999' + i }, TV);
        r = await req('POST', '/api/tv/login', { user: aid, pin: '4711' }, TV); check('Nach 5 falschen PINs 10 Minuten gesperrt', r.status === 429, last.status + '/' + r.status);
        r = await req('DELETE', '/api/tv/devices/' + dev.id, null, A); check('Fernseher entfernen', r.status === 200);
        r = await req('GET', '/api/session', null, TVM); check('Entfernen beendet die Anmeldungen am Fernseher', r.body.user === null && r.body.tv === null);
        r = await req('PUT', '/api/me/tv-pin', { pin: null, currentPassword: 'sehrgeheim1' }, A); check('Fernseher-PIN entfernen', r.status === 200 && r.body.hasTvPin === false); }
      r = await req('PATCH', '/api/children/' + kidRow.id, { windowFrom: '', windowTo: '', limitMin: 0 }, A); check('Grenzen wieder entfernen', r.status === 200 && r.body.child.windowFrom === null && r.body.child.limitMin === 0);
      r = await raw('GET', '/api/library/' + gid + '/data', null, M); check('Danach wieder Spieldaten', r.status === 200); }
    // Tastenbelegung pro Person
    { const ctl = { 0: { 0: { value: 'x', value2: 'BUTTON_2' }, 8: { value: 88, value2: 'BUTTON_1' } }, 1: {} };
      r = await req('PUT', '/api/me/controls/snes9x', { controls: ctl }, J); check('Tastenbelegung speichern', r.status === 200);
      r = await req('GET', '/api/me/controls/snes9x', null, J); check('Tastenbelegung lesen', r.body.controls && r.body.controls['0']['8'].value === 88);
      r = await req('GET', '/api/me/controls/snes9x', null, M); check('Belegung gilt nur für die eigene Person', r.body.controls === null);
      r = await req('GET', '/api/me/controls', null, J); check('Liste der eigenen Belegungen', r.body.controls.length === 1 && r.body.controls[0].core === 'snes9x');
      r = await req('PUT', '/api/me/controls/snes9x', { controls: { 0: { 0: { value: 'x', evil: '<script>' } } } }, J); check('Unbekannte Felder in der Belegung abgelehnt', r.status === 400);
      r = await req('PUT', '/api/me/controls/snes9x', { controls: { 7: {} } }, J); check('Spieler außerhalb 1–4 abgelehnt', r.status === 400);
      r = await req('PUT', '/api/me/controls/..%2Fx', { controls: ctl }, J); check('Ungültiger Kernname abgelehnt', r.status === 400 || r.status === 404);
      r = await req('PUT', '/api/me/controls/snes9x', { controls: { 0: { 0: { value: 'k'.repeat(20000) } } } }, J);
      check('Zu große Belegung abgelehnt', r.status === 413);
      r = await req('DELETE', '/api/me/controls/snes9x', null, J); r = await req('GET', '/api/me/controls', null, J); check('Belegung zurücksetzen', r.body.controls.length === 0); }
    // Speicherplatz und Aufräumen (9.7)
    { for (const sl of ['auto', '1', '2', '3']) { await req('PUT', '/api/saves/speichertest/' + sl, { state: 'x'.repeat(500) + sl }, A); await sleep(15); }
      r = await req('GET', '/api/admin/storage', null, J); check('Speicherplatz nur für Admins', r.status === 403);
      r = await req('GET', '/api/admin/health', null, J); check('Zustand nur für Admins', r.status === 403);
      r = await req('GET', '/api/admin/health', null, A); const hk = r.body.checks || [];
      check('Zustand: Server, Platte, Sicherung, Emulator, Spielstände', r.status === 200 && r.body.version && ['server', 'disk', 'backup', 'emu', 'saves'].every((k) => hk.some((c) => c.key === k)), JSON.stringify(hk).slice(0, 300));
      check('Zustand: fehlender Emulator ist ein Hinweis', hk.find((c) => c.key === 'emu').level === 'warn' && r.body.status !== 'ok');
      r = await req('GET', '/api/portal/health', null, A); check('Portal-Zustand nicht mit Sitzung abrufbar', r.status === 401);
      r = await req('GET', '/api/admin/storage', null, A); const row = r.body.rows && r.body.rows.find((x) => x.game === 'speichertest');
      check('Speicherplatz: Summen und Zeile je Person und Spiel', r.status === 200 && r.body.totals.saves > 0 && typeof r.body.totals.library === 'number' && row && row.count === 4 && row.old === 2 && row.user === 'Alex', JSON.stringify(row));
      r = await req('POST', '/api/admin/storage/prune', { uid: row.uid, game: 'speichertest', dryRun: true }, A); check('Aufräumen: Trockenlauf zählt nur', r.status === 200 && r.body.count === 2 && r.body.dryRun === true && (await req('GET', '/api/saves/speichertest', null, A)).body.saves.length === 4);
      r = await req('POST', '/api/admin/storage/prune', { uid: row.uid, game: 'speichertest' }, A); const left = (await req('GET', '/api/saves/speichertest', null, A)).body.saves.map((x) => x.slot).sort().join(',');
      check('Alte löschen: automatischer und neuester manueller Platz bleiben', r.status === 200 && r.body.count === 2 && left === '3,auto', left);
      check('Gelöschte Spielstände liegen im Papierkorb', fs.existsSync(path.join(DATA, 'data', 'saves-papierkorb')) && fs.readdirSync(path.join(DATA, 'data', 'saves-papierkorb')).length === 1);
      r = await req('POST', '/api/admin/storage/prune', { olderThanDays: 365, dryRun: true }, A); check('Älter als 1 Jahr: nichts Frisches betroffen', r.status === 200 && r.body.count === 0);
      r = await req('POST', '/api/admin/storage/prune', { olderThanDays: 7 }, A); check('Ungültiger Zeitraum abgelehnt', r.status === 400);
      r = await req('GET', '/api/admin/storage', null, A); check('Speicherplatz: Verlauf als eigene Summe', r.body.totals.history > 0);
      r = await req('POST', '/api/admin/storage/prune', { historyOlderThanDays: 7, dryRun: true }, A); check('Verlauf älter als 7 Tage: nichts Frisches betroffen', r.status === 200 && r.body.count === 0);
      r = await req('POST', '/api/admin/storage/prune', { historyOlderThanDays: 3 }, A); check('Verlauf: ungültiger Zeitraum abgelehnt', r.status === 400);
      r = await req('POST', '/api/admin/storage/prune', { uid: '../x', game: 'speichertest' }, A); check('Ungültiges Konto abgelehnt', r.status === 400);
      for (const sl of ['3', 'auto']) await req('DELETE', '/api/saves/speichertest/' + sl, null, A); }
    // Hinweis auf neue Versionen
    { r = await req('GET', '/api/admin/update', null, A); check('Versionsprüfung: Standard aus, noch nicht geprüft', r.status === 200 && r.body.auto === false && r.body.info === null && fakeGh.hits === 0);
      r = await req('POST', '/api/admin/update-check', null, J); check('Versionsprüfung nur für Admins', r.status === 403 && fakeGh.hits === 0);
      fakeGh.body = { tag_name: 'v99.1.0', published_at: '2027-01-10T12:00:00Z', html_url: 'https://github.com/sebastianripperda/retrohub/releases/tag/v99.1.0', body: '### Neu\r\n- ' + 'x'.repeat(6000) };
      r = await req('POST', '/api/admin/update-check', null, A);
      check('Neuere Version erkannt', r.status === 200 && r.body.info.latest === '99.1.0' && r.body.info.newer === true && r.body.info.url.endsWith('/v99.1.0') && r.body.info.notes.length === 4000 && !r.body.info.notes.includes(String.fromCharCode(13)), JSON.stringify(r.body).slice(0, 160));
      check('Anfrage nennt nur RetroHub und Version', /^RetroHub\/\d+\.\d+\.\d+$/.test(fakeGh.ua), fakeGh.ua);
      r = await req('POST', '/api/admin/update-check', null, A); check('Zu schnelles erneutes Prüfen gebremst', r.status === 429);
      r = await req('GET', '/api/admin/update', null, A); check('Ergebnis bleibt gespeichert', r.body.info.latest === '99.1.0' && !!r.body.info.checkedAt);
      r = await req('PUT', '/api/admin/update', { auto: 'ja' }, A); check('Ungültige Einstellung abgelehnt', r.status === 400);
      r = await req('PUT', '/api/admin/update', { auto: true }, A); check('Wöchentliche Prüfung einschaltbar', r.status === 200 && r.body.auto === true);
      r = await req('PUT', '/api/admin/update', { auto: false }, A); check('Wöchentliche Prüfung ausschaltbar', r.body.auto === false); }
    // Aktualisierung aus der Oberfläche (9.8)
    { const up = (buf, who) => raw('POST', '/api/admin/system-update/upload', buf, who || A);
      r = await req('GET', '/api/admin/system-update', null, A); check('Update aus der Oberfläche: eingerichtet, Schlüssel bekannt', r.status === 200 && r.body.configured === true && /^([0-9A-F]{2}:){7}[0-9A-F]{2}$/.test(r.body.fingerprint) && r.body.pending === null && r.body.previous === null, JSON.stringify(r.body).slice(0, 200));
      r = await req('GET', '/api/admin/system-update', null, J); check('Update-Bereich nur für Admins', r.status === 403);
      r = await up(rhpkg('99.0.0'), J); check('Paket hochladen nur für Admins', r.status === 403);
      r = await up(rhpkg('99.0.0', { key: OTHERKEY })); check('Fremd signiertes Paket abgelehnt', r.status === 200 && r.body.ok === false && r.body.checks.some((c) => c.title === 'Signatur ungültig') && !fs.existsSync(path.join(DATA, 'updates', 'incoming.rhpkg')));
      r = await up(rhpkg('1.0.0')); check('Ältere Version abgelehnt', r.body.ok === false && r.body.checks.some((c) => /älter als/.test(c.title)));
      r = await up(rhpkg('99.0.0', { installer: true })); check('Paket, das den Installer braucht, abgelehnt', r.body.ok === false && r.body.checks.some((c) => c.title === 'Braucht den Installer'));
      r = await up(rhpkg('99.0.0', { badJs: true })); check('Paket mit kaputtem server.js abgelehnt', r.body.ok === false && r.body.checks.some((c) => c.title === 'Server startet nicht'));
      r = await up(rhpkg('99.0.0', { evil: true })); check('Paket mit Pfad außerhalb abgelehnt', r.body.ok === false && r.body.checks.some((c) => c.title === 'Paket beschädigt'));
      r = await up(Buffer.from('kein paket')); check('Keine Paketdatei abgelehnt', r.body.ok === false);
      r = await up(rhpkg('99.0.0')); check('Gültiges Paket geprüft und abgelegt', r.status === 200 && r.body.ok === true && r.body.manifest.version === '99.0.0' && r.body.state.pending.version === '99.0.0' && fs.existsSync(path.join(DATA, 'updates', 'incoming.rhpkg')), JSON.stringify(r.body.checks));
      r = await req('POST', '/api/admin/system-update/download', {}, A); check('Paket der gemeldeten Version von GitHub laden (mit Weiterleitung)', r.status === 200 && r.body.ok === true && r.body.manifest.version === '99.1.0' && r.body.manifest.source === 'GitHub', JSON.stringify(r.body).slice(0, 200));
      r = await req('POST', '/api/admin/system-update/apply', { action: 'rollback' }, A); check('Zurück ohne gesicherte Version abgelehnt', r.status === 409);
      r = await req('POST', '/api/admin/system-update/apply', { action: 'update' }, A); const rq = JSON.parse(fs.readFileSync(path.join(DATA, 'updates', 'request'), 'utf8'));
      check('Einspielen legt nur den Auftrag für root ab', r.status === 200 && r.body.queued === true && rq.action === 'update' && rq.by === 'admin');
      r = await req('POST', '/api/admin/system-update/apply', { action: 'update' }, A); check('Kein zweiter Auftrag, solange einer wartet', r.status === 409);
      fs.unlinkSync(path.join(DATA, 'updates', 'request')); fs.rmSync(path.join(DATA, 'updates', 'incoming.rhpkg'), { force: true }); }
    // Ersatz-Kerne
    r = await req('GET', '/api/systems', null, J);
    { const sy = (k) => r.body.systems.find((s) => s.key === k);
      check('Ersatz-Kerne: NDS, N64, Sega', sy('nds').altCore === 'desmume2015' && sy('n64').altCore === 'parallel_n64' && sy('segaMD').altCore === 'picodrive' && sy('nes').altCore === null && sy('nds').altReady === false); }
    { const em = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'games', 'sources.json'), 'utf8')).emulators;
      check('Ersatz-Kerne mit Prüfsumme hinterlegt', ['desmume2015', 'parallel_n64', 'picodrive'].every((c) => em.some((e) => e.core === c && /^[0-9a-f]{64}$/.test(e.sha256)))); }
    // Portal-Übersicht
    await req('POST', '/api/me/progress', { game: 'g' + gid, seconds: 5 }, J);
    r = await req('GET', '/api/portal/summary', null, J);
    check('Portal-Übersicht: Version, Spiele, zuletzt gespielt', r.status === 200 && r.body.status === 'ok' && typeof r.body.games === 'number' && r.body.lastPlayed[0] && r.body.lastPlayed[0].id === gid && r.body.lastPlayed[0].play === '/#play/' + gid && r.body.playtimeToday === null, JSON.stringify(r.body.lastPlayed));
    r = await req('GET', '/api/portal/summary'); check('Portal-Übersicht nur angemeldet', r.status === 401);
    r = await req('GET', '/api/portal/summary', null, null, { Authorization: 'Bearer ' + 'y'.repeat(43), 'X-Portal-User': 'admin' }); check('Ohne eingerichteten Portal-Schlüssel (eigenständig) bleibt Bearer wirkungslos', r.status === 401);
    r = await req('GET', '/api/portal/summary', null, M); check('Portal-Übersicht für Kinder mit Spielzeit', r.status === 200 && r.body.playtimeToday && typeof r.body.playtimeToday.allowed === 'boolean');
    // Admin
    r = await req('GET', '/api/admin/system', null, A); check('Admin: Systemstatus', r.body.users === 3 && typeof r.body.memory.rss === 'number');
    r = await req('GET', '/api/admin/backup', null, A); check('Admin: Backup-Download ohne Sitzungen', r.body.kind === 'server-backup' && Object.keys(r.body.data.sessions).length === 0 && Object.keys(r.body.data.users).length === 3);
    check('Backup enthält Spielstände (JSON und binär)', Array.isArray(r.body.saves) && r.body.saves.length === 3 && r.body.saves.some((x) => x.kind === 'bin'), (r.body.saves || []).length + ' Spielstände');
    const backup = r.body;
    r = await req('PATCH', '/api/admin/users/' + jid, { disabled: true }, A); r = await req('GET', '/api/me/data', null, J); check('Sperren beendet Sitzungen sofort', r.status === 401);
    r = await req('PATCH', '/api/admin/users/' + aid, { role: 'user' }, A); check('Letzter Admin kann nicht herabgestuft werden', r.status === 409);
    { const ga = await req('POST', '/api/admin/users', { name: 'altadmin', password: 'passwort12', role: 'admin' }, A); const gid2 = ga.body.user.id;
      await req('PATCH', '/api/admin/users/' + gid2, { disabled: true }, A);
      r = await req('PATCH', '/api/admin/users/' + gid2, { role: 'user' }, A); check('Gesperrter Admin lässt sich herabstufen (ein aktiver Admin bleibt)', r.status === 200, r.status);
      await req('PATCH', '/api/admin/users/' + gid2, { role: 'admin' }, A);
      r = await req('DELETE', '/api/admin/users/' + gid2, null, A); check('Gesperrter Admin lässt sich löschen (ein aktiver Admin bleibt)', r.status === 200, r.status); }
    r = await req('POST', '/api/register', { name: 'nachher', password: 'passwort12' });
    r = await req('POST', '/api/admin/restore', backup, A); check('Restore stellt Stand wieder her, Sicherung davor', r.status === 200 && r.body.users === 3 && /vor-restore/.test(r.body.backupBefore));
    { let bb = {}; try { bb = JSON.parse(fs.readFileSync(path.join(DATA, 'data', 'backups', r.body.backupBefore), 'utf8')); } catch (e) { /* fehlt */ }
      check('Server-Sicherung vor Restore enthält Spielstände', Array.isArray(bb.saves) && bb.saves.length === 3 && bb.saves.some((x) => x.kind === 'bin'), (bb.saves || []).length + ' Spielstände'); }
    r = await req('GET', '/api/admin/users', null, A); check('Nach Restore: Sitzungen gelöscht (neu anmelden)', r.status === 401);
    r = await req('POST', '/api/login', { name: 'admin', password: 'sehrgeheim1' }); const A2 = r.cookie;
    r = await req('POST', '/api/login', { name: 'jonas', password: 'passwort12' }); r = await req('GET', '/api/saves/g' + romId + '/1', null, r.cookie);
    check('Nach Restore: Spielstände wiederhergestellt', r.status === 200 && JSON.stringify(r.body.state) === JSON.stringify(saveSt));
    r = await req('GET', '/api/admin/users', null, A2); check('Nach Restore: Konten wie im Backup', r.body.users.length === 3 && !r.body.users.some((u) => u.name === 'nachher') && r.body.users.find((u) => u.name === 'jonas').disabled === false);
    r = await req('POST', '/api/admin/restore', { app: 'RetroHub', kind: 'server-backup', data: { users: {}, friendships: [] } }, A2); check('Restore ohne Admin abgelehnt', r.status === 400);
    r = await req('GET', '/api/admin/audit', null, A2); check('Audit-Protokoll', r.body.audit.some((a) => a.action === 'restore'));
    r = await req('GET', '/api/admin/users', null, A2); const mid = r.body.users.find((x) => x.name === 'mia').id;
    r = await req('DELETE', '/api/admin/users/' + mid, null, A2); check('Konto löschen entfernt Spielstände', r.status === 200 && !fs.existsSync(path.join(DATA, 'data', 'saves', mid)));
    // Brute-Force-Schutz
    // ---------- 9.1: Vollständige Sicherung (TAR) und Wiederherstellung ----------
    await req('POST', '/api/children', { name: 'lea', password: '1234', display: 'Lea' }, A2); const M2 = (await req('POST', '/api/login', { name: 'lea', password: '1234' })).cookie;
    r = await raw('GET', '/api/admin/backup/full', null, M2); check('Vollsicherung nur für Admins', r.status === 403, r.status);
    const full = await raw('GET', '/api/admin/backup/full', null, A2); const tarf = path.join(DATA, 'voll.tar'); fs.writeFileSync(tarf, full.buf);
    let tlist = []; try { tlist = require('child_process').execFileSync('tar', ['-tf', tarf]).toString().trim().split('\n'); } catch (e) { tlist = []; }
    const libBefore = (await req('GET', '/api/library', null, A2)).body.games.map((g) => g.id).sort().join();
    unixCheck('Vollsicherung ist ein gültiges TAR (mit tar lesbar)', full.status === 200 && tlist.includes('retrohub-backup.json'), tlist.length + ' Einträge');
    unixCheck('Vollsicherung enthält Spieldateien, Cover und BIOS (lange Namen per PAX)', tlist.some((n) => /^library\/[0-9a-f]{16}-/.test(n)) && tlist.some((n) => n.startsWith('library/covers/')) && tlist.includes('bios/lynx.bin') && !tlist.some((n) => n.includes('import')), tlist.filter((n) => n.startsWith('library/')).length + ' Spieldateien');
    // Zustand verändern, dann zurückspielen
    const someGame = (await req('GET', '/api/library', null, A2)).body.games[0]; await req('DELETE', '/api/admin/library/' + someGame.id, null, A2); await raw('DELETE', '/api/admin/bios/lynx', null, A2);
    r = await raw('POST', '/api/admin/restore/full', full.buf, A2); unixCheck('Vollständige Wiederherstellung', r.status === 200 && r.body.files === tlist.length, JSON.stringify(r.body).slice(0, 120));
    const A3 = (await req('POST', '/api/login', { name: 'admin', password: 'sehrgeheim1' })).cookie;
    r = await req('GET', '/api/library', null, A3); check('Nach Vollrestore: Bibliothek wie vorher', r.body.games.map((g) => g.id).sort().join() === libBefore);
    r = await raw('GET', '/api/library/' + someGame.id + '/data', null, A3); check('Nach Vollrestore: gelöschte Spieldatei wieder da', r.status === 200);
    r = await raw('GET', '/api/bios/lynx', null, A3); check('Nach Vollrestore: BIOS wieder da', r.status === 200);
    // Manipuliertes Archiv mit Pfad außerhalb
    const hdr = (name, size) => { const h = Buffer.alloc(512); h.write(name, 0); h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116); h.write(size.toString(8).padStart(11, '0') + '\0', 124); h.write('00000000000\0', 136); h.write('        ', 148); h.write('0', 156); h.write('ustar\0', 257); h.write('00', 263); let s2 = 0; for (const x of h) s2 += x; h.write(s2.toString(8).padStart(6, '0') + '\0 ', 148); return h; };
    const evil = Buffer.concat([hdr('../../evil.txt', 4), Buffer.from('boom'), Buffer.alloc(508), Buffer.alloc(1024)]);
    r = await raw('POST', '/api/admin/restore/full', evil, A3); check('Archiv mit Pfad außerhalb abgelehnt', r.status === 400 && /Unerlaubter Pfad/.test(r.body.error) && !fs.existsSync(path.join(DATA, '..', 'evil.txt')), r.body && r.body.error);
    const nojson = Buffer.concat([hdr('library/x.bin', 4), Buffer.from('abcd'), Buffer.alloc(508), Buffer.alloc(1024)]);
    r = await raw('POST', '/api/admin/restore/full', nojson, A3); check('Archiv ohne Datendatei abgelehnt, Bestand unverändert', r.status === 400 && (await req('GET', '/api/library', null, A3)).body.games.length === libBefore.split(',').length);
    r = await raw('POST', '/api/admin/restore/full', Buffer.from('kein tar'), A3); check('Kaputtes Archiv abgelehnt', r.status === 400);
    check('Keine Reste temporärer Wiederherstellungen', !fs.readdirSync(DATA).some((f) => f.startsWith('.restore-')));
    { const kids = (await req('GET', '/api/children', null, A3)).body.children; const lea = kids.find((x) => x.name === 'lea'); if (lea) await req('DELETE', '/api/admin/users/' + lea.id, null, A3); }
    let okCount = 0; for (let i = 0; i < 15; i++) { const x = await req('POST', '/api/login', { name: 'admin', password: 'sehrgeheim1' }); if (x.status === 200) okCount++; }
    check('Erfolgreiche Anmeldungen werden nicht gesperrt (15 in Folge)', okCount === 15, okCount + '/15');
    let last; for (let i = 0; i < 12; i++) last = await req('POST', '/api/login', { name: 'admin', password: 'falsch' + i });
    check('Fehlgeschlagene Anmeldeversuche begrenzt (ab dem 11.)', last.status === 429);
    r = await req('POST', '/api/login', { name: 'admin', password: 'sehrgeheim1' }); check('Gesperrt auch mit richtigem Passwort während der Sperre', r.status === 429);
    r = await req('GET', '/api/session', null, null, { 'Remote-User': 'admin' });
    check('Ohne RETROHUB_REMOTE_USER wird Remote-User ignoriert', r.body.user === null && r.body.portal === null && !r.cookie);
    // Persistenz über Neustart
    srv.kill('SIGTERM'); await sleep(500);
    const db = JSON.parse(fs.readFileSync(path.join(DATA, 'data', 'db.json'), 'utf8')); check('Daten nach Beenden auf Platte', Object.keys(db.users).length === 2);
    const mode = (fs.statSync(path.join(DATA, 'data', 'db.json')).mode & 0o777).toString(8); unixCheck('db.json nur für Dienstkonto lesbar', mode === '600', mode);
    [wa, wj].forEach((w) => w.close());
  } catch (e) { check('Unerwarteter Fehler', false, e.stack); console.log(srvLog.slice(-2000)); }
  finally { try { srv.kill('SIGTERM'); } catch (e) { /* schon beendet */ } }
  await portalTests();
  { fs.writeFileSync(path.join(os.tmpdir(), 'rh-api-results.json'), JSON.stringify(results, null, 1)); }
  console.log('\nERGEBNIS: ' + (results.length - failed - skipped) + ' bestanden, ' + failed + ' fehlgeschlagen' + (skipped ? ', ' + skipped + ' übersprungen (nur unter Linux)' : ''));
  process.exit(failed ? 1 : 0);
})();
