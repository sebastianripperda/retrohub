#!/usr/bin/env node
// RetroHub – Emulatortest im echten Browser (Chrome/Chromium über das DevTools-Protokoll, ohne Zusatzpakete).
// Startet jedes Spiel wie die App, klickt ins Bild (Nutzergeste), misst Bildrate, prüft Bild, Eingaben und Spielstände.
//
//   node scripts/emutest.mjs --app https://<retrohub-adresse> --session <rh_session-Cookie> [--games 12,15] [--wait 20000] [--out ergebnis.json]
//
// --session: Wert des Cookies rh_session eines angemeldeten Kontos (Browser-Entwicklerwerkzeuge → Anwendung → Cookies).
//            Am besten ein eigenes Testkonto verwenden: der Test legt automatische Spielstände an.
// --games:   Spiel-IDs (Zahl aus der Adresse); ohne Angabe alle spielbereiten Spiele der Bibliothek.
// --wait:    zusätzliche Wartezeit nach dem Start (Disketten-Systeme wie C64/Amiga laden 20–40 s).
// --snap:    Ordner für ein Bildschirmfoto des Browserfensters je Spiel (zeigt, was man wirklich sieht).
// --core:    fast = schnellen Ersatz-Emulator wählen (NDS, N64, Sega), std = Standard.
// --eval:    JavaScript-Ausdruck, der nach dem Start im Emulator-Rahmen ausgewertet wird (Fehlersuche).
// --chrome:  Pfad zu Chrome/Chromium, falls nicht automatisch gefunden. --headful: sichtbares Fenster.
// Selbstsignierte Zertifikate (lokale Zertifizierungsstelle von RetroHub) werden nur in diesem Testbrowser akzeptiert.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
const flag = (n) => process.argv.includes('--' + n);
const APP = String(arg('app', '')).replace(/\/$/, ''), TOKEN = arg('session'), OUT = arg('out', 'emutest-ergebnis.json');
const WAIT = Number(arg('wait', 0)) || 0;
if (!APP || !TOKEN) { console.error('Aufruf: node scripts/emutest.mjs --app https://<adresse> --session <rh_session> [--games 1,2] [--wait ms] [--out datei.json]'); process.exit(2); }
const CHROME = arg('chrome') || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => fs.existsSync(p));
if (!CHROME) { console.error('Chrome/Chromium nicht gefunden – Pfad mit --chrome angeben.'); process.exit(2); }

const PORT = 9300 + Math.floor(Math.random() * 500);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-emutest-'));
const chrome = spawn(CHROME, [...(flag('headful') ? [] : ['--headless=new']), `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--autoplay-policy=no-user-gesture-required', '--disable-renderer-backgrounding', '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows', '--window-size=1280,800', '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });

let ws, seq = 0; const pending = new Map(); const listeners = [];
function send(method, params = {}, sessionId) {
  const id = ++seq; ws.send(JSON.stringify({ id, method, params, sessionId }));
  return new Promise((res, rej) => {
    pending.set(id, { res, rej });
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('Zeitüberschreitung ' + method)); } }, method === 'Page.navigate' ? 60000 : 25000);
  });
}
async function connect() {
  for (let i = 0; i < 100 && !ws; i++) { try { const v = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); ws = new WebSocket(v.webSocketDebuggerUrl); } catch (e) { await sleep(200); } }
  if (!ws) throw new Error('Chrome antwortet nicht');
  await new Promise((r) => ws.addEventListener('open', r));
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); if (m.error) p.rej(new Error(m.error.message)); else p.res(m.result); }
    else if (m.method) listeners.forEach((l) => l(m));
  });
}
// target: Sitzungs-ID der Seite oder { session, contextId } des Emulator-Rahmens (gleicher Prozess, eigener Kontext)
async function evalIn(target, expr) {
  const ctx = typeof target === 'object' ? target : null;
  const r = await send('Runtime.evaluate', Object.assign({ expression: expr, awaitPromise: true, returnByValue: true }, ctx ? { contextId: ctx.contextId } : {}), ctx ? ctx.session : target);
  if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text).split('\n')[0]);
  return r.result.value;
}

// Bildschirmfoto des Kerns auswerten: Farbanzahl (Stichprobe) und kleines Graustufenbild für Vergleiche
const SHOT = `(async () => {
  const gm = window.EJS_emulator && window.EJS_emulator.gameManager; if (!gm) return null;
  const png = await Promise.race([gm.screenshot(), new Promise((r) => setTimeout(() => r(null), 4000))]); if (!png) return null;
  const img = await createImageBitmap(new Blob([png], { type: 'image/png' }));
  const c = new OffscreenCanvas(64, 48), x = c.getContext('2d'); x.drawImage(img, 0, 0, 64, 48);
  const d = x.getImageData(0, 0, 64, 48).data, cols = new Set(), grey = [];
  for (let i = 0; i < d.length; i += 4) { cols.add((d[i] >> 3) << 10 | (d[i + 1] >> 3) << 5 | (d[i + 2] >> 3)); grey.push((d[i] + d[i + 1] + d[i + 2]) / 3 | 0); }
  return { w: img.width, h: img.height, colors: cols.size, grey };
})()`;
const STATUS = `(() => { const em = window.EJS_emulator; let f = -1; try { f = em.gameManager.getFrameNum(); } catch (e) {}
  const t = document.querySelector('.ejs_loading_text'); return { started: !!(em && em.started), failed: !!(em && em.failedToStart), frame: f, coi: self.crossOriginIsolated, text: t ? t.innerText : '' }; })()`;
const diff = (a, b) => { if (!a || !b) return null; let s = 0; for (let i = 0; i < a.grey.length; i++) s += Math.abs(a.grey[i] - b.grey[i]); return +(s / a.grey.length).toFixed(1); };

async function openTab() {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId); await send('Page.bringToFront', {}, sessionId);
  await send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId); await send('Runtime.enable', {}, sessionId);
  return { targetId, page: sessionId };
}

async function testGame(page, gid) {
  const res = { id: gid, errors: [] }; let frame = null;
  const onEvt = (m) => {
    if (m.method === 'Runtime.executionContextCreated' && /:(8443|8080)$/.test(m.params.context.origin) && m.params.context.auxData && m.params.context.auxData.isDefault) frame = { session: m.sessionId, contextId: m.params.context.id };
    if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning') && res.errors.length < 8) res.errors.push(m.params.args.map((a) => a.value !== undefined ? a.value : (a.description || '')).join(' ').split('\n')[0].slice(0, 200));
    if (m.method === 'Runtime.exceptionThrown' && res.errors.length < 8) res.errors.push(String(m.params.exceptionDetails.exception && m.params.exceptionDetails.exception.description || m.params.exceptionDetails.text).split('\n')[0].slice(0, 160));
  };
  listeners.push(onEvt);
  try {
    res.step = 'öffnen'; await send('Page.navigate', { url: APP + '/' }, page); await sleep(3500);
    if (arg('core')) await evalIn(page, `localStorage.setItem('rh.core.${gid}', JSON.stringify(${JSON.stringify(arg('core') === 'fast' ? 'fast' : 'std')})); true`);
    // Start wie ein Mensch: echter Mausklick auf eine „Spielen“-Schaltfläche (Nutzergeste in der App)
    await evalIn(page, `(() => { const b = document.createElement('button'); b.dataset.play = 'g${gid}'; b.id = 'rh-emutest-start'; b.textContent = 'Start'; b.style.cssText = 'position:fixed;left:0;top:0;width:120px;height:60px;z-index:2147483647'; document.body.appendChild(b); return true; })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: 50, y: 30, button: 'left', clickCount: 1 }, page);
    await sleep(500);
    res.title = await evalIn(page, `(() => { const b = document.getElementById('rh-emutest-start'); if (b) b.remove(); return document.querySelector('#player').open ? document.querySelector('#player-title').textContent : ''; })()`);
    if (!res.title) { res.result = 'nicht spielbereit'; return res; }
    await sleep(1500); await evalIn(page, `(() => { const n = document.querySelector('#ejs-new'); if (n) n.click(); return !!n; })()`);
    res.step = 'start'; const t0 = Date.now(); let st = null;
    while (Date.now() - t0 < 120000) {
      await sleep(1000);
      let appMsg = ''; try { appMsg = await evalIn(page, `(() => { const s = document.querySelector('#emu-status'); return s && !s.hidden ? s.textContent : ''; })()`); } catch (e) { appMsg = ''; }
      if (frame) { try { st = await evalIn(frame, STATUS); } catch (e) { st = null; } }
      if (st && (st.started || st.failed)) break;
      if (/konnte nicht|fehlen|braucht|antwortet nicht|fehlgeschlagen/i.test(appMsg)) { res.result = 'Fehler: ' + appMsg; return res; }
    }
    if (!st || !st.started) { res.result = 'startet nicht' + (st && st.text ? ': ' + st.text : ''); return res; }
    res.startSeconds = +((Date.now() - t0) / 1000).toFixed(1); res.crossOriginIsolated = st.coi;
    res.core = await evalIn(frame, 'window.EJS_core').catch(() => null);
    // Läuft das Spiel ohne weiteres Antippen? (Nutzer starten über „Spiel starten“; kein zweiter Klick nötig)
    { const a = (await evalIn(frame, STATUS)).frame; await sleep(2500); res.runsWithoutTap = (await evalIn(frame, STATUS)).frame > a; }
    if (!res.runsWithoutTap) for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: 640, y: 420, button: 'left', clickCount: 1 }, page);
    await sleep(2000 + WAIT);
    if (arg('eval')) res.evalResult = await evalIn(frame, arg('eval')).catch((e) => 'Fehler: ' + e.message);
    res.step = 'bildrate'; const f1 = (await evalIn(frame, STATUS)).frame, tf = Date.now(); await sleep(6000);
    res.fps = +(((await evalIn(frame, STATUS)).frame - f1) / ((Date.now() - tf) / 1000)).toFixed(1);
    res.step = 'bild'; const s1 = await evalIn(frame, SHOT); await sleep(2500); const s2 = await evalIn(frame, SHOT);
    res.screen = s1 ? { size: s1.w + 'x' + s1.h, colors: s1.colors, motion: diff(s1, s2) } : null;
    if (arg('snap')) { const shot = await send('Page.captureScreenshot', { format: 'png' }, page); fs.mkdirSync(arg('snap'), { recursive: true }); fs.writeFileSync(path.join(arg('snap'), gid + '.png'), Buffer.from(shot.data, 'base64')); }
    res.step = 'eingabe'; // Start, A, B (RetroArch-Joypad: 3 = Start, 8 = A, 0 = B)
    for (const b of [3, 8, 0, 8, 3, 8]) { await evalIn(frame, `window.EJS_emulator.gameManager.simulateInput(0, ${b}, 1)`); await sleep(150); await evalIn(frame, `window.EJS_emulator.gameManager.simulateInput(0, ${b}, 0)`); await sleep(900); }
    res.inputChange = diff(s2, await evalIn(frame, SHOT));
    res.step = 'spielstand';
    res.saveState = await evalIn(frame, `(async () => { const gm = window.EJS_emulator.gameManager; const s = gm.getState(); gm.loadState(s); await new Promise((r) => setTimeout(r, 1500)); return { bytes: s.length }; })()`).catch((e) => ({ error: e.message }));
    const f3 = (await evalIn(frame, STATUS)).frame; await sleep(1500); res.runsAfterLoad = (await evalIn(frame, STATUS)).frame > f3;
    res.step = 'fertig'; res.result = res.screen && res.screen.colors <= 2 ? 'läuft, Bild einfarbig – bitte ansehen' : 'läuft'; return res;
  } catch (e) { res.result = 'Fehler bei „' + res.step + '“: ' + e.message; return res; }
  finally { listeners.splice(listeners.indexOf(onEvt), 1); }
}

(async () => {
  await connect();
  await send('Security.setIgnoreCertificateErrors', { ignore: true });
  const first = await openTab();
  await send('Network.setCookie', { name: 'rh_session', value: TOKEN, domain: new URL(APP).hostname, path: '/', secure: APP.startsWith('https'), httpOnly: true }, first.page);
  let ids = arg('games') ? arg('games').split(',').map((x) => x.trim()) : null;
  if (!ids) {
    await send('Page.navigate', { url: APP + '/api/library' }, first.page); await sleep(1500);
    const lib = JSON.parse(await evalIn(first.page, 'document.body.innerText'));
    ids = lib.games.filter((g) => g.ready).map((g) => String(g.id).replace(/^g/, ''));
  }
  await send('Target.closeTarget', { targetId: first.targetId });
  const results = [];
  for (const gid of ids) {
    const tab = await openTab();
    const r = await testGame(tab.page, gid); results.push(r);
    await send('Target.closeTarget', { targetId: tab.targetId }).catch(() => {}); await sleep(1000);
    const sv = r.saveState ? (r.saveState.bytes ? Math.round(r.saveState.bytes / 1024) + ' KB' : 'nicht möglich') : '-';
    console.log([String(r.id).padStart(4), (r.title || '').slice(0, 34).padEnd(34), r.result, r.core ? 'Kern ' + r.core : '', r.fps !== undefined ? r.fps + ' fps' : '', r.screen ? r.screen.size + ', ' + r.screen.colors + ' Farben' : '',
      r.inputChange !== undefined ? 'Eingabe Δ' + r.inputChange : '', r.runsWithoutTap === false ? 'braucht Antippen' : '', 'Spielstand ' + sv].filter(Boolean).join(' | '));
    if (!/^läuft/.test(r.result || '') && r.errors.length) console.log('     Konsole:', r.errors.join(' ‖ '));
    if (r.evalResult !== undefined) console.log('     eval:', JSON.stringify(r.evalResult).slice(0, 3000));
    fs.writeFileSync(OUT, JSON.stringify(results, null, 1));
  }
  console.log('\n' + results.filter((r) => /^läuft/.test(r.result || '')).length + ' von ' + results.length + ' laufen. Einzelheiten: ' + OUT);
  chrome.kill(); process.exit(0);
})().catch((e) => { console.error(e); chrome.kill(); process.exit(1); });
