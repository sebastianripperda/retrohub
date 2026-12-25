/* RetroHub 9.6.0 – Fernseher-Modus: Bedienung mit Gamepad und Pfeiltasten.
   Fragt die Gamepad-API ab und bewegt den Fokus räumlich zwischen Knöpfen und Links.
   Die App übergibt ihre Funktionen über RetroHubTV.init(hooks); hier entsteht kein eigener Zustand im Server. */
(function () {
  'use strict';
  var BTN = { A: 0, B: 1, X: 2, Y: 3, SELECT: 8, START: 9, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 };
  var DIRS = { UP: [0, -1], DOWN: [0, 1], LEFT: [-1, 0], RIGHT: [1, 0] };
  var hooks = null, prev = {}, held = {}, combo = 0, polling = false;

  function focusables(root) {
    return Array.prototype.slice.call(root.querySelectorAll('button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])')).filter(function (el) {
      if (el.disabled || el.closest('[hidden]') || el.closest('.sr-only')) return false;
      var r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0;
    });
  }
  function scope() {
    var d = document.querySelector('dialog[open]:not(#player)'); if (d) return d;
    return document.body;
  }
  // Nächstes Element in Blickrichtung: Abstand der Mittelpunkte, Abweichung quer zur Richtung zählt doppelt
  function move(dir) {
    var list = focusables(scope()), cur = document.activeElement, d = DIRS[dir];
    if (!list.length) return;
    if (!cur || list.indexOf(cur) === -1) { list[0].focus(); return; }
    var a = cur.getBoundingClientRect(), ax = a.left + a.width / 2, ay = a.top + a.height / 2, best = null, bestScore = Infinity;
    list.forEach(function (el) {
      if (el === cur) return;
      var r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, dx = x - ax, dy = y - ay;
      var along = dx * d[0] + dy * d[1]; if (along <= 4) return;
      var across = Math.abs(dx * d[1] + dy * d[0]), score = along + across * 2;
      if (score < bestScore) { bestScore = score; best = el; }
    });
    if (best) { best.focus({ preventScroll: true }); best.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: hooks.reduceMotion() ? 'auto' : 'smooth' }); }
  }
  function press(name) {
    var el = document.activeElement;
    if (DIRS[name]) { move(name); return; }
    if (name === 'A') { if (el && el !== document.body && el.click) el.click(); return; }
    if (name === 'B') { hooks.back(); return; }
    if (name === 'Y') { hooks.fav(el); return; }
    if (name === 'START') hooks.menu();
  }

  function readPad() {
    var pads = navigator.getGamepads ? navigator.getGamepads() : [], st = {};
    for (var i = 0; i < pads.length; i++) {
      var p = pads[i]; if (!p || !p.connected) continue;
      Object.keys(BTN).forEach(function (k) { var b = p.buttons[BTN[k]]; if (b && (b.pressed || b.value > 0.5)) st[k] = true; });
      var x = p.axes[0] || 0, y = p.axes[1] || 0;
      if (x < -0.6) st.LEFT = true; if (x > 0.6) st.RIGHT = true; if (y < -0.6) st.UP = true; if (y > 0.6) st.DOWN = true;
    }
    return st;
  }
  function loop() {
    var st = readPad(), t = performance.now(), any = false;
    Object.keys(st).forEach(function (k) { if (!prev[k]) any = true; });
    if (hooks.playerOpen()) {
      // Im Spiel gehört das Gamepad dem Emulator; nur Select + Start (eine halbe Sekunde) führt zurück
      if (hooks.isOn() && st.SELECT && st.START) { if (!combo) combo = t; else if (t - combo > 500) { combo = 0; hooks.closePlayer(); } } else combo = 0;
    } else {
      if (any && !hooks.isOn()) { hooks.autoEnter(); held = {}; } // der Druck, der den Modus startet, löst nichts weiter aus
      else if (hooks.isOn()) {
        Object.keys(st).forEach(function (k) {
          if (!prev[k]) { press(k); held[k] = t + 380; } // erster Druck, dann Wiederholung beim Halten (nur Richtungen)
          else if (DIRS[k] && t >= held[k]) { press(k); held[k] = t + 120; }
        });
      }
    }
    prev = st;
    if (polling) requestAnimationFrame(loop);
  }
  function startPolling() { if (polling) return; polling = true; requestAnimationFrame(loop); }

  window.RetroHubTV = {
    init: function (h) {
      hooks = h;
      window.addEventListener('gamepadconnected', startPolling);
      if (navigator.getGamepads) { var p = navigator.getGamepads(); for (var i = 0; i < p.length; i++) if (p[i]) { startPolling(); break; } }
      // Pfeiltasten im Fernseher-Modus: gleiche räumliche Navigation wie mit dem Steuerkreuz
      document.addEventListener('keydown', function (e) {
        if (!document.body.classList.contains('tv') || hooks.playerOpen() || e.altKey || e.ctrlKey || e.metaKey) return;
        var t = document.activeElement, typing = t && /INPUT|TEXTAREA|SELECT/.test(t.tagName) && t.type !== 'radio' && t.type !== 'checkbox';
        var k = { ArrowUp: 'UP', ArrowDown: 'DOWN', ArrowLeft: 'LEFT', ArrowRight: 'RIGHT' }[e.key];
        if (k && !typing) { e.preventDefault(); move(k); }
      });
      // Maus oder Touch beenden einen automatisch gestarteten Fernseher-Modus
      document.addEventListener('pointerdown', function (e) { if (e.pointerType === 'mouse' || e.pointerType === 'touch') hooks.pointer(); }, true);
    },
    move: move
  };
}());
