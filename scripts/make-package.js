#!/usr/bin/env node
'use strict';
/* Signiertes Update-Paket (.rhpkg) bauen – aufgerufen von build-release.sh.
   Aufruf: node scripts/make-package.js <release-ordner> <ausgabe.rhpkg>
   Schlüssel (Ed25519, PEM): RETROHUB_SIGNING_KEY_FILE=<datei> oder RETROHUB_SIGNING_KEY=<PEM-Text> (GitHub-Secret).
   Ohne Schlüssel: Exitcode 3, das Release-Archiv entsteht trotzdem. Inhalt der Nutzlast wie bei install.sh --update. */
const fs = require('fs'), path = require('path'), crypto = require('crypto'), os = require('os');
const { execFileSync } = require('child_process');

const [dir, out] = process.argv.slice(2);
if (!dir || !out) { console.error('Aufruf: make-package.js <release-ordner> <ausgabe.rhpkg>'); process.exit(2); }
let pem = process.env.RETROHUB_SIGNING_KEY || '';
if (!pem && process.env.RETROHUB_SIGNING_KEY_FILE) pem = fs.readFileSync(process.env.RETROHUB_SIGNING_KEY_FILE, 'utf8');
if (!pem.trim()) { console.error('Kein Signaturschlüssel – Update-Paket wird nicht gebaut.'); process.exit(3); }
const key = crypto.createPrivateKey(pem);
if (key.asymmetricKeyType !== 'ed25519') { console.error('Signaturschlüssel muss Ed25519 sein.'); process.exit(2); }

const root = path.resolve(dir), version = fs.readFileSync(path.join(root, 'VERSION'), 'utf8').trim();
// Öffentlicher Schlüssel im Paket muss zum Signaturschlüssel passen, sonst nimmt der Container das nächste Paket nicht an
const pubFile = path.join(root, 'lib', 'update-pubkey.pem');
const pub = crypto.createPublicKey(key).export({ type: 'spki', format: 'pem' });
if (!fs.existsSync(pubFile) || crypto.createPublicKey(fs.readFileSync(pubFile, 'utf8')).export({ type: 'spki', format: 'pem' }) !== pub) {
  console.error('lib/update-pubkey.pem passt nicht zum Signaturschlüssel.'); process.exit(2);
}
const epoch = process.env.SOURCE_DATE_EPOCH || String(Math.floor(Date.now() / 1000));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rhpkg-'));
try {
  const items = ['web', 'lib', 'nginx', 'server', 'tools', 'games', 'systemd', 'tests', 'emu', 'VERSION', 'README.md'];
  execFileSync('tar', ['--owner=0', '--group=0', '--numeric-owner', '--sort=name', '--mtime=@' + epoch, '-czf', path.join(tmp, 'payload.tar.gz'), '-C', root].concat(items), { stdio: 'inherit' });
  const payload = fs.readFileSync(path.join(tmp, 'payload.tar.gz'));
  // Änderungen: Aufzählungspunkte des Abschnitts dieser Version aus CHANGELOG.md
  let changes = [];
  try {
    const cl = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8').split('\n'); const i = cl.indexOf('## ' + version);
    if (i >= 0) for (let j = i + 1; j < cl.length && !cl[j].startsWith('## '); j++) if (cl[j].startsWith('- ')) changes.push(cl[j].slice(2).replace(/\*\*/g, '').trim());
  } catch (e) { changes = []; }
  const manifest = Buffer.from(JSON.stringify({ name: 'retrohub', version, created: new Date(Number(epoch) * 1000).toISOString(), requiresInstaller: process.env.RETROHUB_REQUIRES_INSTALLER === '1',
    payload: { sha256: crypto.createHash('sha256').update(payload).digest('hex'), size: payload.length }, changes: changes.slice(0, 40) }, null, 1));
  fs.writeFileSync(path.join(tmp, 'manifest.json'), manifest);
  fs.writeFileSync(path.join(tmp, 'manifest.sig'), crypto.sign(null, manifest, key).toString('base64') + '\n');
  execFileSync('tar', ['--format=ustar', '--owner=0', '--group=0', '--numeric-owner', '--mtime=@' + epoch, '-cf', path.resolve(out), '-C', tmp, 'manifest.json', 'manifest.sig', 'payload.tar.gz'], { stdio: 'inherit' });
  console.log('Update-Paket: ' + out + ' (' + Math.round(fs.statSync(out).size / 1024) + ' KB, ' + changes.length + ' Änderungen)');
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
