# RetroHub (English summary)

**Your own retro game library on your home network** – runs as an unprivileged LXC container on Proxmox VE and is played in the browser on laptops, phones and TVs. No cloud, no third-party accounts, works offline.

> The user interface and the full documentation are in **German** ([README.md](README.md)). This page is a short overview.

![Start page](docs/screenshots/start.png)

> **Important:** RetroHub does **not include any games, ROMs or BIOS files** and does not download any. Only add files you have the rights to – e.g. backups of your own cartridges, homebrew or freely licensed games.

## Features

- **Emulators for 35 systems** via EmulatorJS 4.2.3 (NES, SNES, N64, Game Boy/Color/Advance, DS, Virtual Boy, PlayStation, PSP, Master System, Mega Drive, Game Gear, Mega-CD, 32X, Saturn, Atari 2600/5200/7800/Lynx/Jaguar, PC Engine, PC-FX, Neo Geo Pocket, WonderSwan, ColecoVision, 3DO, arcade (FBNeo, MAME 2003+), Amiga, C64/C128/PET/Plus4/VIC-20, MS-DOS). Not possible in the browser: GameCube, Wii, PS2.
- **Game library:** upload (up to 2 GB, multiple files per game), download from a URL, or import from a read-only NAS folder; cover art, description, year, genre; multi-disc games with automatic `.m3u`; BIOS management per system.
- **Save states on the server:** three slots plus autosave on exit, in-game save memory; a history restores overwritten or deleted saves (10 per game, 30 days).
- **Daily play time for kids:** parents set minutes per day and allowed hours; enforced by the server; children can ask for more time and parents decide live from a notification, or extend with a parent password.
- **Collections and filters:** own collections (e.g. “German”), automatic ones (for kids, two players, per genre, favourites, recently played), filters by system, genre, rating and players.
- **Weak devices:** a faster alternative emulator for Nintendo DS, Nintendo 64 and Sega systems, selectable per device.
- **Kids' profiles with age ratings:** children only see and start games up to their limit; unrated games stay hidden.
- **TV mode with profile selection:** a set-up TV shows “Who's playing?” without signing in – children start with one press, adults with a 4-digit PIN; fully usable with a gamepad, no administration on the TV.
- **Couch mode:** one screen runs the game, up to four phones act as controllers (QR code).
- **Netplay** on the local network (experimental) with a built-in server compatible with EmulatorJS.
- **Single sign-on (optional):** accept the login of an upstream reverse proxy (`Remote-User` header, e.g. Caddy `forward_auth`, Authelia, Authentik or a home-network portal) – only from one configured proxy IP (`TRUSTED_PROXY`). Unknown users get a regular account automatically; `PORTAL_NAME` sets how the portal is called in the UI, `PORTAL_SKIP_USERS` lists technical portal accounts that are never signed in, `PORTAL_URL` adds a “sign out at the portal” link.
- **Status self-check:** disk space, daily backup, emulator files, save states and the last update at a glance; a home-network portal can read it with the portal key (`GET /api/portal/health`).
- Friends, chat, tournaments, full backup including game files, offline installation.

<p align="center">
  <img src="docs/screenshots/bibliothek.png" alt="Game library with cover art and system badges" width="62%">
  <img src="docs/screenshots/controller.png" alt="Phone used as a controller in couch mode" width="22%">
</p>

## Status

RetroHub has been running continuously on a real Proxmox VE 9.1 host since version 9.2.0 (Debian 13, systemd, HTTPS behind a reverse proxy). Updates were applied there with the release archive, without data loss. Tested with games on NES, Game Boy Advance, Nintendo DS and PSP. Details (German): [docs/TESTBERICHT.md](docs/TESTBERICHT.md). Feedback from other Proxmox hosts, Firefox, Safari, mobile devices and gamepads is very welcome as an [issue](../../issues).

## Installation

Download the latest `RetroHub-vX.Y.Z-AutoInstaller.tar.gz` and its `.sha256` from [Releases](../../releases), copy them to the Proxmox host and run:

```bash
sha256sum -c RetroHub-v*-AutoInstaller.tar.gz.sha256
tar -xzf RetroHub-v*-AutoInstaller.tar.gz && cd RetroHub-v*/
./install.sh --dry-run
./install.sh
```

Step-by-step guide (German): [INSTALLATIONSLEITFADEN.md](INSTALLATIONSLEITFADEN.md).

The installer prints the address and a **setup code** used to create the first (admin) account in the browser. Options are set as environment variables, e.g. `IMPORT_DIR=/mnt/nas/games ./install.sh` or, behind a reverse proxy, `TRUSTED_PROXY=192.168.1.5 PORTAL_URL=https://portal.example.lan ./install.sh`; see `./install.sh --help`. Updates keep all data and settings: `VMID=<id> ./install.sh --update`.

## Development

```bash
npm ci && (cd server && npm ci --omit=dev)
npm run check   # ShellCheck, JS syntax, CSS, version consistency
npm test        # backend test suite
npm run test:ui # UI test in a real browser (needs Chrome/Chromium)
npm run build   # release archive in dist/
```

## License

RetroHub is MIT licensed. Emulators and cores are downloaded during installation and keep their own licenses (EmulatorJS: GPL-3.0) – see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). All trademarks belong to their owners; RetroHub is not affiliated with them.
