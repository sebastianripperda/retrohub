'use strict';
// Feste Pfade und Einstellungen aus der Umgebung (einmal beim Start gelesen)
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const VERSION = (() => { try { return fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim(); } catch (e) { return '10.4.0'; } })();
const DATA = process.env.RETROHUB_DATA || '/var/lib/retrohub';
const PORT = Number(process.env.RETROHUB_PORT || 3000);
const BIND = process.env.RETROHUB_BIND || '127.0.0.1';
const DB_DIR = path.join(DATA, 'data');
const SETUP_FILE = path.join(DB_DIR, 'setup-code');
const SOURCES = process.env.RETROHUB_SOURCES || path.join(ROOT, 'games', 'sources.json');
const GAMES_TOOL = path.join(ROOT, 'tools', 'retrohub-games.js');
const SAVE_DIR = path.join(DB_DIR, 'saves');
const SESSION_DAYS = 30;
/* Anmeldung über einen vorgeschalteten Anmelde-Proxy (z. B. Caddy forward_auth, Authelia). Nur aktiv mit RETROHUB_REMOTE_USER=1;
   welcher Proxy den Header setzen darf, entscheidet nginx (snippets/retrohub-remote-user.conf). */
const REMOTE_USER = process.env.RETROHUB_REMOTE_USER === '1';
const PORTAL_URL = /^https?:\/\/[^\s"'<>]+$/.test(process.env.RETROHUB_PORTAL_URL || '') ? process.env.RETROHUB_PORTAL_URL : null;
const PORTAL_NAME = String(process.env.RETROHUB_PORTAL_NAME || 'Anmelde-Portal').replace(/[<>"]/g, '').trim().slice(0, 40) || 'Anmelde-Portal';
// Lese-Schlüssel für Portal-Kacheln (9.5.1): nur GET /api/portal/summary und Cover, Schlüssel aus Datei (nie aus der Umgebung)
const PORTAL_KEYFILE = process.env.RETROHUB_PORTAL_API_KEYFILE || '/etc/retrohub/portal-api.key';
const PORTAL_API_FROM = String(process.env.RETROHUB_PORTAL_API_FROM || '').trim();
const PORTAL_KEY_HASH = (() => { try { const k = fs.readFileSync(PORTAL_KEYFILE, 'utf8').trim(); return k.length >= 32 ? crypto.createHash('sha256').update(k).digest() : null; } catch (e) { return null; } })();
// Steuer-Schlüssel (10.4): nur Zeit-Anfragen beantworten und Familiensperre setzen; optional, ohne Datei aus
const PORTAL_CTRL_KEYFILE = process.env.RETROHUB_PORTAL_CONTROL_KEYFILE || '/etc/retrohub/portal-control.key';
const PORTAL_CTRL_HASH = (() => { try { const k = fs.readFileSync(PORTAL_CTRL_KEYFILE, 'utf8').trim(); return k.length >= 32 ? crypto.createHash('sha256').update(k).digest() : null; } catch (e) { return null; } })();
/* Portal-Namen, die nie automatisch angemeldet oder angelegt werden (z. B. technische Konten wie „admin“) */
const PORTAL_SKIP = new Set(String(process.env.RETROHUB_REMOTE_SKIP || '').toLowerCase().split(/[\s,]+/).filter(Boolean));

module.exports = {
  VERSION, DATA, PORT, BIND, DB_DIR, SETUP_FILE, SOURCES, GAMES_TOOL, SAVE_DIR, SESSION_DAYS,
  REMOTE_USER, PORTAL_URL, PORTAL_NAME, PORTAL_API_FROM, PORTAL_KEY_HASH, PORTAL_CTRL_HASH, PORTAL_SKIP
};
