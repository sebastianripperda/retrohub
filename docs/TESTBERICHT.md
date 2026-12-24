# Testbericht RetroHub

## 9.5.1 – eigenständig ohne Portal geprüft (24.12.2026)

- **Frische Installation ohne Portal-Optionen** aus dem Release-Archiv in einen neuen, unprivilegierten Container auf Proxmox VE 9.1 (`./install.sh --yes`, DHCP): Selbsttest grün, 34 Emulator-Kerne, Einrichtungscode angezeigt. Admin per Einrichtungscode angelegt, ein freies NES-Spiel hochgeladen und im Browser gestartet: 60 Bilder/s, Eingaben und Spielstände funktionieren. Danach mit `./install.sh --uninstall` vollständig entfernt.
- **Ohne Portal keine Wirkung von Portal-Headern:** `Remote-User` von außen wird ignoriert (nicht angemeldet), ein Portal-Schlüssel ohne Einrichtung wird mit 401 abgewiesen.
- **Mit Lese-Schlüssel:** Abruf der Übersicht nur von der festgelegten IP und nur mit gültigem Schlüssel (200), sonst 401; andere Routen 403; der Schlüssel steht in keinem Protokoll.
- Backend-Test unter Linux: 216 von 216; `npm run check` und ShellCheck ohne Befund.

## 9.5.0 – Sammlungen, Spielzeit, Ersatz-Emulatoren, Portal-Übersicht (24.12.2026)

- **Backend-Test unter Linux:** 208 von 208 (neu: Sammlungen inklusive Kindersicht, Spielzeit-Grenze mit Takt, Zeitfenster und Sperre der Spieldaten, Verlängern per Eltern-Passwort und Eltern-Konto, Ersatz-Kerne, Portal-Übersicht). `npm run check` und ShellCheck ohne Befund.
- **Update auf einem echten Proxmox-Host:** Die Ersatz-Kerne DeSmuME 2015 und ParaLLEl N64 werden aus der npm-Registry geladen und per SHA-256 geprüft; Selbsttest mit 34 Kernen grün.
- **Emulatortest:** Drei N64-Spiele laufen mit ParaLLEl N64 in voller Bildrate, Eingaben und Spielstände funktionieren (die Vorschaubilder der Spielstände sind hier – anders als beim Standard-Kern – nicht schwarz). Standard-Kerne (DOS, GBA, C64, N64) unverändert lauffähig.
- **Barrierefreiheit (axe-core):** alle Ansichten als Erwachsene und als Kind, 1366 und 390 px – 0 Verstöße, kein seitlicher Überlauf.

## 9.4.2 – DOS, Disketten, Barrierefreiheit (24.12.2026)

- **MS-DOS:** Beim genaueren Hinsehen (Bildschirmfoto statt nur Bildrate) zeigte sich, dass DOS-Spiele auch in 9.4.1 nur das Startmenü von DOSBox Pure erreichten („No executable file found“): EmulatorJS entpackte das Archiv. Seit 9.4.2 bindet DOSBox Pure das Archiv selbst ein; Spiele starten, Spielstände (Speichern und Laden) funktionieren. Ein älteres DOS-Spiel aus 1994 lässt DOSBox Pure in dieser Version abstürzen („memory access out of bounds“) – unabhängig von Packweise und Spielstand-Option.
- **Mehrere Disketten:** Ein C64-Spiel mit zwei Disketten startet über die Disk-Liste, beide Disketten werden erkannt. Dabei gefunden und behoben: EmulatorJS 4.2.3 brach bei jedem Spiel mit mehr als einer Disk oder CD ab.
- **Start:** Nach einem echten Klick auf „Spiel starten“ laufen die Spiele ohne weiteres Antippen; für strengere Browser gibt es „Zum Starten tippen“.
- **Barrierefreiheit (axe-core 4.10.2):** 14 Ansichten, hell und dunkel, 1366 und 390 px – 0 Verstöße, kein seitlicher Überlauf.
- **Abschlusslauf:** 40 von 41 Spielen einer gemischten Bibliothek laufen (Ausnahme: das genannte DOS-Spiel). Bei Nintendo 64 ist das interne Bildschirmfoto des Kerns schwarz (bekannter Fehler in EmulatorJS); das Spielbild selbst ist einwandfrei, betroffen sind nur Vorschaubilder von Spielständen.
- Backend-Test unter Linux: 178 von 178; `npm run check` und ShellCheck ohne Befund.

## 9.4.1 – Emulatortest aller Systeme im Browser (24.12.2026)

Getestet mit `scripts/emutest.mjs` gegen eine produktive Installation auf Proxmox VE 9.1 (HTTPS, Cross-Origin-Isolation aktiv), Chrome mit Grafikkarte. Jedes Spiel wird wie in der App gestartet; geprüft werden Start, Bildrate, Bild, Eingaben sowie Speichern und Laden eines Spielstands. Für Systeme ohne eigenes Spiel wurden frei verfügbare Homebrew-Programme verwendet und danach wieder entfernt.

| Ergebnis | Systeme |
|---|---|
| Läuft mit voller Bildrate, Eingaben und Spielstände funktionieren | NES, Game Boy/Color, Game Boy Advance, Nintendo 64, Nintendo DS, Virtual Boy, SNES, PlayStation, PSP, Master System, Mega Drive, Game Gear, 32X, Saturn, Atari 2600, 5200, 7800, PC Engine, Neo Geo Pocket, WonderSwan, Arcade (FinalBurn Neo, MAME 2003+), Amiga, C64, C128, PET, Plus/4, VIC-20 |
| Läuft, ohne Spielstände (Kern unterstützt sie nicht) | MS-DOS (70 Bilder/s), Atari Jaguar |
| Nicht spielbereit ohne BIOS-Datei (richtig gesperrt) | Mega-CD, Lynx, ColecoVision, 3DO, PC-FX |

- **Gefunden und behoben:** MS-DOS startete nicht („Error downloading core“, fehlende Legacy-Kernvariante). Seit 9.4.1 behoben; Clonk-Klassiker und weitere DOS-Spiele starten.
- **Abschlusslauf nach dem Update:** 41 von 41 Spielen einer gemischten Bibliothek (Game Boy, GBA, N64, NES, C64, MS-DOS, Atari 2600) laufen.
- **Hinweise:** Disketten-Spiele (C64, Amiga) brauchen 20–40 s zum Laden wie am Original. Die Emulation läuft erst nach einem Klick oder Tippen ins Spiel (Audio-Freigabe des Browsers). Leistung auf Handys und mit BIOS-pflichtigen Systemen wurde nicht gemessen.

## 9.4.0 – echter Proxmox-Host (20.12.2026)

Seit 9.2.0 läuft RetroHub produktiv auf einem echten Proxmox-VE-Host. 9.2.0, 9.3.0 und 9.4.0 wurden dort jeweils mit dem Release-Archiv per `./install.sh --update` eingespielt.

Umgebung: Proxmox VE 9.1, unprivilegierter LXC mit Debian 13, Node.js 20, nginx 1.26, systemd. Zugriff im Heimnetz über einen vorgeschalteten Reverse-Proxy mit HTTPS. Der Proxy meldet Benutzer per Single Sign-on (`Remote-User`) an.

| Bereich | Ergebnis |
|---|---|
| Updates 9.1.0 → 9.2.0 → 9.3.0 → 9.4.0 auf dem echten Host | erfolgreich, Selbsttest grün, Konten und Daten erhalten |
| Debian 13, systemd-Härtung, HTTPS im Browser | **real** im Dauerbetrieb |
| Single Sign-on: `Remote-User` vom festgelegten Proxy | angenommen, echte Client-IP aus `X-Forwarded-For`, Cookie mit `Secure` |
| Single Sign-on: derselbe Header von anderen Rechnern und aus dem Container | abgewiesen |
| `PORTAL_SKIP_USERS` (technisches Portal-Konto) | wird nicht angemeldet, kein Konto angelegt |
| Backend-Test unter Linux (`tests/api-test.js`) | **169 von 169** |
| Backend-Test unter Windows | 165 bestanden, 4 übersprungen (brauchen `tar` und Unix-Dateirechte) |
| ShellCheck 0.9.0 (wie GitHub CI) und aktuelle Version | ohne Befund |
| `npm run check` inklusive Versionsangaben in allen Kopfzeilen | sauber |
| Stylesheet-Aufräumung: berechnete Styles aller Elemente vorher/nachher, 14 Ansichten × hell/dunkel × 1280/500 px | **56 von 56** identisch |
| nginx-Konfiguration mit Proxy-Regeln (`nginx -t`) | gültig |
| Release-Archiv aus GitHub Actions: Prüfsumme | passt |

Weiterhin nicht systematisch getestet: Firefox und Safari, echte Gamepads, Netplay über WLAN.

## 9.1.1 – nachgebildete Umgebung (16.11.2026)

Getestet am 16.11.2026: frische Installation aus dem Release-Archiv 9.1.1, alle Testreihen gegen diese Installation. Zusätzlich wurde das Archiv aus dem Git-Repository mit `scripts/build-release.sh` gebaut und daraus installiert (identischer Weg wie die GitHub Action). Die Ergebnisse für 9.1.0 (Update von 9.0.0) gelten unverändert.

Umgebung: Ubuntu 24.04 als Container-Ersatz, nginx 1.24, Node.js 22, Chromium (Playwright) mit Software-Grafik, axe-core 4.10.2, ShellCheck 0.11. Testdateien: ausschließlich frei lizenzierte Homebrew-Programme sowie selbst erzeugte Test-Discs und -Bilder; nicht im Paket.

### Was real und was simuliert getestet wurde

| Teil | Art des Tests |
|---|---|
| Container-Seite: Pakete, Dienst, Server, Download und Prüfung von 33 Emulator-Paketen inkl. Netplay-Korrekturen, TLS, nginx, Selbsttest | **real** (Ubuntu statt Debian; ohne systemd → Ersatzstart) |
| Proxmox-Befehle | **Attrappe** – kein Proxmox-Host verfügbar |
| Bind-Mount des Import-Ordners | Installer-Aufruf geprüft; im Container per Verknüpfung nachgebildet |
| Server, Emulatoren, Spielstände, Couch, Netplay, Altersfreigabe, Cover, Sicherung, Oberfläche | **real**, mehrere Browser gleichzeitig |
| Debian 12/13, systemd-Härtung, HTTPS im Browser, Firefox, Safari, echte Handys/Gamepads/GPU | **nicht getestet** |

### Ergebnisse

| Bereich | Ergebnis |
|---|---|
| Archiv, ShellCheck, Syntax, CSS, HTML, Versionsangaben (`npm run check`) | sauber |
| Release-Bau aus dem Repository (`npm run build`) und Installation daraus | erfolgreich, Selbsttest grün |
| Installer aus einem Git-Klon gestartet | bricht mit Anleitung ab (Release-Archiv verwenden oder bauen) |
| Backend-Test (`tests/api-test.js`) | **145 von 145** |
| Frische Installation aus dem Archiv | 33 Pakete geprüft, 3 Netplay-Korrekturen angewendet, Selbsttest grün |
| Update 9.0.0 → 9.1.0 mit Daten | erfolgreich, Daten erhalten |
| Browsertest Grundfunktionen (Einrichtung, Upload, URL, Ordner, 4 Systeme, Spielstände, Couch mit Handy, Netplay-Raum) | **31 von 31** |
| Browsertest 9.1 (Bearbeiten, Cover, Discs zusammenführen, Kinderkonto mit Freigabe, Grenze im Profil ändern, Vollsicherung) | **12 von 12** |
| Netplay mit zwei Browsern | **8 von 8** – Gleichschritt (beide Bild 291), Eingaben in beide Richtungen, keine Fehler in der Netplay-Schleife |
| axe-core: 14 Ansichten, hell/dunkel, 1366/390 px | **0 Verstöße**, kein seitlicher Überlauf |
| Netzwerk | keine Anfragen ins Internet, keine CSP-Verletzungen, keine JS-Ausnahmen |

Neue Prüfungen im Backend-Test (Auszug): Kind sieht nicht eingestufte Spiele nicht; Spieldaten, Cover, Couch und Netplay-Räume respektieren die Freigabe; nur Eltern/Admins ändern die Grenze; Cover nur PNG/JPEG/WebP bis 2 MB (SVG/Text abgelehnt); Discs nur innerhalb eines Systems zusammenführbar; `.m3u` im Archiv mit natürlicher Sortierung; Vollsicherung mit `tar -tf` lesbar, inklusive langer Namen; vollständige Wiederherstellung stellt Spiele, Dateien und BIOS her; Archive mit `../`, ohne Datendatei oder beschädigt werden abgelehnt, ohne den Bestand zu verändern.

### Während der Entwicklung gefunden und behoben

1. **Netplay ohne Bildtakt:** EmulatorJS 4.2.3 erwartet `Module.postMainLoop`, das der Kern-Build nicht aufruft. RetroHub taktet die Netplay-Schleife jetzt selbst; drei Folgefehler in EmulatorJS werden beim Laden gezielt korrigiert.
2. **Doppelte Route für Kinderprofile:** Die neue Freigabe-Route hätte die PIN-Änderung verdeckt. Zusammengeführt, Test ergänzt.
3. **Fehler-Beobachter je Schreibvorgang** im ZIP- und TAR-Strom (Speicherleck-Warnung bei großen Sicherungen).

### Bekannte Grenzen

- **Netplay ist experimentell:** getestet mit NES im lokalen Netz auf einem Rechner; über WLAN mit Verzögerung und bei anspruchsvollen Systemen (PSP, N64) nicht geprüft.
- **Disc-Wechsel:** Die Disc-Liste wird erzeugt und von EmulatorJS bei PlayStation bevorzugt; mit echten Mehrdisc-Spielen konnte mangels freier Abbilder nicht getestet werden. Bei anderen CD-Systemen startet Disc 1.
- **Vollsicherung:** Import-Ordner-Spiele sind nicht enthalten (sie liegen auf der NAS); Emulatoren werden nach einer Wiederherstellung bei Bedarf neu geladen.
- **Getestete Systeme:** NES, GBA, DS und PSP liefen mit Spielen; die übrigen Kerne sind installiert und geprüft.
- **Nicht möglich:** GameCube, Wii, PS2. Mega-CD, Lynx, PC-FX, ColecoVision und 3DO brauchen eine BIOS-Datei.
