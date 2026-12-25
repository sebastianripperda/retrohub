'use strict';
// Spielebibliothek: Datenzugriff, Pfade, Systeme, Ansichten und Altersfreigabe
const fs = require('fs');
const path = require('path');
const { DATA } = require('./config');
const { D, clean, RATINGS, displayOf } = require('./core');
const { fail } = require('./http');

/* ---------- Spielebibliothek (Emulatoren) ---------- */
const { SYSTEMS: SYS_LIST, BY_KEY: SYS, checkHeader } = require('./systems');
const LIB_DIR = path.join(DATA, 'library');
const BIOS_DIR = path.join(DATA, 'bios');
const IMPORT_DIR = process.env.RETROHUB_IMPORT || '/srv/retrohub-import';
const EMU_MANIFEST = path.join(DATA, 'emu-manifest.json');
const safeName = (n) => String(n || 'datei').replace(/[\\/\u0000-\u001f]/g, '_').replace(/^\.+/, '_').slice(0, 120) || 'datei';
const extOf = (n) => { const m = /\.[A-Za-z0-9]{1,6}$/.exec(String(n)); return m ? m[0].toLowerCase() : ''; };
function installedCores() {
  let pk = []; try { pk = JSON.parse(fs.readFileSync(EMU_MANIFEST, 'utf8')).packages || []; } catch (e) { pk = []; }
  return { ui: pk.some((p) => p.id === 'emulatorjs'), cores: new Set(pk.map((p) => p.core).filter(Boolean)) };
}
const biosFile = (k) => path.join(BIOS_DIR, k + '.bin');
function biosMeta(k) { try { return JSON.parse(fs.readFileSync(path.join(BIOS_DIR, k + '.json'), 'utf8')); } catch (e) { return null; } }
function sysView(s, ic) {
  ic = ic || installedCores(); const bm = biosMeta(s.key);
  const coreOk = ic.ui && ic.cores.has(s.core);
  return { key: s.key, name: s.name, maker: s.maker, core: s.core, exts: s.exts, maxMB: s.maxMB, players: s.players, bios: s.bios || null, biosHint: s.biosHint || null, biosInstalled: !!bm, biosFile: bm ? bm.filename : null, threads: !!s.threads, noStates: !!s.noStates, altCore: s.altCore || null, altReady: !!(s.altCore && ic.ui && ic.cores.has(s.altCore)), experimental: s.experimental || null, archiveIsGame: !!s.archiveIsGame, coreInstalled: coreOk, ready: coreOk && (s.bios !== 'required' || !!bm) };
}
function lib() { if (!D().library) D().library = {}; return D().library; }
// Altersfreigabe: Kinder sehen nur eingestufte Spiele bis zu ihrer Freigabegrenze (nicht eingestufte bleiben verborgen)
function canSee(u, g) { if (!u || u.role !== 'child') return true; const max = RATINGS.includes(u.maxRating) ? u.maxRating : 6; return g.rating !== null && g.rating !== undefined && g.rating <= max; }
function visibleGame(u, id) { const g = findGame(id); if (!canSee(u, g)) fail(403, 'Dieses Spiel ist für dein Profil nicht freigegeben'); return g; }
const COVER_DIR = () => path.join(LIB_DIR, 'covers');
const MULTIDISC = ['psx', 'segaCD', 'segaSaturn', 'pce', 'pcfx', '3do'];
const MULTIFLOPPY = { c64: ['.d64', '.g64', '.t64', '.tap'], c128: ['.d64', '.d71', '.d81'], vic20: ['.d64', '.tap'], plus4: ['.d64', '.tap'], pet: ['.d64', '.tap'], amiga: ['.adf', '.adz', '.dms', '.ipf'] };
function discFiles(g) {
  if (g.files.some((f) => extOf(f.name) === '.m3u')) return [];
  if (MULTIFLOPPY[g.system]) { const fl = g.files.filter((f) => MULTIFLOPPY[g.system].includes(extOf(f.name))); return fl.length > 1 ? fl.sort((a, b) => a.name.localeCompare(b.name, 'de', { numeric: true })) : []; }
  if (!MULTIDISC.includes(g.system)) return [];
  let d = g.files.filter((f) => ['.cue', '.ccd', '.chd', '.pbp'].includes(extOf(f.name)));
  if (!d.length) d = g.files.filter((f) => ['.iso', '.cso'].includes(extOf(f.name)));
  return d.sort((a, b) => a.name.localeCompare(b.name, 'de', { numeric: true }));
}
function gameView(g, ic) {
  const s = SYS[g.system]; const sv = s ? sysView(s, ic) : null;
  return { id: g.id, title: g.title, system: g.system, systemName: s ? s.name : g.system, desc: g.desc || '', year: g.year || null, genre: g.genre || '', rating: g.rating === undefined ? null : g.rating, cover: g.cover ? g.cover.v : null, coverThumb: !!(g.cover && g.cover.thumb), discs: discFiles(g).length || null, players: g.players || (s ? Math.min(s.players, 4) : 1), files: g.files.map((f) => ({ name: f.name, size: f.size, src: f.src })), size: g.files.reduce((a, f) => a + f.size, 0), addedAt: g.addedAt, addedBy: displayOf(g.addedBy), collections: g.collections || [], ready: !!(sv && sv.ready) };
}
function within(base, p) { const r = path.resolve(base, p); return r === base || r.startsWith(base + path.sep) ? r : null; }
function filePath(f) {
  if (f.src === 'folder') { const r = within(path.resolve(IMPORT_DIR), f.path); if (!r) fail(400, 'Ungültiger Pfad'); return r; }
  return path.join(LIB_DIR, f.path);
}
function findGame(id) { const g = lib()[String(Number(id))]; if (!g) fail(404, 'Spiel nicht gefunden'); return g; }
function newGame(u, sys, title, extra) {
  D().librarySeq = (D().librarySeq || 0) + 1; const id = D().librarySeq;
  const g = { id, title: clean(title, 60) || 'Spiel ' + id, system: sys.key, desc: clean(extra.desc, 300), players: Math.max(1, Math.min(sys.players, Number(extra.players) || 1)), files: [], addedBy: u.id, addedAt: new Date().toISOString() };
  lib()[String(id)] = g; return g;
}
function shaExists(sha) { for (const g of Object.values(lib())) for (const f of g.files) if (f.sha256 === sha) return g; return null; }
/* Sammlungen (9.5): eigene Sammlungen der Admins; Zuordnung am Spiel (g.collections) */
function collections() { if (!D().collections) D().collections = {}; return D().collections; }

module.exports = {
  SYS_LIST, SYS, checkHeader, LIB_DIR, BIOS_DIR, IMPORT_DIR, safeName, extOf, installedCores, biosFile, biosMeta, sysView,
  lib, canSee, visibleGame, COVER_DIR, discFiles, gameView, within, filePath, findGame, newGame, shaExists, collections
};
