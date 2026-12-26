// Hilfsfunktionen für tests/ui-test.mjs (Chrome über das DevTools-Protokoll, ohne Zusatzpakete): mehrere Browser-Kontexte (getrennte Cookies), Klicks, Formulare, Prüfungen.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const results = [];
export function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail === undefined ? '' : String(detail) });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined && !ok ? ' — ' + String(detail).slice(0, 300) : ''));
  return !!ok;
}

export async function launch(outDir) {
  const PORT = 9400 + Math.floor(Math.random() * 400);
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-e2e-'));
  const exe = process.env.CHROME || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => fs.existsSync(p));
  if (!exe) { console.error('Chrome/Chromium nicht gefunden – Pfad mit CHROME=<pfad> angeben.'); process.exit(2); }
  const ch = spawn(exe, [...(process.getuid && process.getuid() === 0 ? ['--no-sandbox'] : []), '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`, '--window-size=1400,900', '--hide-scrollbars', '--no-first-run', '--lang=de-DE', 'about:blank'], { stdio: 'ignore' });
  let wsUrl;
  for (let i = 0; i < 150 && !wsUrl; i++) { await sleep(200); try { wsUrl = (await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()).webSocketDebuggerUrl; } catch (e) { /* startet */ } }
  const sock = new WebSocket(wsUrl); await new Promise((r) => sock.addEventListener('open', r));
  let seq = 0; const pend = new Map(); const handlers = new Map();
  sock.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); return; }
    if (m.sessionId && handlers.has(m.sessionId)) handlers.get(m.sessionId)(m);
  });
  const cmd = (method, params = {}, sessionId) => new Promise((r) => { const id = ++seq; pend.set(id, r); sock.send(JSON.stringify(Object.assign({ id, method, params }, sessionId ? { sessionId } : {}))); });
  const browser = {
    async page(label) {
      const ctx = (await cmd('Target.createBrowserContext', { disposeOnDetach: true })).result.browserContextId;
      const tid = (await cmd('Target.createTarget', { url: 'about:blank', browserContextId: ctx })).result.targetId;
      const sid = (await cmd('Target.attachToTarget', { targetId: tid, flatten: true })).result.sessionId;
      const p = new Page(label, (m, pa) => cmd(m, pa, sid), outDir);
      handlers.set(sid, (m) => p.onEvent(m));
      await p.init(); return p;
    },
    close() { try { sock.close(); } catch (e) { /* egal */ } ch.kill(); try { fs.rmSync(prof, { recursive: true, force: true }); } catch (e) { /* egal */ } },
  };
  return browser;
}

export class Page {
  constructor(label, cmd, outDir) { this.label = label; this.cmd = cmd; this.outDir = outDir; this.errors = []; this.bad = []; this.dialogs = []; this.W = 1400; this.H = 900; }
  async init() {
    for (const d of ['Runtime.enable', 'Page.enable', 'Network.enable']) await this.cmd(d);
    // Browsersprache fest auf Deutsch (RetroHub wählt sonst je nach System Englisch)
    await this.cmd('Emulation.setLocaleOverride', { locale: 'de-DE' });
    await this.cmd('Page.addScriptToEvaluateOnNewDocument', { source: "Object.defineProperty(navigator, 'language', { get: function () { return 'de-DE'; } }); Object.defineProperty(navigator, 'languages', { get: function () { return ['de-DE', 'de']; } });" });
    await this.size(1400, 900);
  }
  onEvent(m) {
    const p = m.params || {};
    if (m.method === 'Runtime.exceptionThrown') this.errors.push('EXC ' + ((p.exceptionDetails.exception && p.exceptionDetails.exception.description) || p.exceptionDetails.text).split('\n')[0]);
    if (m.method === 'Runtime.consoleAPICalled' && p.type === 'error') this.errors.push('ERR ' + p.args.map((a) => a.value || a.description).join(' ').slice(0, 200));
    if (m.method === 'Network.responseReceived' && p.response.status >= 500) this.bad.push(p.response.status + ' ' + p.response.url);
    if (m.method === 'Page.javascriptDialogOpening') {
      this.dialogs.push(p.type + ': ' + p.message);
      const answer = this.nextPrompt !== undefined ? this.nextPrompt : undefined; this.nextPrompt = undefined;
      this.cmd('Page.handleJavaScriptDialog', Object.assign({ accept: this.acceptDialogs !== false }, answer !== undefined ? { promptText: answer } : {}));
    }
  }
  takeErrors() { const e = this.errors.concat(this.bad); this.errors = []; this.bad = []; return e; }
  async size(w, h) { this.W = w; this.H = h; await this.cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 700 }); }
  async goto(url) { await this.cmd('Page.navigate', { url }); await sleep(1200); await this.idle(); }
  async hash(h) { await this.eval(`location.hash = ${JSON.stringify(h)}`); await sleep(500); await this.idle(); }
  async eval(expr) {
    const r = await this.cmd('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result && r.result.exceptionDetails) throw new Error('eval: ' + (r.result.exceptionDetails.exception ? r.result.exceptionDetails.exception.description : r.result.exceptionDetails.text).split('\n')[0] + ' in ' + expr.slice(0, 80));
    return r.result && r.result.result ? r.result.result.value : undefined;
  }
  async idle() { for (let i = 0; i < 20; i++) { const busy = await this.eval('!!document.querySelector("#main") && /Lade …/.test(document.querySelector("#main").textContent)').catch(() => false); if (!busy) return; await sleep(150); } }
  async waitFor(expr, ms = 5000) { const t = Date.now(); while (Date.now() - t < ms) { try { if (await this.eval(expr)) return true; } catch (e) { /* noch nicht */ } await sleep(120); } return false; }
  async click(sel) { const ok = await this.eval(`(function(){var e=document.querySelector(${JSON.stringify(sel)}); if(!e) return false; e.scrollIntoView({block:'center'}); e.click(); return true;}())`); await sleep(350); return ok; }
  async fill(sel, val) {
    return this.eval(`(function(){var e=document.querySelector(${JSON.stringify(sel)}); if(!e) return false; e.focus();
      if (e.type === 'checkbox' || e.type === 'radio') { e.checked = ${JSON.stringify(!!val)}; } else { e.value = ${JSON.stringify(val)}; }
      e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new Event('change',{bubbles:true})); return true;}())`);
  }
  async submit(sel) { const ok = await this.eval(`(function(){var f=document.querySelector(${JSON.stringify(sel)}); if(!f) return false; f.requestSubmit(); return true;}())`); await sleep(600); return ok; }
  async text(sel = '#main') { return this.eval(`(function(){var e=document.querySelector(${JSON.stringify(sel)}); return e ? e.innerText : null;}())`); }
  async count(sel) { return this.eval(`document.querySelectorAll(${JSON.stringify(sel)}).length`); }
  async key(key, code = key, vk = { ArrowRight: 39, ArrowLeft: 37, ArrowDown: 40, ArrowUp: 38, Enter: 13, Escape: 27, Tab: 9 }[key] || 0) {
    for (const type of ['keyDown', 'keyUp']) await this.cmd('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: vk }); await sleep(250);
  }
  async files(sel, paths) {
    const doc = (await this.cmd('DOM.getDocument', { depth: -1 })).result.root;
    const n = (await this.cmd('DOM.querySelector', { nodeId: doc.nodeId, selector: sel })).result;
    if (!n || !n.nodeId) return false;
    await this.cmd('DOM.setFileInputFiles', { nodeId: n.nodeId, files: paths }); return true;
  }
  async shot(name, full) {
    const r = await this.cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: !!full });
    if (r.result) fs.writeFileSync(path.join(this.outDir, name + '.png'), Buffer.from(r.result.data, 'base64'));
  }
  async toast() { return this.eval('Array.from(document.querySelectorAll(".toast")).map(function(t){return t.innerText}).join(" | ")'); }
  // Barrierefreiheit und Layout der aktuellen Ansicht
  async audit() {
    return this.eval(`(function(){
      var vis = function (e) { var r = e.getBoundingClientRect(); var s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && !e.closest('[hidden],dialog:not([open])') && (!e.checkVisibility || e.checkVisibility({ contentVisibilityAuto: true, visibilityProperty: true })); };
      var main = document.querySelector('#main');
      var h1 = Array.from(document.querySelectorAll('h1')).filter(vis).length;
      var unl = Array.from(document.querySelectorAll('input,select,textarea')).filter(function (e) { return e.type !== 'hidden' && !e.closest('dialog:not([open])') && !e.closest('[hidden]') && !(e.labels && e.labels.length) && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby') && !e.title; }).map(function (e) { return e.id || e.name || e.outerHTML.slice(0, 60); });
      var nob = Array.from(document.querySelectorAll('button,a[href]')).filter(function (e) { return vis(e) && !(e.innerText || '').trim() && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby') && !e.title && !e.querySelector('img[alt]:not([alt=""])'); }).map(function (e) { return e.outerHTML.slice(0, 80); });
      var noalt = Array.from(document.querySelectorAll('img')).filter(function (e) { return !e.hasAttribute('alt'); }).length;
      var ids = {}, dup = []; Array.from(document.querySelectorAll('[id]')).forEach(function (e) { if (ids[e.id]) dup.push(e.id); ids[e.id] = 1; });
      var overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
      return { h1: h1, unlabeled: unl, unnamed: nob, noalt: noalt, dupIds: dup, overflow: overflow, lang: document.documentElement.lang };
    }())`);
  }
}

export function writeReport(file) { fs.writeFileSync(file, JSON.stringify(results, null, 1)); }
