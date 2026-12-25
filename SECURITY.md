# Sicherheit

## Unterstützte Versionen

Sicherheitskorrekturen gibt es für die jeweils neueste veröffentlichte Version.

## Sicherheitslücke melden

Bitte melde Sicherheitsprobleme **nicht** als öffentliches Issue, sondern vertraulich über
**„Security“ → „Report a vulnerability“** in diesem Repository.

Hilfreich sind: betroffene Version, Beschreibung, Schritte zum Nachstellen und mögliche Auswirkungen. Ich bestätige den Eingang so bald wie möglich und melde mich mit einer Einschätzung.

## Sicherheitsmodell in Kürze

- RetroHub ist für den Betrieb **im Heimnetz** gedacht, nicht für die direkte Erreichbarkeit aus dem Internet.
- Der Server lauscht nur lokal (127.0.0.1:3000) hinter nginx; App und Emulatoren laufen auf getrennten Ursprüngen (Ports 80/443 bzw. 8080/8443).
- Strenge Content-Security-Policy, keine Anfragen ins Internet zur Laufzeit; Emulator-Pakete sind per SHA-256 festgelegt.
  Ausnahmen, nur durch Admins ausgelöst: „Von URL“ beim Hinzufügen von Spielen und die Versionsprüfung
  (Administration → Updates). Sie fragt `api.github.com/repos/<repo>/releases/latest` ab, nur auf Knopfdruck oder –
  wenn eingeschaltet – einmal pro Woche (Standard aus). Gesendet wird nur eine GET-Anfrage mit `User-Agent: RetroHub/<Version>`.
  Ein anderes Repo (z. B. ein Fork) lässt sich mit `RETROHUB_UPDATE_REPO=besitzer/repo` einstellen.
- **Update aus der Oberfläche (ab 9.8):** Nur Pakete (`.rhpkg`) mit gültiger Ed25519-Signatur des Schlüssels in `/etc/retrohub/update-pubkey.pem` werden angenommen. Der Server
  (Benutzer `retrohub`) prüft und legt nur Paket und Auftrag in `/var/lib/retrohub/updates` ab; `retrohub-update.path` startet als root
  `/usr/local/lib/retrohub/update.js`, das die Signatur erneut prüft, den bisherigen Stand sichert und `setup-in-ct.sh` ausführt. Status schreibt root nur
  nach `/var/lib/retrohub-update`. Wer RetroHub aus einem Fork baut, erzeugt einen eigenen Schlüssel (`lib/update-pubkey.pem` ersetzen, privaten Schlüssel als
  Secret `RETROHUB_SIGNING_KEY` hinterlegen); Pakete des Originals werden dann nicht mehr angenommen und umgekehrt.
- Uploads, URL-Downloads und Ordner-Importe nur für Admins; URL-Downloads blockieren Adressen des Servers selbst; Pfade beim Import und bei der Wiederherstellung werden geprüft.
- Kinderprofile sehen nur freigegebene Spiele; die Sperre gilt serverseitig für alle Zugriffswege.
