'use strict';
/* Hinweis auf neue Versionen (9.7.0): fragt die neueste Veröffentlichung auf GitHub ab.
   Einzige Anfrage ins Internet neben „Von URL“: nur auf Knopfdruck eines Admins oder, wenn eingeschaltet, einmal pro Woche.
   Es werden keine Kontodaten, Spiele oder Nutzungsdaten gesendet, nur eine normale GET-Anfrage mit der eigenen Versionsnummer im User-Agent. */
const http = require('http');
const https = require('https');
const { VERSION } = require('./config');
const { store, D, now, log, audit } = require('./core');
const { fail, route } = require('./http');

const REPO = /^[\w.-]{1,60}\/[\w.-]{1,100}$/.test(process.env.RETROHUB_UPDATE_REPO || '') ? process.env.RETROHUB_UPDATE_REPO : 'sebastianripperda/retrohub';
// Nur für Tests und Spiegel: andere API-Adresse (Standard GitHub)
const API = /^https?:\/\/[^\s"'<>]+$/.test(process.env.RETROHUB_UPDATE_API || '') ? process.env.RETROHUB_UPDATE_API.replace(/\/+$/, '') : 'https://api.github.com';
const WEEK = 7 * 864e5, MIN_GAP = 15e3, MAX_BODY = 512 * 1024, NOTES_MAX = 4000;
let lastTry = 0, running = null;

// Versionsvergleich „9.10.0“ > „9.9.1“; Zusätze wie „-rc1“ zählen als älter als die reine Version
function cmpVersion(a, b) {
  const pa = String(a).split('-'), pb = String(b).split('-');
  const na = pa[0].split('.').map((x) => parseInt(x, 10) || 0), nb = pb[0].split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((na[i] || 0) !== (nb[i] || 0)) return (na[i] || 0) > (nb[i] || 0) ? 1 : -1;
  if (pa.length !== pb.length) return pa.length > pb.length ? -1 : 1;
  return 0;
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https:') ? https : http;
    const rq = mod.get(url, { headers: { 'User-Agent': 'RetroHub/' + VERSION, Accept: 'application/vnd.github+json' }, timeout: 10e3 }, (resp) => {
      if (resp.statusCode === 404) { resp.resume(); return reject(new Error('Keine Veröffentlichung gefunden')); }
      if (resp.statusCode !== 200) { resp.resume(); return reject(new Error('GitHub antwortet mit Status ' + resp.statusCode)); }
      let size = 0; const chunks = [];
      resp.on('data', (c) => { size += c.length; if (size > MAX_BODY) { rq.destroy(new Error('Antwort zu groß')); } else chunks.push(c); });
      resp.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(new Error('Antwort ist kein JSON')); } });
      resp.on('error', reject);
    });
    rq.on('timeout', () => rq.destroy(new Error('Zeitüberschreitung (10 s)')));
    rq.on('error', reject);
  });
}

function parseRelease(j) {
  const tag = String(j && j.tag_name || '').trim();
  const version = tag.replace(/^v/i, '');
  if (!/^\d{1,4}\.\d{1,4}\.\d{1,4}(-[\w.]{1,20})?$/.test(version)) throw new Error('Unbekanntes Versionsformat: ' + tag.slice(0, 30));
  const link = String(j.html_url || '');
  return {
    latest: version,
    publishedAt: /^\d{4}-\d\d-\d\dT/.test(j.published_at || '') ? j.published_at : null,
    notes: String(j.body || '').replace(/\r\n/g, '\n').slice(0, NOTES_MAX),
    url: /^https:\/\/github\.com\/[\w./-]+$/.test(link) ? link : 'https://github.com/' + REPO + '/releases',
    newer: cmpVersion(version, VERSION) > 0
  };
}

function info() {
  const i = D().updateInfo || null;
  // Nach einem Update auf die gemeldete Version ist sie nicht mehr „neuer“
  if (i && i.latest) i.newer = cmpVersion(i.latest, VERSION) > 0;
  return { current: VERSION, repo: REPO, auto: !!D().settings.updateAuto, info: i };
}

async function check(by) {
  if (running) return running;
  lastTry = now();
  running = getJson(API + '/repos/' + REPO + '/releases/latest').then((j) => {
    const r = Object.assign(parseRelease(j), { checkedAt: new Date().toISOString(), error: null });
    D().updateInfo = r; store.save();
    if (by) audit(by, 'update-geprüft', r.latest + (r.newer ? ' (neu)' : ''));
    else log('Versionsprüfung:', r.latest, r.newer ? 'ist neuer' : 'aktuell');
    return r;
  }, (e) => {
    const prev = D().updateInfo || {};
    D().updateInfo = Object.assign({}, prev, { checkedAt: new Date().toISOString(), error: String(e.message).slice(0, 120) }); store.save();
    if (!by) log('Versionsprüfung fehlgeschlagen:', e.message);
    throw e;
  }).finally(() => { running = null; });
  return running;
}

route('GET', '/api/admin/update', { role: 'admin' }, () => info());
route('POST', '/api/admin/update-check', { role: 'admin' }, async (req, u) => {
  if (!running && now() - lastTry < MIN_GAP) fail(429, 'Bitte einen Moment warten und dann erneut prüfen');
  try { await check(u); } catch (e) { fail(502, 'Prüfung fehlgeschlagen: ' + e.message); }
  return info();
});
route('PUT', '/api/admin/update', { role: 'admin' }, (req, u, b) => {
  if (typeof b.auto !== 'boolean') fail(400, 'Wert ungültig');
  D().settings.updateAuto = b.auto; store.save(); audit(u, 'update-automatisch', b.auto ? 'wöchentlich' : 'aus');
  return info();
});

// Wöchentliche Prüfung nur, wenn ein Admin sie eingeschaltet hat (Standard aus)
function autoCheck() {
  if (!D().settings.updateAuto) return;
  const i = D().updateInfo, last = i && i.checkedAt ? Date.parse(i.checkedAt) : 0;
  if (now() - last > WEEK) check(null).catch(() => { /* protokolliert */ });
}
setInterval(autoCheck, 3600e3).unref();
setTimeout(autoCheck, 60e3).unref();

module.exports = { cmpVersion, parseRelease, REPO };
