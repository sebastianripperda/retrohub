#!/usr/bin/env bash
# RetroHub – statische Prüfungen (ShellCheck, JavaScript-Syntax, CSS, Versionsangaben)
set -Eeuo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd); cd "${ROOT}"
command -v shellcheck >/dev/null || { echo "shellcheck fehlt – bitte installieren (z. B. apt install shellcheck)." >&2; exit 2; }
[[ -d node_modules/css-tree ]] || { echo "Entwicklungswerkzeuge fehlen – bitte zuerst im Projektordner 'npm ci' ausführen." >&2; exit 2; }
echo "==> ShellCheck"
shellcheck install.sh lib/*.sh tools/*.sh scripts/*.sh
echo "==> JavaScript-Syntax"
find server tools web emu tests scripts \( -name '*.js' -o -name '*.mjs' \) -not -path '*/node_modules/*' -print0 | xargs -0 -n1 node --check
echo "==> CSS"
node -e "const t=require('css-tree');const e=[];t.parse(require('fs').readFileSync('web/assets/app.css','utf8'),{onParseError:x=>e.push(x.message)});if(e.length){console.error(e);process.exit(1)}"
echo "==> JSON"
node -e "for (const f of ['games/sources.json','package.json','server/package.json','web/manifest.webmanifest','web/assets/i18n/en.json']) JSON.parse(require('fs').readFileSync(f,'utf8'))"
echo "==> nginx: Vertrauensregel für Anmelde-Proxy in jeder Weiterleitung"
for f in nginx/retrohub-common.conf nginx/retrohub-games.conf; do
  pp=$(grep -cF "proxy_pass " "${f}"); ru=$(grep -cF "proxy_set_header Remote-User \$rh_remote_user;" "${f}"); fp=$(grep -cF "proxy_set_header X-Forwarded-Proto \$rh_proto;" "${f}")
  [[ "${pp}" == "${ru}" && "${pp}" == "${fp}" ]] || { echo "${f}: ${pp} proxy_pass, aber ${ru}x Remote-User und ${fp}x X-Forwarded-Proto über die Vertrauensregel"; exit 1; }
  if grep -qF "X-Forwarded-Proto \$scheme" "${f}"; then echo "${f}: X-Forwarded-Proto direkt aus \$scheme"; exit 1; fi
done
echo "==> Versionsangaben"
V=$(tr -d '[:space:]' < VERSION)
grep -q "\"version\": \"${V}\"" package.json || { echo "package.json passt nicht zu VERSION ${V}"; exit 1; }
grep -q "\"version\": \"${V}\"" server/package.json || { echo "server/package.json passt nicht zu VERSION ${V}"; exit 1; }
grep -q "readonly RH_VERSION=\"${V}\"" install.sh || { echo "install.sh passt nicht zu VERSION ${V}"; exit 1; }
grep -q "^## ${V}$" CHANGELOG.md || { echo "CHANGELOG.md hat keinen Abschnitt ${V}"; exit 1; }
# Kopfzeilen und Cache-Versionen (werden bei jedem Release mitgezogen)
need() { grep -qF -- "$2" "$1" || { echo "$1: erwartet '$2' (Version ${V})"; exit 1; }; }
need install.sh "# RetroHub ${V} – Installer"
need lib/setup-in-ct.sh "# RetroHub ${V} – Einrichtung IM Container"
need nginx/retrohub-common.conf "# RetroHub ${V} – App-Ursprung"
need nginx/retrohub-games.conf "# RetroHub ${V} – Emulator-Ursprung"
need server/server.js "RetroHub-Server ${V} –"
need server/lib/config.js "} catch (e) { return '${V}'; }"
need web/assets/app.js "/* RetroHub ${V} – Oberfläche"
need web/assets/app.css "/* RetroHub ${V} – Stylesheet"
need INSTALLATIONSLEITFADEN.md "RetroHub ${V} ist installiert."
need web/sw.js "const V = '${V}';"
need web/assets/i18n.js "var V = '${V}';"
for f in web/index.html web/404.html web/offline.html; do
  [[ "$(grep -o "?v=[0-9.]*\"" "$f" | sort -u)" == "?v=${V}\"" ]] || { echo "$f: nicht alle ?v= auf ${V}"; exit 1; }
done
node scripts/check-i18n.js
echo "Alle Prüfungen bestanden."
