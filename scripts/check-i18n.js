#!/usr/bin/env node
'use strict';
/* Prüft die englische Übersetzung (10.0), aufgerufen von check.sh.
   1. web/assets/i18n/en.json: gültiges JSON, keine leeren Werte, gleiche Platzhalter {0} … in Schlüssel und Wert.
   2. Deutsche Texte in App, Fernseher-Modus und Seiten müssen in en.json vorkommen (als Schlüssel oder Teil eines Musters).
      Gesucht wird in Zeichenketten der Quelltexte; Text zwischen HTML-Tags zählt, Klassen und Adressen nicht.
   Neue Oberflächentexte brauchen also immer einen Eintrag in en.json. */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const en = JSON.parse(fs.readFileSync(path.join(root, 'web/assets/i18n/en.json'), 'utf8'));
let bad = 0;
const ph = (s) => (s.match(/\{\d+\}/g) || []).sort().join();
for (const [k, v] of Object.entries(en)) {
  if (typeof v !== 'string' || !v.trim()) { console.log('en.json: leerer Wert für „' + k + '“'); bad++; }
  else if (ph(k) !== ph(v)) { console.log('en.json: Platzhalter passen nicht: „' + k + '“'); bad++; }
}
// Alle festen Textteile der Schlüssel (Muster an den Platzhaltern getrennt)
const norm = (s) => s.replace(/\s+/g, ' ').trim();
const parts = new Set();
for (const k of Object.keys(en)) { parts.add(norm(k)); for (const p of k.split(/\{\d+\}/)) if (norm(p)) parts.add(norm(p)); }
const covered = (seg) => parts.has(seg) || [...parts].some((p) => p.includes(seg));
const GERMAN = /[äöüÄÖÜß„“]|\b(der|die|das|den|dem|und|oder|nicht|ist|sind|wird|werden|mit|für|bitte|kein|keine|noch|vom|zum|zur|auf|bei|aus|ein|eine|dein|deine|hier|jetzt|alle|neu|neue|Spiel|Spiele|Konto|Sicherung)\b/;
const IGNORE = new Set(['Deutsch', 'Sprache / Language', 'RetroHub']);
function segments(lit) {
  let s = lit.replace(/\\n/g, ' ');
  if (s.startsWith('>')) s = s.slice(1);
  const lt = s.indexOf('<'), gt = s.indexOf('>');
  if (gt !== -1 && (lt === -1 || gt < lt) && /^\s*("|[\w-]+=|\/|\s)/.test(s)) s = s.slice(gt + 1); // beginnt mitten in einem Tag
  s = s.replace(/<[^>]*>/g, '\u0000');
  const open = s.lastIndexOf('<'); if (open !== -1) s = s.slice(0, open); // endet mitten in einem Tag
  return s.split('\u0000').map(norm).filter(Boolean);
}
function scan(file, html) {
  const src = fs.readFileSync(path.join(root, file), 'utf8');
  let lits = [];
  if (html) lits = [src.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<!--[\s\S]*?-->/g, '')];
  else {
    const re = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|'((?:\\.|[^'\\\n])*)'/g; let m;
    while ((m = re.exec(src))) if (m[1] !== undefined) lits.push(m[1].replace(/\\'/g, "'"));
  }
  const attrRe = /\b(?:aria-label|title|placeholder|alt|label)="([^"]*)"/g;
  for (const lit of lits) {
    const segs = segments(lit); let a;
    while ((a = attrRe.exec(lit))) segs.push(norm(a[1]));
    for (const seg of segs) {
      if (!GERMAN.test(seg) || IGNORE.has(seg) || /^[\w.-]+$/.test(seg) && !/[äöüß]/.test(seg)) continue;
      if (!covered(seg)) { console.log(file + ': ohne Übersetzung: „' + seg.slice(0, 100) + '“'); bad++; }
    }
  }
}
['web/assets/app.js', 'web/assets/tv.js'].forEach((f) => scan(f, false));
['web/index.html', 'web/404.html', 'web/offline.html'].forEach((f) => scan(f, true));
if (bad) { console.log(bad + ' Probleme mit der Übersetzung (web/assets/i18n/en.json)'); process.exit(1); }
console.log('Übersetzung vollständig (' + Object.keys(en).length + ' Einträge).');
