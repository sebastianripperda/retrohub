/* RetroHub 10.2.0 – Sprache der Oberfläche (10.0). Läuft vor app.js.
   Die App schreibt deutsche Texte. Ist Englisch gewählt, übersetzt dieses Skript alles, was im Dokument erscheint
   (Textknoten und die Attribute aria-label, title, placeholder, alt, label), über i18n/en.json: deutscher Text → englischer.
   Schlüssel mit {0}, {1} … sind Muster für Texte mit Werten. Fehlt ein Eintrag, bleibt der deutsche Text stehen.
   Bereiche mit translate="no" (Spieltitel, Namen, Chat) werden nie angefasst. */
(function () {
  'use strict';
  var V = '10.2.0';
  var ATTRS = ['aria-label', 'title', 'placeholder', 'alt', 'label'];
  var root = document.documentElement;
  function read(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }
  function browserLang() { var l = (navigator.languages && navigator.languages[0]) || navigator.language || 'de'; return /^de\b/i.test(l) ? 'de' : 'en'; }
  var choice = read('rh.lang'); if (choice !== 'de' && choice !== 'en') choice = 'auto';
  var lang = choice === 'auto' ? browserLang() : choice;
  var dict = null, pats = [], outs = Object.create(null), done = typeof WeakMap === 'function' ? new WeakMap() : null;
  var missing = read('rh.i18nDebug') === true ? Object.create(null) : null;
  root.lang = lang;

  function compile(d) {
    dict = Object.create(null);
    Object.keys(d).forEach(function (k) {
      if (k.indexOf('{') === -1) { dict[k] = d[k]; return; }
      var idx = [], lit = '';
      var src = k.split(/(\{\d+\})/).map(function (p) {
        var m = /^\{(\d+)\}$/.exec(p);
        if (m) { idx.push(m[1]); return '([\\s\\S]*?)'; }
        lit += p; return p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      }).join('');
      // Muster ohne nennenswerten festen Text würden alles treffen
      if (lit.replace(/[^A-Za-zÄÖÜäöüß]/g, '').length < 2) return;
      pats.push({ re: new RegExp('^' + src + '$'), idx: idx, to: d[k], len: lit.length });
    });
    pats.sort(function (a, b) { return b.len - a.len; }); // genauere Muster zuerst
  }
  function lookup(n, depth) {
    var r = dict[n];
    if (r !== undefined) return r;
    if (depth > 2) return undefined;
    for (var i = 0; i < pats.length; i++) {
      var p = pats[i], m = p.re.exec(n);
      if (!m) continue;
      var val = {}; p.idx.forEach(function (k, j) { var v = m[j + 1], t = lookup(v.trim(), depth + 1); val[k] = t === undefined ? v : v.replace(v.trim(), t); });
      return p.to.replace(/\{(\d+)\}/g, function (a, k) { return val[k] !== undefined ? val[k] : a; });
    }
    return undefined;
  }
  // Übersetzt einen Text; führende und folgende Leerzeichen bleiben erhalten
  function tr(s) {
    if (!dict || typeof s !== 'string') return s;
    var m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s), core = m[2];
    if (!core || !/[A-Za-zÄÖÜäöüß]/.test(core)) return s;
    var n = core.replace(/\s+/g, ' '), r = lookup(n, 0);
    if (r === undefined) { if (missing && !outs[n] && /[a-zäöüß]{2}/.test(n)) missing[n] = (missing[n] || 0) + 1; return s; }
    outs[r] = 1; // schon übersetzt: beim erneuten Durchlauf nicht als fehlend melden
    return m[1] + r + m[3];
  }
  function skipEl(el) { var t = el.tagName; return t === 'SCRIPT' || t === 'STYLE' || t === 'TEXTAREA' || t === 'CODE' || el.getAttribute('translate') === 'no'; }
  function inSkipped(n) { var el = n.nodeType === 1 ? n : n.parentNode; for (; el && el.nodeType === 1; el = el.parentNode) if (skipEl(el)) return true; return false; }
  function doText(n) {
    var v = n.nodeValue; if (done && done.get(n) === v) return;
    var t = tr(v); if (t !== v) n.nodeValue = t; if (done) done.set(n, t);
  }
  function doAttrs(el) {
    for (var i = 0; i < ATTRS.length; i++) {
      var a = ATTRS[i], v = el.getAttribute(a);
      if (v && (a !== 'label' || el.tagName === 'OPTGROUP' || el.tagName === 'OPTION')) { var t = tr(v); if (t !== v) el.setAttribute(a, t); }
    }
  }
  function walk(node) {
    if (node.nodeType === 3) { doText(node); return; }
    if (node.nodeType !== 1 || skipEl(node)) return;
    doAttrs(node);
    var tw = document.createTreeWalker(node, 5, { acceptNode: function (x) { return x.nodeType === 1 && skipEl(x) ? 2 : 1; } });
    for (var x = tw.nextNode(); x; x = tw.nextNode()) { if (x.nodeType === 3) doText(x); else doAttrs(x); }
  }
  function start() {
    walk(root);
    new MutationObserver(function (list) {
      list.forEach(function (r) {
        if (r.type === 'childList') { for (var i = 0; i < r.addedNodes.length; i++) { var a = r.addedNodes[i]; if (!inSkipped(a.parentNode || a)) walk(a); } }
        else if (r.type === 'characterData') { if (!inSkipped(r.target)) doText(r.target); }
        else if (r.type === 'attributes' && !inSkipped(r.target)) doAttrs(r.target);
      });
    }).observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }
  // Rückfragen des Browsers laufen nicht durchs Dokument
  if (lang !== 'de') {
    var rc = window.confirm, rp = window.prompt, ra = window.alert;
    window.confirm = function (m) { return rc.call(window, tr(String(m))); };
    window.prompt = function (m, d) { return rp.call(window, tr(String(m)), d); };
    window.alert = function (m) { return ra.call(window, tr(String(m))); };
    root.classList.add('i18n-wait');
    var show = function () { root.classList.remove('i18n-wait'); };
    setTimeout(show, 4000); // ohne Übersetzung lieber deutsch als gar nichts
    fetch('/assets/i18n/' + lang + '.json?v=' + V, { credentials: 'same-origin' }).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (d) {
        compile(d);
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { start(); show(); }); else { start(); show(); }
      }).catch(show);
  }
  window.RH_I18N = {
    lang: lang, choice: choice, tr: tr,
    locale: lang === 'en' ? 'en-GB' : 'de-DE',
    emuLang: lang === 'en' ? 'en-US' : 'de-GER',
    // Wahl merken; true, wenn sich die angezeigte Sprache ändert (dann neu laden)
    set: function (c) { if (c !== 'de' && c !== 'en') c = 'auto'; try { localStorage.setItem('rh.lang', JSON.stringify(c)); } catch (e) { /* ohne Speicher */ } return (c === 'auto' ? browserLang() : c) !== lang; },
    missing: function () { return missing ? Object.keys(missing).sort() : null; }
  };
}());
