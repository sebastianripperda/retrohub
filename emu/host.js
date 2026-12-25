/* RetroHub 9 – Emulatorbrücke (läuft auf dem Emulator-Ursprung, Port 8080/8443).
   Empfängt Spieldaten, BIOS und Spielstände per postMessage NUR von der RetroHub-App auf demselben Host
   und startet EmulatorJS mit lokal nachgeladenen Kernen. Kein Netzwerkzugriff nach außen (CSP). */
(function () {
  'use strict';
  var appOrigins = [location.protocol + '//' + location.hostname, location.protocol + '//' + location.hostname + (location.protocol === 'https:' ? ':443' : ':80')];
  var APP = appOrigins[0], started = false, booted = false, pendingSram = null, pendingState = null;
  // Eigene Hinweise der Brücke auf Englisch (10.0); Meldungen an die App übersetzt die App selbst
  var EN = { 'Lade Emulator …': 'Loading emulator …', 'Emulator-Dateien fehlen.': 'Emulator files missing.', 'Zum Starten tippen': 'Tap to start',
    'Diskette': 'floppy disk', 'Diskette oder Kassette': 'floppy disk or cassette' }, lang = 'de';
  function L(s) { return lang === 'en' && EN[s] ? EN[s] : s; }
  // EmulatorJS fragt im Debug-Modus beim Hersteller nach Updates. Diese eine Abfrage lokal beantworten,
  // statt sie (von der CSP blockiert) mit Fehlermeldung scheitern zu lassen. Andere Anfragen bleiben unverändert.
  var realFetch = window.fetch.bind(window);
  window.fetch = function (u, o) { if (String(u && u.url || u).indexOf('https://cdn.emulatorjs.org/') === 0) return Promise.resolve(new Response('', { status: 404 })); return realFetch(u, o); };
  // Bildschirmsperre verhindern, wenn erlaubt; Ablehnung (z. B. Energiesparmodus) still behandeln.
  if (navigator.wakeLock && navigator.wakeLock.request) {
    var realLock = navigator.wakeLock.request.bind(navigator.wakeLock);
    var dummy = { released: true, release: function () { return Promise.resolve(); }, addEventListener: function () {}, removeEventListener: function () {} };
    try { navigator.wakeLock.request = function (t) { return realLock(t).catch(function () { return dummy; }); }; } catch (e) { /* nicht überschreibbar */ }
  }
  // Netplay-Bildtakt: EmulatorJS erwartet, dass Emscripten nach jedem Bild Module.postMainLoop aufruft.
  // Die Kerne von EmulatorJS 4.2.3 tun das nicht mehr – ohne Takt sendet der Gastgeber nichts und der Gast wartet.
  // RetroHub ruft die Netplay-Bildschleife daher selbst auf: einmal je neuem Bild (an der Bildnummer erkannt).
  var realRAF = window.requestAnimationFrame.bind(window), lastNetFrame = -1, grabWaiters = [];
  window.requestAnimationFrame = function (cb) {
    return realRAF(function (ts) {
      cb(ts);
      if (grabWaiters.length) grabNow();
      var em = window.EJS_emulator;
      if (!em || !em.isNetplay || !em.Module || typeof em.Module.postMainLoop !== 'function' || !em.gameManager) return;
      var n; try { n = em.gameManager.getFrameNum(); } catch (e) { return; }
      if (n === lastNetFrame) return;
      lastNetFrame = n;
      try { em.Module.postMainLoop(); } catch (e) { /* Netplay-Schleife darf das Spiel nicht anhalten */ }
    });
  };
  function post(m, transfer) { parent.postMessage(m, APP, transfer || []); }
  function msg(t) { var el = document.getElementById('msg'); if (t) { el.textContent = t; el.hidden = false; } else el.hidden = true; }
  function gm() { return window.EJS_emulator && window.EJS_emulator.gameManager; }
  function getStateRetry(tries) {
    return new Promise(function (res, rej) {
      (function attempt(n) { try { res(gm().getState()); } catch (e) { if (n <= 1) rej(e); else setTimeout(function () { attempt(n - 1); }, 1000); } }(tries));
    });
  }
  function makeThumb(png) {
    return createImageBitmap(new Blob([png], { type: 'image/png' })).then(function (img) {
      var c = document.createElement('canvas'), w = 96, h = Math.max(1, Math.round(img.height * 96 / img.width));
      c.width = w; c.height = h; c.getContext('2d').drawImage(img, 0, 0, w, h); return c.toDataURL('image/jpeg', 0.75);
    });
  }
  function thumb() {
    // Das Vorschaubild entsteht nur bei laufender Emulation: kurz fortsetzen, danach Pausenzustand wiederherstellen.
    var em = window.EJS_emulator, wasPaused = em.paused; if (wasPaused) em.play();
    var shot = screenshot();
    return shot.then(function (png) { if (wasPaused) em.pause(); return png ? makeThumb(png).catch(function () { return null; }) : null; }, function () { if (wasPaused) em.pause(); return null; });
  }
  /* Ersatz-Bildschirmfoto (10.0): Manche Kerne (Mupen64Plus-Next) liefern ein schwarzes Bild, weil WebGL den Bildpuffer
     nach dem Anzeigen leert. Direkt nach dem Zeichnen (im selben Bildtakt) ist er noch gefüllt – dort wird abgelesen. */
  function grabNow() {
    var list = grabWaiters; grabWaiters = [];
    var em = window.EJS_emulator, src = em && em.canvas, c = document.createElement('canvas');
    if (!src || !src.width || !src.height) { list.forEach(function (w) { w(null); }); return; }
    // Nur das Spielbild (mittig im Seitenverhältnis des Kerns), ohne schwarze Ränder
    var ar = 0; try { ar = Number(em.gameManager.getVideoDimensions('aspect')) || 0; } catch (e) { ar = 0; }
    var w = src.width, h = src.height; if (ar > 0) { if (w / h > ar) w = Math.round(h * ar); else h = Math.round(w / ar); }
    c.width = w; c.height = h;
    try { c.getContext('2d').drawImage(src, (src.width - w) / 2, (src.height - h) / 2, w, h, 0, 0, w, h); } catch (e) { list.forEach(function (w) { w(null); }); return; }
    c.toBlob(function (b) {
      if (!b) { list.forEach(function (w) { w(null); }); return; }
      b.arrayBuffer().then(function (ab) { var u = new Uint8Array(ab); list.forEach(function (w) { w(u); }); }, function () { list.forEach(function (w) { w(null); }); });
    }, 'image/png');
  }
  function canvasShot() {
    return new Promise(function (res) {
      var done = false, w = function (u) { if (!done) { done = true; res(u); } };
      grabWaiters.push(w);
      setTimeout(function () { if (!done) grabNow(); }, 1000); // Kern zeichnet ohne requestAnimationFrame: direkt ablesen
    });
  }
  // Fast schwarzes Bild erkennen (alle Stichproben unter 8 von 255)
  function isBlack(png) {
    return createImageBitmap(new Blob([png], { type: 'image/png' })).then(function (img) {
      var c = document.createElement('canvas'); c.width = 32; c.height = 24; var x = c.getContext('2d'); x.drawImage(img, 0, 0, 32, 24);
      var d = x.getImageData(0, 0, 32, 24).data; for (var i = 0; i < d.length; i += 4) if (d[i] > 8 || d[i + 1] > 8 || d[i + 2] > 8) return false;
      return true;
    }, function () { return true; });
  }
  // Bild des Kerns; ist es leer oder schwarz, das Bild vom Canvas nehmen
  function screenshot() {
    var shot = Promise.race([gm().screenshot(), new Promise(function (res) { setTimeout(function () { res(null); }, 2500); })]).catch(function () { return null; });
    return shot.then(function (png) {
      if (!png || !png.length) return canvasShot();
      return isBlack(png).then(function (black) { return black ? canvasShot().then(function (alt) { return alt || png; }) : png; });
    });
  }
  function writeSram(data) {
    try {
      var g = gm(), p = g.getSaveFilePath(), dir = p.substring(0, p.lastIndexOf('/'));
      try { g.FS.mkdirTree(dir); } catch (e) { /* vorhanden */ }
      g.FS.writeFile(p, new Uint8Array(data)); g.loadSaveFiles(); return true;
    } catch (e) { return false; }
  }
  // Disketten und Kassetten laden wie am Original langsam – Hinweis, damit niemand an einen Absturz denkt
  var SLOW_MEDIA = /\.(d64|g64|d71|d81|t64|tap|adf|adz|dms|ipf|hdf|lha|m3u|zip)$/i;
  var SLOW_CORES = ['vice_x64sc', 'vice_x128', 'vice_xvic', 'vice_xplus4', 'vice_xpet', 'puae'];
  function diskHint(core, fileName) {
    if (SLOW_CORES.indexOf(core) === -1 || !SLOW_MEDIA.test(String(fileName || ''))) return;
    var el = document.getElementById('hint');
    var media = L(core === 'puae' ? 'Diskette' : 'Diskette oder Kassette');
    el.textContent = lang === 'en' ? 'The game is loading from ' + media + ' – like on the original this takes up to 40 seconds.' : 'Das Spiel wird von ' + media + ' geladen – wie am Original dauert das bis zu 40 Sekunden.';
    el.hidden = false; setTimeout(function () { el.hidden = true; }, 40000);
  }
  // Manche Browser (z. B. Safari) geben Ton und damit die Emulation erst nach einer Berührung frei.
  // Läuft das Spiel kurz nach dem Start nicht an, „Zum Starten tippen“ anzeigen; die Berührung gibt es frei.
  function frameNum() { try { return gm().getFrameNum(); } catch (e) { return -1; } }
  function ensureRunning() {
    var first = frameNum();
    setTimeout(function () {
      if (frameNum() !== first || (window.EJS_emulator && window.EJS_emulator.paused)) return;
      var el = document.getElementById('msg'); el.textContent = L('Zum Starten tippen'); el.className = 'tap'; el.hidden = false;
      var go = function () {
        el.hidden = true; el.className = '';
        try { var em = window.EJS_emulator, ctx = em.Module && em.Module.AL && em.Module.AL.currentCtx; if (ctx && ctx.audioCtx && ctx.audioCtx.resume) ctx.audioCtx.resume(); em.play(); } catch (e) { /* Emulator setzt selbst fort */ }
      };
      el.addEventListener('pointerdown', go, { once: true }); document.addEventListener('keydown', go, { once: true });
    }, 2500);
  }
  // Läuft ein Spiel 20 Sekunden lang deutlich unter Normaltempo, der App Bescheid geben (Vorschlag: schneller Emulator)
  function watchSpeed() {
    var last = frameNum(), slow = 0;
    var iv = setInterval(function () {
      var em = window.EJS_emulator, n = frameNum(), fps = (n - last) / 5; last = n;
      if (!em || em.paused || n < 0) { slow = 0; return; }
      slow = fps > 0 && fps < 42 ? slow + 1 : 0;
      if (slow >= 4) { clearInterval(iv); post({ rh: 'slow', fps: Math.round(fps) }); }
    }, 5000);
  }
  // Tastenbelegung pro Person (9.6): die App liefert die gespeicherte Belegung für diesen Kern mit.
  // Ohne eigene Belegung gilt der Standard, sofern zuletzt eine andere Person an diesem Gerät gespielt hat.
  // Standardbelegung in der Form, die EmulatorJS speichert (Tastennamen als Tastencodes)
  function normControls(em, c) {
    var out = JSON.parse(JSON.stringify(c));
    for (var i = 0; i < 4; i++) { if (!out[i]) out[i] = {}; for (var j in out[i]) if (out[i][j] && out[i][j].value !== undefined) out[i][j].value = parseInt(em.keyLookup(out[i][j].value), 10); }
    return out;
  }
  function applyControls(m) {
    var em = window.EJS_emulator; if (!em || !em.controls) return;
    var ownerKey = 'rh-ctl-owner-' + m.core, owner = null;
    try { owner = localStorage.getItem(ownerKey); localStorage.setItem(ownerKey, String(m.owner || '')); } catch (e) { /* ohne Speicher */ }
    var next = null, migrate = false;
    if (m.controls && typeof m.controls === 'object') next = m.controls;
    else if (owner !== null && em.defaultControllers) next = em.defaultControllers; // keine (oder zurückgesetzte) Belegung im Konto
    else migrate = true; // erster Start mit 9.6 auf diesem Gerät: eigene Belegung aus dem Gerät ins Konto übernehmen
    if (next) {
      try {
        var c = JSON.parse(JSON.stringify(next)); for (var i = 0; i < 4; i++) if (!c[i]) c[i] = {};
        em.controls = c; em.setupKeys(); if (em.checkGamepadInputs) em.checkGamepadInputs(); em.saveSettings();
      } catch (e) { /* Belegung bleibt wie im Emulator */ }
    }
    var last = JSON.stringify(em.controls), save = em.saveSettings;
    if (migrate && em.defaultControllers && last !== JSON.stringify(normControls(em, em.defaultControllers))) post({ rh: 'controls', core: m.core, controls: JSON.parse(last) });
    em.saveSettings = function () {
      var r = save.apply(em, arguments), now = JSON.stringify(em.controls);
      if (now !== last) { last = now; post({ rh: 'controls', core: m.core, controls: JSON.parse(now) }); }
      return r;
    };
  }
  // Aktuelles Bild für ein Cover (9.6): volles PNG des Kerns, bei schwarzem Bild vom Canvas (10.0); sonst Fehler.
  function coverShot() {
    var em = window.EJS_emulator, wasPaused = em.paused; if (wasPaused) em.play();
    var shot = screenshot();
    return shot.then(function (png) { if (wasPaused) em.pause(); if (!png || !png.length) throw new Error('Kein Bild verfügbar'); return png; }, function (e) { if (wasPaused) em.pause(); throw e; });
  }
  function boot(m) {
    if (booted) return; booted = true;
    if (!/^[a-z0-9_]+$/.test(String(m.core || ''))) { post({ rh: 'error', message: 'Kern unbekannt' }); return; }
    if (m.threads && !self.crossOriginIsolated) { post({ rh: 'error', message: 'Dieses System braucht eine isolierte Seite (Cross-Origin-Isolation). Bitte neu laden.' }); return; }
    var url = URL.createObjectURL(new Blob([m.rom], { type: 'application/octet-stream' }));
    if (m.bios) window.EJS_biosUrl = URL.createObjectURL(new Blob([m.bios], { type: 'application/zip' }));
    pendingSram = m.sram || null; pendingState = m.state || null;
    window.EJS_player = '#game';
    window.EJS_core = m.core;
    window.EJS_gameUrl = url;
    // Dateiname mit Endung: EmulatorJS nutzt ihn bei blob-Adressen als Dateinamen (Arcade: Romset-Name)
    window.EJS_gameName = String(m.fileName || 'spiel').replace(/[#<$+%>!`&*'|{}/\\?"=@:^\r\n]/g, '_');
    window.EJS_gameID = Number(m.gameId) || 0;                 // Netplay verlangt eine Zahl
    window.EJS_netplayServer = location.origin + '/netplay';  // lokaler Netplay-Server (Name laut loader.js)
    window.EJS_pathtodata = '/_emu/ejs/';
    window.EJS_startOnLoaded = true;
    window.EJS_DEBUG_XX = true;            // unminifizierte Quellen aus dem npm-Paket verwenden
    // DOSBox Pure: Spielstände ausdrücklich einschalten (Speicherplätze und automatisches Speichern beim Beenden)
    if (m.core === 'dosbox_pure') window.EJS_defaultOptions = { dosbox_pure_savestate: 'on' };
    window.EJS_threads = !!m.threads;      // PPSSPP und DOSBox Pure benötigen Threads (SharedArrayBuffer)
    window.EJS_disableDatabases = true;
    lang = m.lang === 'en-US' ? 'en' : 'de';
    if (lang === 'de') window.EJS_language = 'de-GER'; // Englisch ist die eingebaute Sprache von EmulatorJS
    document.documentElement.lang = lang;
    window.EJS_color = '#7AA2D6';
    window.EJS_Buttons = { saveState: false, loadState: false, quickSave: false, quickLoad: false, saveSavFiles: false, loadSavFiles: false, netplay: !!m.netplay, cacheManager: false, exitEmulation: false, screenRecord: false };
    window.EJS_onGameStart = function () {
      started = true; msg('');
      if (pendingSram) writeSram(pendingSram);
      if (pendingState) { try { gm().loadState(new Uint8Array(pendingState)); } catch (e) { post({ rh: 'error', message: 'Spielstand konnte nicht geladen werden' }); } }
      applyControls(m);
      post({ rh: 'started', crossOriginIsolated: !!self.crossOriginIsolated });
      diskHint(m.core, m.fileName);
      ensureRunning();
      watchSpeed();
    };
    msg(L('Lade Emulator …'));
    var s = document.createElement('script'); s.src = '/_emu/ejs/loader.js';
    s.onerror = function () { post({ rh: 'error', message: 'Emulator-Dateien fehlen – Admin: Emulatoren laden' }); msg(L('Emulator-Dateien fehlen.')); };
    document.body.appendChild(s);
    // Startfehler von EmulatorJS erkennen und an die App melden
    var watch = setInterval(function () {
      var em = window.EJS_emulator;
      if (started) { clearInterval(watch); return; }
      if (em && em.failedToStart) {
        clearInterval(watch);
        var t = document.querySelector('.ejs_loading_text');
        post({ rh: 'error', message: 'Das Spiel konnte nicht gestartet werden' + (t && t.innerText ? ': ' + t.innerText : '') });
      }
    }, 1000);
  }
  window.addEventListener('message', function (e) {
    if (appOrigins.indexOf(e.origin) === -1 || e.source !== parent) return; // nur die eigene App
    var m = e.data || {};
    if (m.rh === 'start') { boot(m); return; }
    if (!started) { if (m.id) post({ rh: 'reply', id: m.id, error: 'Spiel läuft noch nicht' }); return; }
    var g = gm();
    try {
      if (m.rh === 'save') {
        var state, sram;
        getStateRetry(5).then(function (st) { state = st; sram = g.getSaveFile(); return thumb(); }).then(function (t) {
          var out = { rh: 'reply', id: m.id, state: state.buffer, sram: sram ? new Uint8Array(sram).buffer : null, thumb: t };
          post(out, [state.buffer].concat(out.sram ? [out.sram] : []));
        }, function (err) { post({ rh: 'reply', id: m.id, error: 'Zustand nicht verfügbar: ' + (err && err.message || err) }); });
      } else if (m.rh === 'load') {
        g.loadState(new Uint8Array(m.state)); window.EJS_emulator.play(); post({ rh: 'reply', id: m.id, ok: true });
      } else if (m.rh === 'cover') {
        coverShot().then(function (png) { var buf = new Uint8Array(png).buffer; post({ rh: 'reply', id: m.id, png: buf }, [buf]); }, function (err) { post({ rh: 'reply', id: m.id, error: String(err && err.message || err) }); });
      } else if (m.rh === 'pad') {
        // Eingabe eines Handy-Controllers (Couch-Modus): Spieler = Slot, Taste = RetroArch-Joypad-Index
        g.simulateInput(Math.max(0, Math.min(3, Number(m.slot) || 0)), Number(m.button), Number(m.value));
      } else if (m.rh === 'pause') { window.EJS_emulator.pause(); post({ rh: 'reply', id: m.id, ok: true }); }
      else if (m.rh === 'resume') { window.EJS_emulator.play(); post({ rh: 'reply', id: m.id, ok: true }); }
    } catch (err) { if (m.id) post({ rh: 'reply', id: m.id, error: String(err && err.message || err) }); }
  });
  post({ rh: 'ready', crossOriginIsolated: !!self.crossOriginIsolated });
}());
