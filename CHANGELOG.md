# Änderungsprotokoll

## 10.4.0

### Neu
- **Steuer-Schlüssel für ein Heimnetz-Portal (optional):** Neben dem Lese-Schlüssel gibt es einen zweiten, getrennten Schlüssel (`PORTAL_CONTROL_KEY=new ./install.sh --update`, Datei `/etc/retrohub/portal-control.key`). Er erlaubt genau zwei Dinge: Zeit-Anfragen im Namen eines Elternteils beantworten (`POST /api/portal/time-requests/:id`, RetroHub prüft die Berechtigung wie in der Oberfläche) und die Familiensperre setzen oder aufheben. Ohne die Datei bleibt alles wie bisher.
- **Familiensperre („Schlafenszeit“):** Das Portal kann alle Kinderprofile bis zu einer Uhrzeit sperren (höchstens 16 Stunden), z. B. aus einer abendlichen Szene. Kinder sehen „Schlafenszeit – gesperrt bis 07:00 Uhr“, ein laufendes Spiel wird wie bei „Zeit vorbei“ gespeichert und beendet, Zeit-Anfragen sind währenddessen nicht möglich. Erwachsene spielen weiter. Eltern heben die Sperre unter *Profil → Kinderprofile* auf.
- **Mehr für die Portal-Kachel:** Die Portal-Übersicht nennt Eltern die Spielzeit ihrer Kinder von heute (gespielt, Grenze, Rest, wer gerade was spielt) und die Woche (Summe, Lieblingsspiel, Anfragen); Admins sehen alle Kinder. Der Portal-Zustand nennt je Kind, ob es spielt oder gesperrt ist, und die Familiensperre.

## 10.3.0

### Neu
- **Profilwahl am Fernseher:** Ein Elternteil richtet den Fernseher einmal unter *Einstellungen → Fernseher und Profilwahl* ein. Danach zeigt er ohne Anmeldung „Wer spielt?“ – ganz mit dem Gamepad bedienbar. Kinder starten mit einem Druck auf ihr Profil (auf Wunsch mit ihrer PIN), Erwachsene mit einer 4-stelligen Fernseher-PIN. Über den Fernseher gibt es keine Administration; eine Anmeldung dort endet nach 4 Stunden ohne Nutzung, und „Entfernen“ beendet sie sofort.
- **Mehr Zeit erbitten:** Ist die Spielzeit um (oder außerhalb der erlaubten Uhrzeit), kann ein Kind um 15 oder 30 Minuten bitten. Eltern und Admins bekommen sofort eine Mitteilung mit „+15 / +30 / +60 Min.“ und „Ablehnen“, das Kind sieht die Antwort live. Neue Seite *Anfragen*; am Kind einstellbar: Anfragen pro Tag (Standard 2) und Ausnahmen bis 20, 21 (Standard) oder 22 Uhr.
- **Spielstand-Verlauf:** Überschriebene und gelöschte Spielstände bleiben erhalten – bis zu 10 je Spiel, 30 Tage lang (vom Speicher im Spiel höchstens einer je halbe Stunde). Im Spieldetail unter *Spielstand-Verlauf* lässt sich jeder ältere Stand in einen beliebigen Platz zurückholen; der dort liegende Stand kommt dabei selbst in den Verlauf.
- **Zustand:** *Administration → Zustand* zeigt, ob Datenplatte, tägliche Sicherung, Emulator-Dateien, Spielstände und das letzte Update in Ordnung sind; bei Hinweisen erscheint ein Punkt am Menü. Ein Heimnetz-Portal kann denselben Zustand samt offener Zeit-Anfragen mit dem Portal-Schlüssel über `GET /api/portal/health` abfragen – nur lesend.

### Geändert
- Ein Fehler bei der automatischen Sicherung (z. B. volle Platte) beendet den Server nicht mehr, sondern erscheint unter *Zustand*.
- Die vollständige Sicherung (TAR) enthält auch den Spielstand-Verlauf; die tägliche Sicherung bleibt ohne Verlauf klein.

## 10.2.1

### Behoben
- Ein gesperrtes Admin-Konto ließ sich nicht löschen oder zum Mitglied herabstufen, wenn es nur noch einen aktiven Admin gab.

### Entwicklung
- Neuer Oberflächentest im echten Browser (`npm run test:ui`): spielt Admin, Mitglied und Kinderprofil durch und prüft jede Ansicht auf Beschriftungen, Überschriften, Layout und Fehler in der Konsole. Läuft bei jedem Push und vor jedem Release.

## 10.2.0

### Neu
- **Spielstände in der täglichen Sicherung:** Die automatischen Sicherungen auf dem Server (täglich, manuell und vor jeder Wiederherstellung) enthalten jetzt alle Spielstände; die letzten 14 bleiben. Belegen die Spielstände mehr als 32 MB, enthält die Sicherung wie bisher nur Konten und Einstellungen.

### Behoben
- Wurde eine falsche Sicherungsdatei eingespielt, waren die bisherigen Spielstände verloren, weil die Sicherung davor sie nicht enthielt.

## 10.1.0

### Neu
- **Design „Graphit“ wie im Heimnetz-Portal HomeHub (ab 2.12):** ruhige Grautöne, flache Karten, kleinere Rundungen, Menüsymbole ohne Kästchen, Abschnittstitel in normaler Schreibung. RetroHub-Rot bleibt Markenfarbe. Bedienung und Abstände sind unverändert.
- **Hinweis auf neue Versionen:** Gibt es eine neuere RetroHub-Version, zeigt ein Punkt an „Administration“ (auf dem Handy an „Mehr“) das an. Nur für Admins.

### Behoben
- Englische Oberfläche: Die Kern-Liste in der Administration zeigt „(fast)“ statt „(schnell)“, Paketgrößen mit Dezimalpunkt.

## 10.0.0

### Neu
- **Englische Oberfläche:** Unter Einstellungen → Konto → „Sprache / Language“ gibt es Automatisch (Sprache des Browsers), Deutsch und English. Die Wahl gilt für das Konto auf allen Geräten. Das Menü im Emulator wechselt mit, Datumsangaben und Zahlen folgen der Sprache.
- Übersetzt werden App, Fernseher-Modus, die Seiten „nicht gefunden“ und „nicht erreichbar“ sowie die Meldungen des Servers. Deutsch bleiben Installer, Server-Protokoll, Einträge im Admin-Protokoll sowie Spiel- und Systemnamen.
- Technik: `web/assets/i18n.js` übersetzt die Oberfläche über `web/assets/i18n/en.json` (deutscher Text → englischer, Muster mit `{0}` für Texte mit Werten). Fehlt ein Eintrag, bleibt der deutsche Text stehen. `npm run check` meldet neue Texte ohne Übersetzung.

### Behoben
- **Nintendo 64:** Liefert der Emulator ein schwarzes Bildschirmfoto (Mupen64Plus-Next), nimmt RetroHub das Bild direkt vom Spielbild. Damit haben Spielstände wieder ein Vorschaubild, und „Bild als Cover verwenden“ funktioniert.
- Administration → Sicherung: Der Text sagt jetzt richtig, dass die tägliche Sicherung keine Spielstände enthält; „Sicherung herunterladen“ enthält sie.

## 9.8.0

### Neu
- **Update aus der Oberfläche:** Unter Administration → Updates lädt RetroHub die gemeldete neue Version von GitHub (oder du lädst ein Paket `.rhpkg` hoch), prüft Signatur, Version und Inhalt und spielt es auf Knopfdruck ein. Vorher wird der bisherige Stand gesichert; startet die neue Version nicht, kehrt RetroHub automatisch zurück. „Vorherige Version wiederherstellen“ geht danach jederzeit, Konten und Spielstände bleiben dabei, wie sie sind.
- Der Server selbst spielt nichts ein: Er legt nur Paket und Auftrag ab. Ein eigener systemd-Dienst prüft als root die Signatur erneut und führt dieselbe Einrichtung aus wie `install.sh --update`. Pakete, die Änderungen am Container brauchen, werden abgelehnt – dafür bleibt der Installer.
- Releases enthalten zusätzlich `RetroHub-vX.Y.Z.rhpkg`, signiert mit Ed25519. Der öffentliche Schlüssel liegt in `lib/update-pubkey.pem`.

### Hinweis
- Einmalig nötig: 9.8.0 mit `./install.sh --update` auf dem Proxmox-Host einspielen. Ab dann gehen Updates auch aus der Oberfläche.


## 9.7.0

### Neu
- **Schneller Spielstart:** Zuletzt gespielte Spiele bleiben auf dem Gerät (Standard bis 2 GB, wählbar 512 MB bis 5 GB, oder „Nichts behalten“). Beim nächsten Start fragt RetroHub den Server nur, ob sich das Spiel geändert hat; Anmeldung, Altersfreigabe und Spielzeit prüft der Server dabei wie immer. Übersicht und Löschen unter Einstellungen → Auf diesem Gerät; Abmelden leert den Speicher. Braucht HTTPS mit gültigem Zertifikat.
- **RetroHub als App:** Auf Android, in Chrome und Edge lässt sich RetroHub installieren (Einstellungen → Darstellung) und startet dann im Vollbild mit eigenem Symbol; auf iPhone/iPad über „Zum Home-Bildschirm“. Ist der Server nicht erreichbar, erscheint eine eigene Seite mit „Erneut versuchen“.
- **Wochenbericht für Eltern:** Im Verlauf eines Kinderprofils gibt es die Ansicht „Woche“ (Montag bis Sonntag) mit Spielzeit, Vergleich zur Vorwoche, Überschreitungen der Tagesgrenze, Verlängerungen und den meistgespielten Spielen; bis 7 Wochen zurück. `/api/portal/summary` nennt zusätzlich die häufig gespielten Spiele der Woche.
- **Speicherplatz:** Neue Übersicht in der Administration mit Spieldateien, Spielständen, Covern, Sicherungen und freiem Platz sowie einer Liste je Person und Spiel. „Alte löschen“ entfernt ältere Speicherplätze und behält automatischen Stand, SRAM und den neuesten Platz; außerdem lassen sich Spielstände löschen, die älter als 6 Monate, 1 oder 2 Jahre sind. Nur auf Knopfdruck, mit Rückfrage; gelöschte Spielstände liegen 14 Tage im Papierkorb.
- **Hinweis auf neue Versionen:** Administration → Updates prüft auf Knopfdruck, ob es auf GitHub eine neuere Version gibt, und zeigt Änderungstext und Link. Eine wöchentliche Prüfung lässt sich einschalten (Standard aus). Gesendet wird nur eine Anfrage mit der Versionsnummer; Repo per `RETROHUB_UPDATE_REPO` einstellbar.
- **Cover-Vorschaubilder:** Beim Speichern eines Covers erzeugt der Browser ein kleines Vorschaubild (640 px, WebP), das die Bibliothek lädt. Für vorhandene Cover gibt es den Knopf „Vorschaubilder erzeugen“.

### Geändert
- Spieldaten kommen nicht mehr eine Stunde ungeprüft aus dem Browser-Zwischenspeicher. Dadurch greift die Spielzeit-Grenze auch beim erneuten Start sofort.
- nginx komprimiert JavaScript, CSS, JSON und SVG (die App lädt rund 70 % weniger); Dateien der App bleiben bis zum nächsten Update im Browser.


## 9.6.0

### Neu
- **Fernseher-Modus:** Ansicht mit großen Kacheln in Reihen (Weiterspielen, Favoriten, Sammlungen, Genres, alle Spiele), komplett mit dem Gamepad bedienbar: Steuerkreuz oder Stick bewegt den Fokus, A öffnet, B geht zurück, Y setzt einen Favoriten, Start springt ins Menü. Im Spiel führt Select + Start (eine halbe Sekunde halten) zurück zur Bibliothek und speichert dabei wie beim Schließen. Einstellung pro Gerät: „Automatisch“ (beim ersten Gamepad-Tastendruck auf großen Bildschirmen, Maus oder Touch beenden ihn wieder), „Immer“ oder „Nie“. Pfeiltasten funktionieren ebenso. Kinder sehen ihre Restzeit.
- **Cover aus dem Spiel:** Admins übernehmen im Spiel unter „Spielstände“ das aktuelle Bild als Cover – auf 16:9 zugeschnitten, Pixelgrafik scharf vergrößert, ohne Download. Liefert der Emulator kein Bild, erscheint ein Hinweis (bei Nintendo 64 hilft „Schnell“).
- **Spielzeit-Verlauf:** Eltern sehen je Kinderprofil unter „Verlauf“ die Minuten der letzten 7 oder 30 Tage mit Tagesgrenze, Überschreitungen, Verlängerungen und den meistgespielten Spielen; Kinder sehen ihren eigenen Verlauf im Profil. Gespeichert werden Minuten pro Tag und Spiel, 60 Tage lang; der Verlauf ist Teil der Sicherung.
- **Tastenbelegung pro Person:** Wer im Emulator-Menü „Steuerung“ die Tasten ändert, bekommt diese Belegung pro System auf jedem Gerät. Übersicht und Zurücksetzen unter Einstellungen → Steuerung. Eine bisher nur im Browser gespeicherte Belegung wird beim ersten Start übernommen. Lautstärke und Bildfilter bleiben pro Gerät.

### Behoben
- „Zur Startseite“ im Hinweis „Für heute ist Schluss“ schloss den Dialog nicht.

### Intern
- Der Server ist in Module aufgeteilt (`server/lib/`), das Verhalten ist unverändert.


## 9.5.1

### Neu
- **Lese-Schlüssel für Portal-Kacheln (optional):** `PORTAL_API_KEY=new` erzeugt einen Schlüssel, mit dem ein Portal-Server `GET /api/portal/summary` und die Cover für ein genanntes Konto abrufen kann (`Authorization: Bearer …`, `X-Portal-User: …`). Er gilt nur für diese zwei lesenden Abrufe, auf Wunsch nur von einer IP (`PORTAL_API_FROM`), liegt nur in einer geschützten Datei und erscheint nie im Protokoll. Fehlversuche werden begrenzt. Ohne Schlüssel ändert sich nichts – RetroHub braucht kein Portal.


## 9.5.0

### Neu
- **Sammlungen und Filter:** Admins legen eigene Sammlungen an (z. B. „Auf Deutsch“) und ordnen Spiele im Bearbeiten-Dialog zu. Automatisch gibt es Favoriten, Zuletzt gespielt, Für Kinder, Zu zweit und je Genre. Neue Filter: Genre und Freigabe; neue Sortierungen: zuletzt gespielt, meistgespielt. Die Auswahl bleibt auf dem Gerät gespeichert. Kinder sehen nur Sammlungen mit freigegebenen Spielen.
- **Spielzeit-Grenze für Kinderprofile:** Minuten pro Tag, erlaubte Uhrzeiten und Zuschlag am Wochenende. Gezählt wird nur, während ein Spiel läuft; Hinweise 5 und 1 Minute vor dem Ende, danach automatisch speichern und schließen. Verlängern im Eltern-Konto oder am Gerät mit Eltern-Passwort. Der Server liefert außerhalb der Spielzeit keine Spieldaten aus.
- **Schnellere Emulatoren für schwache Geräte:** DeSmuME 2015 (Nintendo DS), ParaLLEl N64 (Nintendo 64) und PicoDrive (Master System, Mega Drive, Game Gear, Mega-CD) als Alternative, pro Gerät und Spiel wählbar. Spielstände werden je Emulator getrennt geführt. Läuft ein Spiel 20 Sekunden deutlich zu langsam, schlägt RetroHub die schnelle Variante vor.
- **Schnittstelle für eine Portal-Kachel:** `GET /api/portal/summary` (nur angemeldet) liefert Version, Status, Anzahl der Spiele, zuletzt gespielte Spiele mit Startlink, laufende Spiele, Netplay- und Couch-Räume sowie bei Kindern die heutige Spielzeit. `/#play/<id>` öffnet ein Spiel direkt.
- `scripts/emutest.mjs --core fast` testet die Ersatz-Emulatoren.


## 9.4.2

### Behoben
- **MS-DOS-Spiele starteten nicht richtig:** EmulatorJS entpackte das Spielarchiv und gab DOSBox Pure nur die erste Datei („No executable file found“). Das Archiv geht jetzt unverändert an DOSBox Pure, das es als Laufwerk C: einbindet.
- **MS-DOS mit Spielständen:** DOSBox Pure legt jetzt Spielstände an – die drei Speicherplätze und das automatische Speichern beim Beenden gelten auch für DOS-Spiele. Nur der Atari Jaguar bleibt ohne Spielstände.

### Neu
- **Mehrere Disketten (C64, C128, VIC-20, Plus/4, PET, Amiga):** Disketten eines Spiels werden wie CDs zu einer Disk-Liste zusammengefasst; Wechsel im Emulator-Menü unter „Disks“.
- **Spiele mit mehreren Disks oder CDs starteten nicht:** EmulatorJS 4.2.3 legte das Disk-Menü an, bevor seine Einstellungen existierten, und brach ab. Eine Paket-Korrektur behebt das (betrifft auch PlayStation-Spiele mit mehreren CDs).
- **Ladehinweis** bei Disketten- und Kassetten-Spielen: wie am Original dauert das Laden bis zu 40 Sekunden.
- **„Zum Starten tippen“:** Läuft ein Spiel nach dem Start nicht an (manche Browser geben Ton erst nach einer Berührung frei), erscheint ein Hinweis; eine Berührung startet es.
- `scripts/emutest.mjs` startet Spiele wie ein Mensch über „Spiel starten“, meldet einfarbige Bilder und kann mit `--eval` Werte im Emulator auslesen.

### Geprüft
- Barrierefreiheit im Design „Statuslicht“ mit axe-core: 14 Ansichten, hell und dunkel, 1366 und 390 px – 0 Verstöße, kein seitlicher Überlauf.


## 9.4.1

### Behoben
- **MS-DOS startete nicht:** EmulatorJS 4.2.3 forderte für DOSBox Pure eine „Legacy“-Kernvariante an, die das npm-Paket nicht enthält („Error downloading core“). Eine Paket-Korrektur stellt den Kern auf die vorhandene WebGL2-Variante; sie wird bei Installation und Update angewendet.
- **Systeme ohne Spielstände (MS-DOS, Atari Jaguar):** Beim Beenden erschien „Speichern fehlgeschlagen“, weil diese Kerne keine Spielstände anlegen können. RetroHub speichert dort nicht mehr automatisch, blendet die Speicherplätze aus und erklärt das im Spieldialog.

### Neu
- **Sega Saturn** ist als experimentell gekennzeichnet (bekannte Einschränkungen des Kerns Yabause im Browser).
- **`scripts/emutest.mjs`:** Emulatortest im echten Browser (Chrome/Chromium, ohne Zusatzpakete). Startet jedes Spiel wie die App und prüft Start, Bildrate, Bild, Eingaben und Spielstände – für Tests nach Updates.


## 9.4.0

### Neu
- **Anmelde-Proxy:** `PORTAL_NAME` legt fest, wie das Portal in der Oberfläche heißt (Standard „Anmelde-Portal“), `PORTAL_SKIP_USERS` nennt Portal-Konten, die nie automatisch angemeldet oder angelegt werden (z. B. technische Konten wie `admin`). Beide bleiben bei Updates erhalten.

### Verbessert
- Stylesheet aufgeräumt: 262 überschriebene Angaben und 40 leere Regeln entfernt (−13 %). Das Aussehen ist unverändert – geprüft durch Vergleich der berechneten Styles aller Elemente in allen Ansichten, hell und dunkel, PC und Handy.
- Shell-Skripte ohne Befund auch mit aktuellem ShellCheck (`cp -R`, keine `grep -q`-Pipelines unter `pipefail`).
- `npm test` überspringt unter Windows die vier Prüfungen, die `tar` und Unix-Dateirechte brauchen (im CI unter Linux laufen sie weiter).
- `npm run check` prüft die Versionsnummer zusätzlich in allen Kopfzeilen (Installer, Container-Einrichtung, nginx, Server, Oberfläche, Stylesheet) und in den Cache-Parametern von `index.html`.
- Bildschirmfotos im README zeigen das aktuelle Design.
- Installer: Der Hinweis „Adresse kommt per DHCP“ erscheint bei Updates nur noch, wenn der Container wirklich DHCP nutzt; bei fester IP endet der Installer nicht mehr mit einem Fehlercode.


## 9.3.0

### Neu
- **Neues Design „Statuslicht“:** dieselben Farben, Schrift (Segoe UI Variable) und Bausteine wie das Heimnetz-Portal HomeHub, damit RetroHub eingebettet in ein Portal wie ein Teil davon wirkt. Navigation mit Symbolkacheln und Versal-Überschriften, fast schwarze bzw. im Dunkelmodus fast weiße Haupt-Buttons, Karten mit weichem Schatten, Abschnittstitel mit Linie, Status-Etiketten als Pills mit Leuchtpunkt (Text bleibt). Markenfarbe ist das RetroHub-Rot aus dem Portal – sparsam, denn Grün/Bernstein/Rot sind dort Statusfarben.
- Aufbau, Texte und Funktionen sind unverändert; Hell, Dunkel und „Wie das Gerät“ wie bisher.


## 9.2.0

### Neu
- **Anmeldung über einen Anmelde-Proxy (z. B. Caddy forward_auth, Authelia):** Mit der Installer-Option `TRUSTED_PROXY=<IP>` übernimmt RetroHub die Anmeldung aus dem Header `Remote-User` – aber nur, wenn die Anfrage von genau diesem Proxy kommt. nginx entfernt den Header bei allen anderen Absendern; der Server beachtet ihn zusätzlich nur über nginx. Unbekannte Namen werden als Konto mit der Rolle „Mitglied“ angelegt (nicht vor der Ersteinrichtung), bestehende Rollen und Kinderprofile bleiben unverändert. Standard: aus.
- **Abmelden mit Portal:** In den Einstellungen gibt es „Zum Portal (dort abmelden)“ (Option `PORTAL_URL`) und „Nur in RetroHub abmelden“. Danach meldet das Portal in diesem Browser nicht sofort wieder an; die Anmeldeseite bietet „Als … anmelden“ oder Passwort.
- **Passwort festlegen:** Über das Portal angelegte Konten haben zunächst kein Passwort und können im Profil eines festlegen.

### Verbessert
- **Echte Client-IP hinter dem Proxy:** Mit `TRUSTED_PROXY` wertet nginx `X-Forwarded-For` des Proxys aus. Begrenzung von Anmeldeversuchen und Protokoll sehen damit die tatsächliche Adresse statt der des Proxys.
- **Sicheres Cookie hinter einem HTTPS-Proxy:** `X-Forwarded-Proto: https` vom vertrauten Proxy wird übernommen; das Sitzungscookie bekommt dann `Secure`.

### Projekt
- Die Einstellung bleibt bei Updates erhalten (`/etc/retrohub/proxy.env`); `TRUSTED_PROXY=off` schaltet sie ab.
- Selbsttest des Installers: Ein `Remote-User` aus dem Container selbst wird abgewiesen.
- `npm run check` prüft, dass jede Weiterleitung in den nginx-Snippets die Vertrauensregel nutzt; 23 neue Prüfungen in `tests/api-test.js`.


## 9.1.1

Ergebnis einer vollständigen Prüfung aller Ansichten und Funktionen auf Handy (hoch/quer), Tablet (hoch/quer) und PC (1366/1920 px).

### Behoben
- **Tablet und Handy quer:** Die Seitenleiste blendete in der Symbolansicht ihre Beschriftungen vollständig aus – 12 Links hatten für Screenreader keinen Namen. Beschriftungen bleiben jetzt für Screenreader erhalten; jedes Symbol hat einen Tooltip, das Logo eine Beschriftung.
- **Handy quer:** Die Spielfläche nutzte nur 150 von 337 px Höhe (alte Querformat-Regel der früheren Spiele stellte die Bühne auf Zeilenlayout). Jetzt volle Höhe, schmalere Kopfleiste.
- **Profil:** Die Farbwahl für den Avatar war wirkungslos, weil das neue Design alle Avatare neutral färbte. Jetzt gedämpfte, unterscheidbare Farbtöne (Kontrast geprüft, hell und dunkel).
- **Profil:** Die Kennzahl „Netzwerk-Siege“ bezog sich auf die entfernten Netzwerkspiele und blieb immer 0 – ersetzt durch „Gespielte Spiele“. „1 Runden“ → „1 Runde“.
- **Turniere:** Das gewählte Spiel wurde gespeichert, aber nie angezeigt; ohne Angabe setzte der Server noch das entfernte Spiel „tictactoe“. Jetzt „Gespielt wird: …“ im Turnier, kein Altwert mehr.
- **Touch-Geräte:** Knöpfe, Auswahllisten, Eingabefelder, Filter-Chips und das Favoriten-Herz sind mindestens 44 px groß; Dateiauswahl am PC mindestens 40 px (vorher 23 px).
- **Turnier-Formular:** heller Rahmen um die Teilnehmerfelder an das ruhige Design angepasst.

### Projekt
- Veröffentlichung auf GitHub: README mit Bildschirmfotos und englischer Kurzfassung, Hinweise zu Drittsoftware, Beitrags- und Sicherheitsrichtlinien, Verhaltensregeln.
- Release-Archiv wird aus dem Quellcode gebaut (`scripts/build-release.sh`, Abhängigkeiten über Lockfiles); GitHub Actions prüfen jeden Push und veröffentlichen Releases bei Versions-Tags; Dependabot hält Abhängigkeiten aktuell.
- Der Installer erkennt einen Git-Klon und erklärt, wie man das Release-Archiv erhält oder baut.


## 9.1.0

### Neu
- **Altersfreigabe:** Freigabe je Spiel (ab 0/6/12/16/18). Kinderprofile sehen und starten nur Spiele bis zu ihrer Grenze (Standard 6, von den Eltern im Profil einstellbar); nicht eingestufte Spiele bleiben für Kinder verborgen. Gilt auch für Spieldaten, Cover, Couch-Modus und Netplay.
- **Metadaten:** Cover (PNG/JPEG/WebP bis 2 MB, Dateikopf geprüft), Beschreibung, Erscheinungsjahr, Genre; Suche berücksichtigt Genre und Jahr; Bearbeiten-Bereich für Admins.
- **Mehrere Discs:** Spiele desselben Systems lassen sich zusammenführen (Spielstände werden mitgenommen); RetroHub legt automatisch eine Disc-Liste (.m3u) ins Archiv – Disc-Wechsel im Emulator-Menü (PlayStation).
- **Vollständige Sicherung:** TAR-Archiv mit Daten, Spielständen, hochgeladenen Spieldateien, Covern und BIOS (lange Dateinamen per PAX); Wiederherstellung im Admin-Bereich mit Pfadprüfung und automatischer Sicherung vorher.

### Netplay repariert
- EmulatorJS 4.2.3 taktet seine Netplay-Bildschleife über `Module.postMainLoop`, das der Kern-Build nicht aufruft – Netplay hatte dadurch nie einen Bildtakt. RetroHub ruft die Schleife jetzt je neuem Bild selbst auf.
- Drei Folgefehler in EmulatorJS korrigiert (leere Bildmarken verworfen, Absturz bei fehlenden Daten, falsch berechnetes Startbild). Die Korrekturen werden beim Laden nur angewendet, wenn jede Fundstelle genau einmal vorkommt.
- Ergebnis im Test: Gastgeber und Gast laufen im Gleichschritt, Eingaben kommen in beide Richtungen an. Netplay bleibt als experimentell gekennzeichnet.

### Behoben
- Zwei Routen mit derselben Adresse für Kinderprofile – die PIN-Änderung wäre ignoriert worden (vor Auslieferung gefunden, Test ergänzt).
- ZIP- und TAR-Strom hängten für jeden Schreibvorgang einen Fehler-Beobachter an (Speicherleck-Warnung bei großen Sicherungen).


## 9.0.0

Grundlegender Umbau: RetroHub ist jetzt eine Plattform für Emulatoren und eigene Spieldateien. (Die nie veröffentlichte 8.2.0 ist hierin aufgegangen.)

### Entfernt
- Alle vorinstallierten Spiele: eingebaute Spiele, nachgeladene HTML5-Spiele, Homebrew-ROMs, Tic-Tac-Toe online, Button Duel.
- Separater NES-Emulator jsnes (NES läuft jetzt über EmulatorJS), Lobbys alter Art, Schriftart Bricolage Grotesque.

### Neu
- 35 Systeme über 32 Emulator-Kerne (EmulatorJS 4.2.3), aus der npm-Registry geladen und per SHA-256 geprüft; einzeln nachladbar im Admin-Bereich.
- Spielebibliothek: Spiele mit einer oder mehreren Dateien je System; Hinzufügen per Upload (bis 2 GB, mit Fortschritt), Download von einer URL (Hintergrundauftrag, Weiterleitungen, Sperre für Server-eigene Adressen) und Import aus einem eingebundenen Ordner (nur lesend, Pfadschutz, CUE mit zugehörigen BIN-Dateien).
- Mehrteilige Spiele werden als ZIP an den Emulator geliefert; Dubletten werden per SHA-256 erkannt; Dateikopf-Prüfung für eindeutige Formate.
- BIOS-Verwaltung je System (Pflicht bei Mega-CD, Lynx, PC-FX, ColecoVision, 3DO).
- Binäre Spielstände bis 160 MB und spielinterner Speicher; 3 Speicherplätze, automatisches Speichern beim Beenden, „Weiterspielen“.
- Couch-Modus neu: Handys werden echte Controller für den Emulator am Fernseher (Steuerkreuz, A/B/X/Y, L/R, Start/Select, Mehrfachberührung).
- Netplay (experimentell) mit lokalem Server nach dem EmulatorJS-Protokoll, nur für angemeldete Konten; Raumübersicht in RetroHub.
- Cross-Origin-Isolation der App (nötig für PSP und MS-DOS).
- Neues, ruhiges Design („Sammlungsarchiv“): Graphit und Stahlblau, Systemschrift, Systemkürzel statt Emojis.
- Migration: eigene, in 8.x hochgeladene ROMs werden samt Spielständen in die Bibliothek übernommen.

### Installer
- Standard-Disk 16 GB (vorher 8 GB).
- Neue Optionen `EMULATORS` (Auswahl) und `IMPORT_DIR` (Bind-Mount, nur lesend) mit Prüfung, ob der Ordner für den unprivilegierten Container lesbar ist.
- Installation ohne Internet: `tools/emulatoren-vorab-laden.sh` lädt und prüft die Emulator-Pakete, `GAMES_DIR` übernimmt sie.
- Selbsttest prüft zusätzlich Emulator-Seite und Netplay; Statusabfragen ohne Pipe (zuvor konnte der Selbsttest zufällig an SIGPIPE scheitern).
- Abschlussmeldung mit Emulatoren, Ports, Import-Ordner und Netplay-Hinweis.

### Behoben während der Entwicklung
- Größengrenzen liefen bei 2 GB über (32-Bit-Verschiebung).
- Emulator-Rahmen wurde bei Zugriff über eine IP-Adresse blockiert (Cross-Origin-Resource-Policy).
- Emulator startete nicht, weil die CSP interne blob:-Abrufe verbot; Startfehler wurden nicht gemeldet.
- Speichern aus dem Menü hing (Vorschaubild nur bei laufender Emulation); PSP-Zustand direkt nach dem Start nicht verfügbar.
- Netplay nutzte wegen eines falschen Einstellungsnamens den fremden Server statt des lokalen; Puffer für den Zustandsabgleich zu klein.
- Nachladewerkzeug lehnte Kerne mit Unterstrich im Namen ab.
- Ergebnis des Ordner-Imports verschwand sofort; Upload ohne Rechtebestätigung zeigte keine Meldung.


## 8.1.0

### Neu
- NES-Emulator (jsnes 2.1.0, Apache-2.0, lokal eingebunden – keine CDN): Bild, Ton, Tastatur, Touch-Steuerung, Gamepads, zweiter Spieler.
- ROM-Quellen in `games/sources.json`: 3 freie NES-Homebrew-Spiele, geladen per festem Link, geprüft per SHA-256 und Dateikopf, freigegeben über die Quarantäne.
- ROM-Upload für Admins (NES, bis 4 MB) mit Rechtebestätigung, Prüfung des Dateikopfs, Dublettenerkennung per SHA-256, Löschen/Ausblenden.
- Spielstände: je Spiel 3 Speicherplätze plus automatisches Speichern beim Beenden, mit Vorschaubild, komprimiert auf dem Server; Lights Out setzt angefangene Rätsel fort; Übersicht und Löschen im Profil; Spielstände sind Teil des Backups.
- Couch-Modus mit echtem QR-Code (eigener Encoder, ISO/IEC 18004): Scannen öffnet RetroHub, nach der Anmeldung tritt das Handy automatisch bei.
- Benutzerverwaltung: Admins können jetzt auch Anzeigenamen ändern.

### Behoben
- Kurze Tastendrücke und schnelles Antippen gingen im Emulator verloren (Drücken und Loslassen zwischen zwei Frames) – werden jetzt mindestens einen Frame gehalten.
- Protokollfenster im Admin-Bereich war per Tastatur nicht scrollbar.
- Auf Handys lag der Schließen-Knopf im Spiel außerhalb des Bildschirms – Spielerleiste kürzt jetzt den Titel.
- Die Knopf-Klasse überschrieb das `hidden`-Attribut (seit 7.3): ausgeblendete Knöpfe wie „Nochmal spielen“ (Higher or Lower) oder „Spielstände“ bei Nicht-ROM-Spielen waren sichtbar.
- Mitgelieferte Tests werden jetzt in den Container übernommen (`/opt/retrohub/tests`).

## 8.0.0

### Neu
- RetroHub-Server (Node.js ≥ 18, ohne npm-Pakete) als systemd-Dienst mit eigenem Dienstkonto und Härtung.
- Konten: Ersteinrichtung mit Einrichtungscode, Anmeldung mit HttpOnly-Sitzungscookie, scrypt-Passwörter, Registrierung durch Admin freigebbar, Kinderprofile, Passwortänderung, CLI zum Zurücksetzen.
- Freunde, Online-Status, Chat-Kanäle, Direktnachrichten, Mitteilungen, serverseitige Turniere – in Echtzeit über eine eigene WebSocket-Implementierung.
- Netzwerk-Multiplayer mit serverseitiger Spiellogik: Tic-Tac-Toe online, Button Duel (2–8 Spieler, Fehlstart-Erkennung), Lobbys, Einladungen, Beitritt per Code.
- Couch-Modus mit echter Verbindung: Fernseher als Anzeige, Handys als Controller.
- Spiele nachladen: 9 quelloffene Spiele, festgelegt auf Commit und Inhalts-Prüfsumme, Quarantäne, Freigabe; Spiegel- und Offline-Archiv-Option; Nachladen aus dem Admin-Bereich.
- Spiele laufen auf eigenem Ursprung (8080/8443) mit eigener CSP; Tracking, Werbung und CDNs der Fremdspiele werden blockiert.
- Administration: Konten, Rollen, Sperren, Passwort-Reset, Registrierung, Systemstatus, Sicherung/Wiederherstellung, Audit-Protokoll, tägliche automatische Sicherung.
- Spielstände, Favoriten und Statistiken serverseitig – auf allen Geräten gleich.

### Behoben während der Prüfung
- Spiele-Download-Fehler brach die Installation ab (ERR-Falle trotz `set +e`) – jetzt nur Warnung.
- Node.js nutzte die System-Zertifikate nicht (Firmen-Proxy) – `NODE_EXTRA_CA_CERTS` gesetzt.
- Browser versuchte nach beendeter Sitzung endlos neu zu verbinden – prüft jetzt die Sitzung und zeigt die Anmeldung.
- Anmeldesperre zählte auch erfolgreiche Anmeldungen – zählt jetzt nur Fehlversuche.
- Administration lief auf Handys über den Rand (lange Quellenangaben) – Listen umbrechen jetzt.
- Neustart des Servers ohne systemd beendete Prozesse per Namensmuster – jetzt über PID-Datei.

## 7.3.0
Siehe Vorgängerversion: Installer mit Validierung und Rollback, responsive Oberfläche, 5 lokale Spiele, strikte CSP, lokale CA.
