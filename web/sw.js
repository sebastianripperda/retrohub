/* RetroHub 10.2.1 – Service Worker (9.7): macht RetroHub installierbar und zeigt ohne Verbindung eine eigene Seite.
   Er hält nur die Seite „nicht erreichbar“ und ihre Dateien vor. API, WebSocket, Spiele und Emulator laufen nie über ihn. */
'use strict';
const V = '10.2.1';
const CACHE = 'rh-shell-' + V;
const SHELL = ['/offline.html', '/assets/app.css?v=' + V, '/assets/theme.js?v=' + V, '/assets/i18n.js?v=' + V, '/assets/i18n/en.json?v=' + V, '/assets/favicon.svg', '/assets/icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  // Nur eigene, ältere Seiten-Speicher löschen; Spiele (rh-games-*) gehören der App
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('rh-shell-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    // Immer zuerst das Netz (Anmelde-Portal, neue Version); nur wenn es fehlt, die eigene Seite
    e.respondWith(fetch(req).catch(() => caches.match('/offline.html')));
    return;
  }
  if (SHELL.includes(url.pathname + url.search)) e.respondWith(fetch(req).catch(() => caches.match(req)));
});
