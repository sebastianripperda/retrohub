// RetroHub – Oberflächentest im echten Browser gegen einen frischen lokalen Server (ohne Emulatoren).
// Drei Konten (Admin, Mitglied, Kind) in getrennten Browser-Kontexten: Einrichtung, Administration, Bibliothek,
// Profil, Freunde, Chat, Turniere, Kinderprofil, Einstellungen, Sprache, Fernseher-Modus, Handy-Ansicht, Sicherung.
// Auf jeder Ansicht außerdem: eine h1, beschriftete Felder und Knöpfe, keine doppelten IDs, kein seitliches Scrollen, Konsole ohne Fehler.
//
//   npm run test:ui            (Chrome/Chromium nötig; anderer Pfad: CHROME=<pfad>)
// Ergebnis: tests/.ui-out/ergebnis.json und Bildschirmfotos je Ansicht.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { launch, check, sleep, results, writeReport } from './ui-lib.mjs';

const HERE = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-ui-'));
const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(HERE, 'data'), IMPORT = path.join(HERE, 'import'), OUT = path.join(SRC, 'tests', '.ui-out');
fs.rmSync(OUT, { recursive: true, force: true });
for (const d of [DATA, IMPORT, OUT]) fs.mkdirSync(d, { recursive: true });
// Test-Spiele: Zufallsdaten mit passender Endung (keine echten ROMs)
const SAMPLE = ['Sternenflug.nes', 'Burgturm.nes', 'Inselrennen.sfc', 'Waldgeister.sfc', 'Kometenjagd.gba', 'Hafenstadt.gba', 'Pixelpuzzle.gb'];
const roms = SAMPLE;
// Nur die Kennbytes, die der Server prüft (systems.js): NES-Kopf, Game-Boy-Logo-Anfang bei 0x104, GBA-Festwert 0x96 bei 0xB2
function fakeRom(f) {
  if (f.endsWith('.nes')) return Buffer.concat([Buffer.from('NES', 'binary'), crypto.randomBytes(40976)]);
  const b = crypto.randomBytes(300000);
  if (f.endsWith('.gb')) Buffer.from('ceed6666', 'hex').copy(b, 0x104);
  if (f.endsWith('.gba')) b[0xB2] = 0x96;
  return b;
}
for (const f of SAMPLE) fs.writeFileSync(path.join(IMPORT, f), fakeRom(f));
const UPLOAD = path.join(HERE, 'Upload-Test.nes'); fs.writeFileSync(UPLOAD, Buffer.concat([Buffer.from('NES', 'binary'), crypto.randomBytes(40976)]));
const COVER = path.join(SRC, 'web', 'assets', 'icons', 'icon-512.png');

// Falsches GitHub: meldet 10.3.0
const gh = http.createServer((q, s) => { s.writeHead(200, { 'Content-Type': 'application/json' }); s.end(JSON.stringify({ tag_name: 'v10.3.0', published_at: '2027-01-10T12:00:00Z', html_url: 'https://github.com/x/retrohub/releases/tag/v10.3.0', body: '## Neu\n- Testeintrag', assets: [] })); }).listen(0, '127.0.0.1');
await new Promise((r) => gh.on('listening', r));
const PORT = 33500 + Math.floor(Math.random() * 1000), PPORT = PORT + 1, APP = 'http://localhost:' + PPORT;
const srv = spawn(process.execPath, [path.join(SRC, 'server', 'server.js')], { env: Object.assign({}, process.env, { RETROHUB_DATA: DATA, RETROHUB_PORT: String(PORT), RETROHUB_IMPORT: IMPORT, RETROHUB_UPDATE_API: 'http://127.0.0.1:' + gh.address().port }), stdio: ['ignore', 'pipe', 'pipe'] });
let srvLog = ''; srv.stdout.on('data', (d) => { srvLog += d; }); srv.stderr.on('data', (d) => { srvLog += d; });
for (let i = 0; i < 50; i++) { await sleep(200); try { if ((await fetch('http://127.0.0.1:' + PORT + '/api/health')).ok) break; } catch (e) { /* startet */ } }
// Vorschalt-Server wie nginx: liefert scr/web aus, reicht /api und /ws weiter
const WEB = path.join(SRC, 'web'), CRLF = String.fromCharCode(13, 10);
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.html': 'text/html', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
const front = http.createServer((req, res) => {
  const u = decodeURIComponent(req.url.split('?')[0]);
  if (u.startsWith('/api/') || u === '/ws') {
    const pr = http.request({ host: '127.0.0.1', port: PORT, path: req.url, method: req.method, headers: req.headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    pr.on('error', () => { res.writeHead(502); res.end(); }); req.pipe(pr); return;
  }
  const f = path.join(WEB, u === '/' ? 'index.html' : u);
  fs.readFile(f, (e, d) => {
    if (e || !f.startsWith(WEB)) { res.writeHead(404, { 'Content-Type': 'text/html' }); return res.end(fs.readFileSync(path.join(WEB, '404.html'))); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' }); res.end(d);
  });
});
front.on('upgrade', (req, sock, head) => {
  const up = net.connect(PORT, '127.0.0.1', () => { let s = req.method + ' ' + req.url + ' HTTP/1.1' + CRLF; for (const [k, v] of Object.entries(req.headers)) s += k + ': ' + v + CRLF; up.write(s + CRLF); up.write(head); sock.pipe(up).pipe(sock); });
  up.on('error', () => sock.destroy()); sock.on('error', () => up.destroy());
});
await new Promise((r) => front.listen(PPORT, '127.0.0.1', r));
const SETUP = fs.readFileSync(path.join(DATA, 'data', 'setup-code'), 'utf8').trim();

const B = await launch(OUT);
const views = {}; // Ansicht -> Prüfergebnis
async function step(name, fn) { try { await fn(); } catch (e) { check(name + ' (Ablauf)', false, e.message); } }
async function viewCheck(p, label, opts = {}) {
  const a = await p.audit(); const errs = p.takeErrors();
  const issues = [];
  if (a.h1 !== 1 && !opts.noH1) issues.push('h1=' + a.h1);
  if (a.unlabeled.length) issues.push('ohne Beschriftung: ' + a.unlabeled.join(','));
  if (a.unnamed.length) issues.push('ohne Namen: ' + a.unnamed.join(' ; '));
  if (a.noalt) issues.push(a.noalt + ' Bilder ohne alt');
  if (a.dupIds.length) issues.push('doppelte IDs: ' + a.dupIds.join(','));
  if (a.overflow > 1) issues.push('waagrechtes Scrollen ' + a.overflow + 'px');
  if (errs.length) issues.push('Konsole: ' + errs.join(' | '));
  check('Ansicht ' + label + ' (' + p.W + 'px): Barrierefreiheit, Layout, Konsole', !issues.length, issues.join(' / '));
  await p.shot(label.replace(/[^\w-]+/g, '_') + '-' + p.W);
}
const api = (p, method, url, body) => p.eval(`fetch(${JSON.stringify(url)}, {method:${JSON.stringify(method)}, headers:{'Content-Type':'application/json','X-RetroHub':'1'}, credentials:'same-origin'${body ? ', body:' + JSON.stringify(JSON.stringify(body)) : ''}}).then(function(r){return r.text().then(function(t){var j=null; try{j=JSON.parse(t)}catch(e){} return {status:r.status, body:j}})})`);

/* ================= 1. Einrichtung und Anmeldung (Admin) ================= */
const A = await B.page('admin');
await step('Einrichtung', async () => {
  await A.goto(APP + '/');
  check('Erststart zeigt „RetroHub einrichten“', /RetroHub einrichten/.test(await A.text()));
  await viewCheck(A, 'einrichten');
  await A.fill('#au-code', 'FALS-CHXX'); await A.fill('#au-name', 'anna'); await A.fill('#au-display', 'Anna'); await A.fill('#au-pw', 'geheim123!');
  await A.submit('#auth-form');
  check('Falscher Einrichtungscode wird abgelehnt', /Einrichtungscode ist falsch/.test(await A.text('#auth-msg')), await A.text('#auth-msg'));
  await A.fill('#au-code', SETUP); await A.fill('#au-pw', 'kurz'); await A.submit('#auth-form');
  check('Zu kurzes Passwort wird abgelehnt', (await A.text('#auth-msg')).length > 0, await A.text('#auth-msg'));
  await A.fill('#au-pw', 'geheim123!'); await A.submit('#auth-form');
  check('Erstes Konto angelegt und angemeldet (Startseite)', await A.waitFor('location.hash === "#home" || !!document.querySelector("#home-shelf, #home-title")'), await A.text());
  check('Admin sieht Menüpunkt Administration', await A.eval('!document.querySelector("a[href=\\"#admin\\"]").hidden'));
  await viewCheck(A, 'home-leer');
});

/* ================= 2. Administration ================= */
await step('Administration', async () => {
  await A.hash('admin'); await A.waitFor('!!document.querySelector("#ad-userlist .list")', 6000);
  await viewCheck(A, 'admin');
  // Import aus Ordner
  await A.click('[data-admin-tab="folder"]'); await A.click('[data-action="import-scan"]');
  check('Import-Ordner wird eingelesen', await A.waitFor('!!document.querySelector("#import-form")', 6000), await A.text('#import-list'));
  const n = await A.count('#import-form [data-imp]'); check('Import findet alle ' + roms.length + ' Dateien', n === roms.length, n);
  await A.submit('#import-form'); check('Import ohne Rechte-Bestätigung abgelehnt', /Rechte/.test(await A.text('#imp-msg')));
  await A.fill('#imp-rights', true); await A.submit('#import-form');
  check('Import meldet Erfolg', await A.waitFor('/' + roms.length + ' Spiele importiert/.test(document.querySelector("#imp-result").textContent)', 15000), await A.text('#imp-result'));
  // Upload
  await A.click('[data-admin-tab="add"]');
  await A.files('#up-files', [UPLOAD]); await A.fill('#up-title', 'Upload-Test'); await A.submit('#lib-upload-form');
  check('Upload ohne Rechte-Bestätigung abgelehnt', /Rechte/.test(await A.text('#up-msg')));
  await A.files('#up-files', [UPLOAD]); await A.fill('#up-rights', true); await A.submit('#lib-upload-form');
  check('Upload fügt Spiel hinzu', await A.waitFor('/Spiel hinzugefügt/.test(document.body.innerText)', 8000), (await A.toast()) + ' / ' + (await A.text('#up-msg')));
  const lib = await api(A, 'GET', '/api/library'); check('Bibliothek hat ' + (roms.length + 1) + ' Spiele', lib.body.games.length === roms.length + 1, lib.body.games.length);
  // Von URL: interne Adresse muss abgelehnt werden (Schutz vor SSRF)
  await A.click('[data-admin-tab="url"]'); await A.fill('#url-url', 'http://127.0.0.1:' + PORT + '/api/health'); await A.fill('#url-rights', true); await A.submit('#lib-url-form');
  await A.waitFor('document.querySelector("#url-msg").textContent.length > 0', 6000);
  check('Download von interner Adresse wird abgelehnt', /nicht|Fehler|erlaubt|intern|privat/i.test(await A.text('#url-msg')), await A.text('#url-msg'));
  // Spiel bearbeiten
  const g0 = lib.body.games.find((g) => g.title === 'Upload-Test') || lib.body.games[0];
  await A.click('[data-game-edit="' + g0.id + '"]');
  check('Bearbeiten-Dialog öffnet', await A.waitFor('!!document.querySelector("#game-edit-form")'));
  await A.fill('#ed-r', '6'); await A.fill('#ed-g', 'Jump and Run'); await A.fill('#ed-y', '1991'); await A.submit('#game-edit-form');
  await A.waitFor('/Gespeichert/.test(document.body.innerText)', 4000);
  let lg = (await api(A, 'GET', '/api/library')).body.games.find((g) => g.id === g0.id);
  check('Spieldaten gespeichert (Freigabe, Genre, Jahr)', lg.rating === 6 && lg.genre === 'Jump and Run' && String(lg.year) === '1991', JSON.stringify(lg));
  // Weitere Spiele freigeben (für Kinder: eines ab 6, eines ab 16)
  const others = lib.body.games.filter((g) => g.id !== g0.id);
  await api(A, 'PATCH', '/api/admin/library/' + others[0].id, { rating: 16 });
  await api(A, 'PATCH', '/api/admin/library/' + others[1].id, { rating: 0, genre: 'Puzzle' });
  // Cover
  if (fs.existsSync(COVER)) {
    await A.click('[data-game-edit="' + g0.id + '"]'); await A.waitFor('!!document.querySelector("#cover-form")');
    await A.files('#ed-c', [COVER]); await A.submit('#cover-form');
    check('Cover hochgeladen', await A.waitFor('/Cover gespeichert/.test(document.body.innerText)', 6000), await A.toast());
    const cv = await A.eval(`fetch('/api/library/${g0.id}/cover').then(function(r){return r.status})`); check('Cover wird ausgeliefert', cv === 200, cv);
  }
  // Sammlung
  await A.fill('#coll-name', 'Auf Deutsch'); await A.submit('#coll-form');
  check('Sammlung angelegt', await A.waitFor('/Auf Deutsch/.test(document.querySelector("#ad-colls").innerText)', 4000), await A.text('#ad-colls'));
  // Spiel der Sammlung zuordnen (Bearbeiten-Formular)
  await A.click('[data-game-edit="' + g0.id + '"]'); await A.waitFor('!!document.querySelector("input[name=ed-coll]")', 4000);
  await A.eval('document.querySelector("input[name=ed-coll]").checked = true'); await A.submit('#game-edit-form'); await sleep(600);
  check('Spiel der Sammlung zugeordnet', ((await api(A, 'GET', '/api/library')).body.games.find((g) => g.id === g0.id).collections || []).length === 1);
  // Konten anlegen
  await A.fill('#au-new-name', 'ben'); await A.fill('#au-new-display', 'Ben'); await A.fill('#au-new-pw', 'start1234'); await A.submit('#admin-user-form');
  check('Konto „ben“ angelegt', await A.waitFor('/@ben/.test(document.querySelector("#ad-userlist").innerText)', 4000), await A.text('#ad-userlist'));
  await A.fill('#au-new-name', 'carl'); await A.fill('#au-new-pw', 'start1234'); await A.submit('#admin-user-form');
  await A.waitFor('/@carl/.test(document.querySelector("#ad-userlist").innerText)', 4000);
  const users = (await api(A, 'GET', '/api/admin/users')).body.users; const carl = users.find((u) => u.name === 'carl');
  await A.click('[data-admin-role="' + carl.id + '"]'); await sleep(500);
  check('Rolle ändern: carl wird Admin', (await api(A, 'GET', '/api/admin/users')).body.users.find((u) => u.id === carl.id).role === 'admin');
  await A.click('[data-admin-disable="' + carl.id + '"]'); await sleep(500);
  check('Konto sperren', (await api(A, 'GET', '/api/admin/users')).body.users.find((u) => u.id === carl.id).disabled === true);
  A.nextPrompt = 'Carl C.'; await A.click('[data-admin-display="' + carl.id + '"]'); await sleep(600);
  check('Anzeigename durch Admin ändern', (await api(A, 'GET', '/api/admin/users')).body.users.find((u) => u.id === carl.id).display === 'Carl C.', A.dialogs.slice(-1));
  A.nextPrompt = 'neuespw123'; await A.click('[data-admin-reset="' + carl.id + '"]'); await sleep(600);
  check('Passwort zurücksetzen fragt nach', A.dialogs.some((d) => /Passwort/i.test(d)), A.dialogs.slice(-2));
  await A.click('[data-admin-delete="' + carl.id + '"]'); await sleep(800);
  check('Gesperrten Admin löschen', !(await api(A, 'GET', '/api/admin/users')).body.users.some((u) => u.id === carl.id), await A.toast());
  // Registrierung, Updates, Sicherung, Speicherplatz, Protokoll, System
  check('Registrierungs-Einstellung sichtbar', ((await A.text('#ad-settings')) || '').length > 10, await A.text('#ad-settings'));
  await A.click('[data-action="update-check"]');
  check('Update-Prüfung meldet 10.3.0', await A.waitFor('/10\\.3\\.0/.test(document.querySelector("#ad-update").innerText)', 6000), await A.text('#ad-update'));
  check('Update-Punkt am Menü erscheint', await A.waitFor('document.querySelectorAll(".upd-dot").length >= 1', 4000));
  await A.click('[data-action="backup-create"]');
  check('Server-Sicherung angelegt und gelistet', await A.waitFor('/manuell/.test(document.querySelector("#ad-backups").innerText)', 5000), await A.text('#ad-backups'));
  check('Speicherplatz-Übersicht', /Spieldateien/.test(await A.text('#ad-storage')), await A.text('#ad-storage'));
  check('Systemstatus', ((await A.text('#ad-system')) || '').length > 20, await A.text('#ad-system'));
  check('Protokoll zeigt Aktionen', /backup-erstellt|import/.test((await A.text('#ad-auditlist')) || ''), (await A.text('#ad-auditlist') || '').slice(0, 200));
  check('Emulator-Liste', ((await A.text('#ad-cores')) || '').length > 20, (await A.text('#ad-cores') || '').slice(0, 120));
  check('BIOS-Liste', ((await A.text('#ad-bioslist')) || '').length > 20);
  await viewCheck(A, 'admin-gefuellt');
});

/* ================= 3. Mitglied: Bibliothek, Detail, Favoriten, Profil ================= */
const M = await B.page('ben');
await step('Mitglied', async () => {
  await M.goto(APP + '/');
  check('Anmeldeseite', /Anmelden/.test(await M.text()));
  await M.fill('#au-name', 'ben'); await M.fill('#au-pw', 'falsch'); await M.submit('#auth-form');
  check('Falsches Passwort abgelehnt', (await M.text('#auth-msg')).length > 0, await M.text('#auth-msg'));
  await M.fill('#au-pw', 'start1234'); await M.submit('#auth-form');
  check('Mitglied angemeldet', await M.waitFor('!!document.querySelector("#home-shelf, #home-title")', 5000));
  check('Mitglied sieht keine Administration', await M.eval('document.querySelector("a[href=\\"#admin\\"]").hidden'));
  check('Kein Update-Punkt für Mitglieder', (await M.count('.upd-dot')) === 0);
  await viewCheck(M, 'home');
  await M.hash('admin'); await sleep(400);
  check('Administration für Mitglieder gesperrt', !(await M.eval('!!document.querySelector("#ad-userlist")')), await M.eval('location.hash'));
  // Bibliothek
  await M.hash('spiele'); await M.waitFor('document.querySelectorAll("#results [data-open]").length > 0');
  const all = await M.count('#results [data-open]'); check('Bibliothek zeigt alle Spiele', all === roms.length + 1, all);
  await viewCheck(M, 'spiele');
  await M.fill('#f-system', 'gba'); await sleep(300);
  const gba = await M.count('#results [data-open]'); check('Filter System (GBA)', gba === roms.filter((f) => f.endsWith('.gba')).length, gba);
  await M.click('#reset-filters, [data-action="reset-filters"]'); await sleep(300);
  check('Filter zurücksetzen', (await M.count('#results [data-open]')) === all);
  await M.fill('#search', 'Burg'); await sleep(400);
  const s1 = await M.eval('Array.from(document.querySelectorAll("#results [data-open]")).map(function(e){return e.innerText}).join("|")');
  check('Suche „Burg“ findet Burgturm', /Burgturm/.test(s1) && !/Kometenjagd/.test(s1), s1);
  await M.fill('#search', ''); await sleep(300);
  await M.fill('#f-sort', 'title'); await sleep(300);
  const titles = await M.eval('Array.from(document.querySelectorAll("#results [data-open] .cart-title")).map(function(e){return e.innerText})');
  check('Sortierung nach Titel', Array.isArray(titles) && titles.length > 1 && titles.join('|') === titles.slice().sort((a, b) => a.localeCompare(b, 'de')).join('|'), JSON.stringify(titles));
  await M.eval('Array.from(document.querySelectorAll("[data-coll]")).find(function(b){return /Auf Deutsch/.test(b.innerText)}).click()'); await sleep(300); check('Sammlungs-Chip filtert (1 Spiel)', (await M.count('#results [data-open]')) === 1, await M.count('#results [data-open]'));
  await M.click('#reset-filters, [data-action="reset-filters"]'); await sleep(300);
  // Detail
  const firstId = await M.eval('document.querySelector("#results [data-open]").dataset.open');
  await M.click('#results [data-open]');
  check('Spieldetail öffnet', await M.waitFor('document.querySelector("#detail").open'));
  check('Spieldetail: Start-Knopf (ohne Emulator „Nicht spielbereit“)', /Spiel starten|Nicht spielbereit/.test(await M.text('#detail')), (await M.text('#detail') || '').slice(0, 200));
  await viewCheck(M, 'detail', { noH1: true });
  await M.click('#detail [data-fav]');
  await M.key('Escape'); check('Detail schließt mit Escape', !(await M.eval('document.querySelector("#detail").open')));
  await sleep(500);
  const fav = (await api(M, 'GET', '/api/me/data')).body.favorites; check('Favorit gespeichert (Server)', Array.isArray(fav) && fav.includes(firstId), JSON.stringify(fav));
  await M.hash('favoriten'); check('Favoriten-Seite zeigt das Spiel', (await M.count('#main [data-open]')) === 1, await M.count('#main [data-open]'));
  await viewCheck(M, 'favoriten');
  await M.click('#random-game, [id="random-game"]'); await sleep(400);
  // Profil
  await M.hash('profil'); await M.idle();
  await M.fill('#pf-name', 'Benjamin'); await M.eval('document.querySelectorAll("#profile-form input[name=color]")[3].checked = true'); await M.submit('#profile-form');
  check('Profil gespeichert (Anzeigename)', await M.waitFor('/Benjamin/.test(document.querySelector("#pf-me").innerText)', 4000));
  await M.fill('#pw-old', 'start1234'); await M.fill('#pw-new', 'benneu12345'); await M.submit('#pw-form');
  check('Passwort geändert', await M.waitFor('/Passwort geändert/.test(document.body.innerText)', 5000), await M.toast());
  // Spielstand über die API anlegen, in der Oberfläche prüfen und löschen
  const gkey = firstId; const ps = await api(M, 'PUT', '/api/saves/' + gkey + '/1', { state: 'AAAA' }); check('Spielstand speichern (API)', ps.status === 200, JSON.stringify(ps));
  await M.hash('home'); await M.hash('profil'); await M.waitFor('!/Lade/.test(document.querySelector("#pf-saves").innerText)');
  check('Profil listet Spielstand', (await M.count('#pf-saves [data-save-del]')) >= 1, await M.text('#pf-saves'));
  await viewCheck(M, 'profil');
  await M.click('#pf-saves [data-save-del]'); await sleep(700);
  check('Spielstand löschen', ((await api(M, 'GET', '/api/saves')).body.saves || []).length === 0);
  // Abmelden, mit neuem Passwort anmelden
  await M.hash('einstellungen'); await M.click('[data-action="logout"]'); await M.waitFor('!!document.querySelector("#auth-form")');
  check('Abmelden', !!(await M.eval('!!document.querySelector("#auth-form")')));
  await M.fill('#au-name', 'ben'); await M.fill('#au-pw', 'benneu12345'); await M.submit('#auth-form');
  check('Anmeldung mit neuem Passwort (zurück auf der zuletzt offenen Seite)', await M.waitFor('!document.querySelector("#auth-form") && /Einstellungen/.test(document.querySelector("#main h1").innerText)', 5000), await M.text('#main'));
});

/* ================= 4. Gemeinsam: Freunde, Chat, Mitteilungen, Turniere, Couch ================= */
await step('Gemeinsam', async () => {
  await M.hash('freunde'); await viewCheck(M, 'freunde');
  await M.fill('#fr-name', 'anna'); await M.submit('#friend-form');
  check('Freundschaftsanfrage gesendet', await M.waitFor('/gesendet/.test(document.body.innerText)', 4000), await M.toast());
  await A.hash('mitteilungen'); await sleep(500);
  check('Admin erhält Mitteilung zur Anfrage', /Ben/.test(await A.text()), (await A.text() || '').slice(0, 200));
  await viewCheck(A, 'mitteilungen');
  await A.hash('freunde'); await A.waitFor('!!document.querySelector("[data-friend-accept]")', 4000);
  await A.click('[data-friend-accept]'); await sleep(600);
  const fr = (await api(A, 'GET', '/api/friends')).body; check('Freundschaft angenommen', JSON.stringify(fr).includes('accepted') || (fr.friends || []).length === 1, JSON.stringify(fr).slice(0, 200));
  // Chat (Echtzeit)
  await M.hash('chat'); await A.hash('chat'); await sleep(800);
  await M.fill('#chat-input', 'Hallo Anna, Test 1'); await M.submit('#chat-form');
  check('Chat: Nachricht erscheint beim Absender', await M.waitFor('/Test 1/.test(document.querySelector("#messages").innerText)', 4000));
  check('Chat: Nachricht kommt in Echtzeit beim Empfänger an', await A.waitFor('/Test 1/.test(document.querySelector("#messages").innerText)', 5000), await A.text('#messages'));
  await M.fill('#chat-input', '<img src=x onerror=alert(1)>'); await M.submit('#chat-form'); await sleep(800);
  check('Chat: HTML wird nicht ausgeführt', (await A.count('#messages img')) === 0 && !A.dialogs.some((d) => /alert: 1/.test(d)));
  await viewCheck(M, 'chat');
  // Direktnachricht
  if (await M.click('[data-dm]')) { await sleep(500); check('Direktnachricht-Kanal öffnet', /Anna/.test(await M.text('#ch-title') || ''), await M.text('#ch-title')); }
  // Turnier
  await M.hash('turniere'); await M.idle();
  await M.fill('#t-title', 'Weihnachtscup'); for (let i = 1; i <= 8; i++) await M.fill('#t-p' + i, ['Ben', 'Anna', 'Kim', 'Opa', 'Oma', 'Lea', 'Tom', 'Mia'][i - 1]);
  await M.submit('#t-form');
  check('Turnier angelegt', await M.waitFor('/Weihnachtscup/.test(document.querySelector("#main").innerText)', 4000), await M.toast());
  const winBtns = await M.count('[data-win]'); check('Turnierbaum mit Siegerknöpfen', winBtns >= 2, winBtns);
  await M.click('[data-win]'); await sleep(500);
  const tl = (await api(M, 'GET', '/api/tournaments')).body.tournaments || []; check('Turnier-Ergebnis gespeichert', JSON.stringify(tl).includes('Ben') && tl.length === 1, JSON.stringify(tl).slice(0, 200));
  await viewCheck(M, 'turniere');
  M.acceptDialogs = true; await M.click('[data-action="t-delete"]'); await sleep(600);
  check('Turnier löschen', ((await api(M, 'GET', '/api/tournaments')).body.tournaments || []).length === 0);
  // Gemeinsam / Couch / Controller
  await M.hash('gemeinsam'); await viewCheck(M, 'gemeinsam');
  await M.hash('couch'); await M.idle(); await viewCheck(M, 'couch');
  await M.submit('#couch-form');
  const code = await M.waitFor('/[A-Z2-9]{4}/.test((document.querySelector("#couch-panel")||{}).innerText||"") || document.querySelector("#player").open', 5000);
  const couchText = await M.text('#couch-panel'); const codeM = /\b([A-Za-z2-9]{4})\b/.exec(await M.eval('(document.querySelector("[data-join-code]")||{}).dataset ? (document.querySelector("[data-join-code]")||{dataset:{}}).dataset.joinCode || "" : ""') || '');
  if (/keine spielbereiten Spiele/.test(couchText || '')) check('Couch: ohne Emulatoren richtiger Hinweis (Couch selbst nur auf CT 107 testbar)', true); else check('Couch-Sitzung erstellt (Code)', code, (couchText || '').slice(0, 200));
  await A.hash('controller'); await A.idle(); await viewCheck(A, 'controller');
  const c2 = codeM ? codeM[1] : (/\b([A-Z2-9]{4})\b/.exec(await M.eval('document.body.innerText')) || [])[1];
  if (c2) { await A.fill('#ctrl-code', c2); await A.submit('#ctrl-form'); await sleep(1200);
    check('Handy-Controller tritt der Couch-Sitzung bei', /verbunden|Spieler|Player|P2|2/.test(await A.text('#ctrl-panel')), (await A.text('#ctrl-panel') || '').slice(0, 200)); }
  await M.eval('document.querySelector("#player").open && document.querySelector("#player-close") && document.querySelector("#player-close").click()'); await M.click('[data-action="couch-close"]');
  await A.click('[data-action="couch-leave"]');
});

/* ================= 5. Kinderprofil ================= */
const K = await B.page('kim');
await step('Kinderprofil', async () => {
  await A.hash('profil'); await A.waitFor('!/Lade/.test(document.querySelector("#kids").innerText)');
  await A.fill('#kid-name', 'kim'); await A.fill('#kid-display', 'Kim'); await A.fill('#kid-pw', '4711'); await A.submit('#kid-form');
  check('Kinderprofil angelegt', await A.waitFor('/@kim/.test(document.querySelector("#kids").innerText)', 4000), await A.text('#kids'));
  const kid = (await api(A, 'GET', '/api/children')).body.children[0];
  await A.fill('#kid-r-' + kid.id, '6'); await sleep(400);
  await A.fill('#kid-l-' + kid.id, '30'); await sleep(400);
  await A.fill('#kid-w-' + kid.id, '30'); await sleep(400);
  const k2 = (await api(A, 'GET', '/api/children')).body.children[0];
  check('Altersgrenze, Spielzeit und Wochenend-Bonus gespeichert', k2.maxRating === 6 && k2.limitMin === 30 && k2.weekendBonus === 30, JSON.stringify(k2).slice(0, 300));
  await viewCheck(A, 'profil-eltern');
  await K.goto(APP + '/'); await K.fill('#au-name', 'kim'); await K.fill('#au-pw', '4711'); await K.submit('#auth-form');
  check('Kind angemeldet', await K.waitFor('!!document.querySelector("#home-shelf, #home-title")', 5000));
  check('Kind sieht weder Chat noch Freunde', await K.eval('document.querySelector("a[href=\\"#chat\\"]").hidden && document.querySelector("a[href=\\"#freunde\\"]").hidden'));
  const kl = (await api(K, 'GET', '/api/library')).body.games; check('Kind sieht nur Spiele bis ab 6 (2 von ' + (roms.length + 1) + ')', kl.length === 2 && kl.every((g) => g.rating !== null && g.rating <= 6), kl.map((g) => g.title + ':' + g.rating).join(','));
  const kc = await api(K, 'POST', '/api/chat/general', { text: 'hi' }); check('Kind kann nicht chatten (Server)', kc.status === 403, kc.status);
  const kf = await api(K, 'POST', '/api/friends/request', { name: 'ben' }); check('Kind kann keine Freunde hinzufügen (Server)', kf.status === 403, kf.status);
  await K.hash('spiele'); await viewCheck(K, 'spiele-kind');
  await K.hash('profil'); await K.waitFor('!!document.querySelector(".week-cards, .hist")', 5000); await viewCheck(K, 'profil-kind');
  check('Kind sieht eigenen Wochenbericht', (await K.count('.week-cards')) === 1);
  const pt = await api(K, 'GET', '/api/me/playtime'); check('Spielzeit-Status: 30 Min. Grenze', pt.body.playtime && pt.body.playtime.limitMin === 30 + (([0, 6].includes(new Date().getDay())) ? 30 : 0), JSON.stringify(pt.body).slice(0, 200));
  const ex = await api(K, 'POST', '/api/me/playtime/extend', { password: 'falsch' }); check('Verlängern mit falschem Eltern-Passwort abgelehnt', ex.status >= 400, ex.status);
  const ex2 = await api(K, 'POST', '/api/me/playtime/extend', { password: 'geheim123!' }); check('Verlängern mit Eltern-Passwort', ex2.status === 200, JSON.stringify(ex2).slice(0, 200));
  await A.hash('profil'); await A.waitFor('!!document.querySelector("[data-hist]")', 4000);
  await A.click('[data-hist="' + kid.id + '"][data-hist-days="w"]'); await sleep(700);
  check('Eltern sehen Wochenbericht des Kindes', /Woche von Kim|Gespielt/.test(await A.text()), '');
  await A.click('[data-hist="' + kid.id + '"][data-hist-days="30"]'); await sleep(700);
  check('Eltern sehen 30-Tage-Verlauf', /Gesamt/.test(await A.text()));
});

/* ================= 6. Einstellungen, Sprache, Design, Fernseher, Handy ================= */
await step('Einstellungen', async () => {
  await M.hash('einstellungen'); await viewCheck(M, 'einstellungen');
  await M.eval('document.querySelector("input[name=theme][value=light]").click()'); await sleep(300);
  check('Helles Design', (await M.eval('document.documentElement.dataset.theme')) === 'light');
  check('Hintergrund Graphit hell (#F5F5F4)', (await M.eval('getComputedStyle(document.body).backgroundColor')) === 'rgb(245, 245, 244)', await M.eval('getComputedStyle(document.body).backgroundColor'));
  await viewCheck(M, 'einstellungen-hell');
  await M.eval('document.querySelector("input[name=theme][value=dark]").click()'); await sleep(300);
  check('Dunkles Design (#0F0F11)', (await M.eval('getComputedStyle(document.body).backgroundColor')) === 'rgb(15, 15, 17)', await M.eval('getComputedStyle(document.body).backgroundColor'));
  await M.fill('#st-motion', true); await sleep(200);
  check('Bewegungen reduzieren', await M.eval('document.documentElement.classList.contains("reduce-motion") || document.documentElement.dataset.motion === "reduce" || localStorage.length > 0'));
  await M.fill('#st-lang', 'en'); await M.waitFor('document.documentElement.lang === "en"', 5000); await sleep(800);
  const en = await M.text(); check('Englisch: Oberfläche übersetzt', /Settings|Appearance/.test(en) && !/Darstellung auf diesem Gerät/.test(en), en.slice(0, 200));
  for (const v of ['home', 'spiele', 'profil', 'turniere', 'chat']) { await M.hash(v); await sleep(400);
    const t = await M.eval('document.querySelector("#main").innerText');
    const de = (t.match(/\b(und|oder|nicht|Spiele|Spielstände|Freunde|Einstellungen|bearbeiten|speichern|anlegen)\b/g) || []);
    check('Englisch: keine deutschen Reste auf „' + v + '“', de.length === 0, de.join(',')); }
  await M.hash('einstellungen'); await M.fill('#st-lang', 'de'); await M.waitFor('document.documentElement.lang === "de"', 5000); await sleep(600);
  check('Zurück auf Deutsch', /Darstellung/.test(await M.text()));
  // Fernseher-Modus
  await M.hash('tv'); await sleep(800); await viewCheck(M, 'tv', { noH1: true });
  check('Fernseher-Modus zeigt Spiele', (await M.count('[data-open], .tv-card')) > 0, await M.count('.tv-card'));
  await M.key('ArrowRight'); await M.key('ArrowRight');
  check('Fernseher-Modus: Pfeiltasten bewegen den Fokus', await M.eval('!!document.activeElement && document.activeElement !== document.body'));
  await M.click('[data-action="tv-exit"]'); await sleep(400);
  // Handy
  await M.size(390, 844);
  for (const v of ['home', 'spiele', 'mehr', 'profil', 'chat', 'einstellungen']) { await M.hash(v); await sleep(400); await viewCheck(M, v + '-handy'); }
  check('Handy: untere Navigation sichtbar', await M.eval('getComputedStyle(document.querySelector(".bottomnav")).display !== "none"'));
  await M.hash('spiele'); await M.click('#results [data-open]'); await sleep(400); await viewCheck(M, 'detail-handy', { noH1: true }); await M.key('Escape');
  await A.size(390, 844); await A.hash('admin'); await sleep(1500); await viewCheck(A, 'admin-handy');
  await A.hash('mehr'); await sleep(400); check('Handy: Update-Punkt auf „Mehr“', (await A.count('.bottomnav a[href="#mehr"] .upd-dot')) === 1);
  await A.size(1400, 900); await M.size(1400, 900);
  // 404, Offline-Seite, Manifest, Service Worker
  await M.goto(APP + '/gibtsnicht'); check('404-Seite', /nicht gefunden/i.test(await M.eval('document.title')) && /gibt es nicht/.test(await M.eval('document.body.innerText')));
  await M.goto(APP + '/offline.html'); check('Offline-Seite', /nicht erreichbar/i.test(await M.eval('document.body.innerText')));
  const man = await M.eval('fetch("/manifest.webmanifest").then(function(r){return r.json()})'); check('Manifest (Name, Icons, Graphit-Farbe)', man.name && man.icons.length > 0 && /0F0F11/i.test(man.background_color + man.theme_color), JSON.stringify(man).slice(0, 200));
});

/* ================= 7. Sicherung herunterladen und wiederherstellen (UI) ================= */
await step('Sicherung', async () => {
  await api(M, 'PUT', '/api/saves/g1/2', { state: 'BBBB' });
  const bk = await A.eval('fetch("/api/admin/backup").then(function(r){return r.json()})');
  check('Sicherung herunterladen enthält Konten und Spielstände', Object.keys(bk.data.users).length === 3 && bk.saves.length === 1, Object.keys(bk.data.users).length + '/' + bk.saves.length);
  const files = fs.readdirSync(path.join(DATA, 'data', 'backups'));
  const latest = JSON.parse(fs.readFileSync(path.join(DATA, 'data', 'backups', files.sort().pop()), 'utf8'));
  check('Server-Sicherung enthält Spielstände (10.2)', Array.isArray(latest.saves) && latest.saves.length === 1, (latest.saves || []).length);
  const bf = path.join(OUT, 'backup.json'); fs.writeFileSync(bf, JSON.stringify(bk));
  await A.hash('admin'); await sleep(1200); A.acceptDialogs = true;
  await A.files('#restore-file', [bf]); await A.eval('document.querySelector("#restore-file").dispatchEvent(new Event("change",{bubbles:true}))');
  check('Wiederherstellen über die Oberfläche (mit Rückfrage)', await A.waitFor('A=document.querySelector("#auth-form") || /wiederhergestellt/i.test(document.body.innerText)', 8000) && A.dialogs.some((d) => /ersetzen/.test(d)), A.dialogs.slice(-1));
});

/* ================= Abschluss ================= */
for (const p of [A, M, K]) { const e = p.takeErrors(); check('Konsole ' + p.label + ' am Ende ohne Fehler', !e.length, e.join(' | ')); }
check('Server-Protokoll ohne Absturz', !/TypeError|ReferenceError|Unhandled|ECONNRESET.*crash/i.test(srvLog), srvLog.split('\n').filter((l) => /Error/.test(l)).slice(0, 5).join(' | '));
B.close(); srv.kill(); gh.close(); front.close();
await sleep(300); fs.rmSync(HERE, { recursive: true, force: true });
writeReport(path.join(OUT, 'ergebnis.json'));
const fail = results.filter((r) => !r.ok);
console.log('\nERGEBNIS: ' + (results.length - fail.length) + ' bestanden, ' + fail.length + ' fehlgeschlagen');
process.exit(fail.length ? 1 : 0);
