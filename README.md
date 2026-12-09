<div align="center">

# Turntable

**A fast, private music player for your own library, on your own server.**
Full-quality audio, a vinyl turntable you can watch spin, and instant skips on every phone.

[![CI](https://github.com/iamamrindersohi/turntable-music-player/actions/workflows/ci.yml/badge.svg)](https://github.com/iamamrindersohi/turntable-music-player/actions/workflows/ci.yml)
![Node 20.11+](https://img.shields.io/badge/node-20.11%2B-3c873a)
![Server dependencies: 0](https://img.shields.io/badge/server%20dependencies-0-blue)
![License: MIT](https://img.shields.io/badge/license-MIT-lightgrey)

<img src="docs/images/hero.webp" alt="Turntable on a desktop browser and two phones" width="100%">

</div>

Turntable turns a folder of music into a personal streaming site that you and the people you choose
can open from any browser, and install on a phone's home screen like an app. It's three small Node.js
programs. The server itself needs no npm packages and very little memory, so a small home server or a free cloud VM is plenty.

## Contents

- [Features](#features)
- [Try it in one minute](#try-it-in-one-minute)
- [Use your own music](#use-your-own-music)
- [Put it online](#put-it-online)
- [How it works](#how-it-works)
- [Why it feels instant](#why-it-feels-instant)
- [Configuration](#configuration)
- [Commands](#commands)
- [FAQ](#faq)

## Features

| | |
|---|---|
| 🎧 **Full quality, always** | Every song is streamed exactly as it sits in your folder: MP3, AAC/M4A, FLAC, WAV, OGG/Opus. No transcoding, no "data saver" copies. |
| ⚡ **Instant on phones** | The page opens from a copy saved on the device. While a song plays, the next one is downloaded and kept on the phone, so *Next* starts in about 0.1 s and seeking never waits. |
| 💿 **A turntable, not a list** | The record spins and the tonearm drops when music plays. The album cover sits on the record label, and the colours change with each song. |
| 🗂️ **Albums, EPs, singles, search** | The library is built from your folders: one switch per artist, albums in order, singles in their own tab, and search across everything. |
| 🔒 **Private by design** | Password sign-in, optional share links, signed cookies, and a strict allow-list of web addresses. Every response is `private`, so no CDN ever stores your music. |
| 📱 **Installable app** | Add it to the home screen on iPhone or Android. Lock-screen controls with album art, keyboard shortcuts on desktop. |
| 🧘 **Calm by default** | Nothing plays until you press Play. No accounts, no tracking, no ads, no external requests. |
| 🪶 **Tiny and easy to run** | Two long-running Node processes and two systemd services. The library builder skips songs that haven't changed, and uses hard links so your music isn't stored twice. |

<table>
  <tr>
    <td align="center"><img src="docs/images/phone-player.webp" width="200" alt="Player on a phone"><br><sub>Now playing</sub></td>
    <td align="center"><img src="docs/images/phone-albums.webp" width="200" alt="Albums"><br><sub>Albums and EPs</sub></td>
    <td align="center"><img src="docs/images/phone-album.webp" width="200" alt="An album"><br><sub>Album in track order</sub></td>
    <td align="center"><img src="docs/images/phone-login.webp" width="200" alt="Sign in"><br><sub>Private sign-in</sub></td>
  </tr>
</table>

> All the music in these screenshots is made up: `npm run demo` synthesizes it on your computer, covers included.

## Try it in one minute

You need [Node.js](https://nodejs.org) 20.11 or newer.

```bash
git clone https://github.com/iamamrindersohi/turntable-music-player.git
cd turntable-music-player
npm install
npm run demo
```

Open **http://localhost:4680**. The demo creates three fictional artists with albums, an EP and singles
(about 20 short songs and their covers, all generated locally in a few seconds) in `demo/`, and starts the player.
Your own music and settings are never touched.

## Use your own music

**1. Put your music in `music/`**, one folder per artist:

```text
music/
├── Artist Name/
│   ├── 2024 - Album Name/            ← "YEAR - Name". Add [EP] to make it an EP
│   │   ├── 01 - First Song.mp3       ← "01 - " sets the order (tags win if present)
│   │   ├── 02 - Second Song.flac
│   │   └── cover.jpg                 ← optional, otherwise artwork inside the files is used
│   ├── 2023 - Night Drive [EP]/
│   │   └── ...
│   └── Singles/                      ← or just put singles loose in the artist folder
│       ├── 2025 - A Single.m4a       ← "YEAR - Title" gives a single its year
│       └── 2025 - A Single.jpg       ← a single's own cover (same name as the song)
└── Another Artist/
    └── ...
```

<details>
<summary><b>All the naming rules</b></summary>

| You write | Turntable reads |
|---|---|
| `2024 - Name`, `[2024] Name`, `Name (2024)` | Release *Name* from *2024* |
| `Name [EP]`, `Name (EP)`, `Name - EP` | An EP (otherwise one song = single, more = album) |
| `Name [Single]`, `Name [Album]` | Force the type |
| `release.json` in the folder | Overrides everything: `{"name": "…", "year": 2024, "type": "Album"}` |
| `01 - Title`, `01. Title`, `01 Title` | Track 1 |
| `1-03 Title`, `CD 2/` or `Disc 2/` sub-folders | Disc 1 track 3, disc 2 |
| `7 Rings.mp3` | A title starting with a number stays a title |
| `cover`, `folder`, `front`, `album`, `artwork` `.jpg/.png/.webp` | The album cover (or the only image in the folder) |
| Files or folders starting with `.` or `_` | Ignored |

Tags (title, artist with features, track and disc numbers, year, embedded artwork) are read when present and
win over file names. The artist folder name is the artist's switch in the top bar.

</details>

**2. Build the library** (re-run it whenever you add or change music, it only processes what changed):

```bash
npm run build
```

```text
  Artist Name: 42 songs, 3 albums/EPs, 158 min
  Another Artist: 17 songs, 1 albums/EPs, 61 min
Built 59 songs from 2 artists in 0.4 s (59 new or changed) -> data/catalog.json
```

**3. Start the player** and open http://localhost:4680:

```bash
npm start
```

The player only answers on `localhost`. To reach it from other devices, put it online with a password (next section).

## Put it online

```bash
npm run setup          # site name, password, web addresses, optional share link
npm run access         # the password gate on http://localhost:4690 (run next to npm start)
```

Then pick how the world reaches port 4690. In each case **no port is opened on your router or firewall**:

| | Best for | How |
|---|---|---|
| **Cloudflare Tunnel** | Your own domain (`music.example.com`), anyone can open it | Zero Trust → Networks → Tunnels → *Create*, add a public hostname pointing at `http://127.0.0.1:4690`, run `cloudflared` with the token |
| **Tailscale** | Only your own devices, no domain needed | `tailscale serve --bg --https=8445 http://127.0.0.1:4690` |
| **Quick tunnel** | Trying it out | `cloudflared tunnel --url http://127.0.0.1:4690` (random address, changes on restart, set `allowQuickTunnel`) |

Add the address you end up with to *web addresses* in `npm run setup`. Turntable refuses any host name it doesn't know.

**On a Linux server**, `sudo ./deploy/install.sh` installs everything to `/opt/turntable` as two hardened systemd
services. The step-by-step guide (Oracle Cloud free tier, Raspberry Pi, any VPS) is in **[docs/deploy.md](docs/deploy.md)**.

**Share links** let someone listen without the password: `npm run setup -- --share` prints one.
Making a new one turns off the old one, and `--revoke-share` turns sharing off.

## How it works

```mermaid
flowchart LR
    subgraph devices["Your devices"]
        B["Browser or installed app<br/>(phone, tablet, desktop)"]
    end
    B -- "HTTPS" --> T{{"Cloudflare Tunnel<br/>or Tailscale"}}
    subgraph server["Your server (Linux, Raspberry Pi, free cloud VM, or this computer)"]
        T --> A["<b>access.mjs</b><br/>password · share links · host allow-list<br/>127.0.0.1:4690"]
        A --> S["<b>server.mjs</b><br/>app · song list · audio · covers<br/>127.0.0.1:4680"]
        S --> D[("data/<br/>catalog.json<br/>stream-cache/ · covers/")]
        M[("music/<br/>Artist / Album / songs")] --> BU["<b>build.mjs</b><br/>reads tags and covers"]
        BU --> D
    end
```

| Part | What it does |
|---|---|
| `build.mjs` | Scans `music/`, reads tags and artwork, writes `data/catalog.json`, and hard-links each song into `data/stream-cache/`. Skips unchanged songs and deletes leftovers of removed ones. |
| `server.mjs` | Serves the app, the song list (built into the page), covers, and the audio with byte-range seeking. Compresses everything once per version, not per request. Zero dependencies. |
| `access.mjs` | The only part facing the internet: sign-in page, share links, signed session cookies, host allow-list, rate limiting. Proxies everything else to `server.mjs` over a kept-alive connection. Zero dependencies. |
| `public/` | The player: plain HTML, CSS and JavaScript modules. No framework, no build step. `sw.js` keeps the page available offline. |

More detail in **[docs/architecture.md](docs/architecture.md)**.

## Why it feels instant

```mermaid
sequenceDiagram
    autonumber
    actor You
    participant App as Player (browser)
    participant Phone as Saved on the device
    participant Server
    You->>App: Open the site
    App->>Phone: Show the saved page right away
    App->>Server: Anything new? (If-None-Match)
    Server-->>App: 304 Not Modified, 0 bytes
    Note over App: Nothing plays until you press Play
    You->>App: Play
    App->>Server: GET /api/stream/<id>?v=<version> (range requests)
    Server-->>App: The original file, playback starts while it downloads
    App->>Server: Meanwhile: download the next song in full
    App->>Phone: Keep it (the last 30 songs)
    You->>App: Next
    Phone-->>App: Plays from the device in about 0.1 s
```

```mermaid
xychart-beta
    title "What a phone downloads to open the player (KB, demo library)"
    x-axis ["Uncompressed", "First visit", "Every visit after"]
    y-axis "KB" 0 --> 120
    bar [111, 23, 0]
```

| What | Kept where | For how long |
|---|---|---|
| The page, with the song list inside | On the device (service worker), checked with an ETag | Until your library or the app changes |
| `app.js`, `style.css`, `queue.js` | Browser cache, the URL carries a content hash | Forever (a change makes a new URL) |
| Songs | Browser cache and Cache Storage on the device, the URL carries `?v=<version>` | Forever per version, up to 30 songs kept |
| Covers | Browser cache | 1 day |

Measured with the demo on a laptop: page ready in about 110 ms, **Next** playing from the device in about 100 ms,
repeat visits cost a 0-byte `304`. Over the internet the first play of a song still depends on your upload speed;
every song after that starts from the phone.

## Configuration

`npm run setup` writes both files in `config/` (git-ignored, keep them private). You can also edit them by hand,
see [`config/*.example.json`](config).

<details>
<summary><b><code>config/player.json</code></b>: the player</summary>

| Key | Default | Meaning |
|---|---|---|
| `siteName` | `"Music"` | Name in the header, browser tab, and home-screen app |
| `musicDir` | `"music"` | Your music folder (relative to the project, or absolute) |
| `dataDir` | `"data"` | Where the song list, song links and covers go. Best on the same disk as `musicDir` (hard links) |
| `port` | `4680` | Player port, on `127.0.0.1` |
| `trustedHosts` | `[]` | Extra host names to answer when you use your own reverse proxy instead of `access.mjs` |

</details>

<details>
<summary><b><code>config/access.json</code></b>: the password gate</summary>

| Key | Meaning |
|---|---|
| `siteName`, `tagline` | Shown on the sign-in page |
| `hosts` | Web addresses to answer, e.g. `["music.example.com", "box.tailnet.ts.net:8445"]` |
| `allowQuickTunnel` | Also answer on `*.trycloudflare.com` (temporary quick tunnels) |
| `passwordHash`, `passwordSalt` | PBKDF2-SHA256 hash of the password (600,000 iterations), never the password itself |
| `sessionKey` | Signs session cookies; replacing it signs everyone out (`npm run setup -- --logout-all`) |
| `shareKeyHash` | SHA-256 of the share-link token (optional) |
| `playerPort`, `accessPort` | `4680` and `4690` |

Environment overrides: `TURNTABLE_CONFIG`, `TURNTABLE_ACCESS_CONFIG`, `PORT`.

</details>

## Commands

| Command | What it does |
|---|---|
| `npm run demo` | Generate the demo library, build it and start the player |
| `npm run build` | Build or update the library from `music/` |
| `npm start` | Start the player (`server.mjs`) on port 4680 |
| `npm run access` | Start the password gate (`access.mjs`) on port 4690 |
| `npm run setup` | Site name, password, web addresses, share link (`-- --share`, `--revoke-share`, `--logout-all`) |
| `npm test` | End-to-end tests: caching, seeking, sign-in, share links, host checks |
| `npm run check` | Syntax-check every script |

**Keyboard:** Space play/pause · N / P next, previous · ← → skip 10 s · Shift + ← → previous, next · M mute · / search · Esc close the library.

## FAQ

<details>
<summary><b>Which audio formats work?</b></summary>

MP3, AAC/M4A and FLAC play in every modern browser, including Safari on iPhone. WAV works everywhere but files are
large. OGG/Opus may not play in Safari on older iPhones. Files are never converted. What you put in is what you hear.
</details>

<details>
<summary><b>How much upload bandwidth do I need?</b></summary>

About as much as the songs themselves: a 320 kbps MP3 is roughly 2.4 MB per minute, and FLAC is often 5 to 7 MB per minute.
Playback starts as soon as the beginning arrives, and the next song downloads while the current one plays.
</details>

<details>
<summary><b>I added songs. When do they show up?</b></summary>

Run `npm run build`. The server notices the new song list right away. A phone that has the player open picks it up
the next time the app is opened, and a song that's playing is never interrupted.
</details>

<details>
<summary><b>How much space does it use on my phone?</b></summary>

Up to 30 songs are kept on the device (about 250 MB at 320 kbps), oldest first out. Clearing the site's data in the
browser removes them.
</details>

<details>
<summary><b>Does the server keep a second copy of my music?</b></summary>

No. Songs are hard-linked into `data/stream-cache/`, which takes no extra space. If `data/` is on another disk
(or Linux blocks the link, for example because the files belong to another user), they're copied instead.
`chown` the music to the user that runs Turntable to keep links working.
</details>

<details>
<summary><b>Can I run it on Windows or macOS?</b></summary>

Yes, everything runs anywhere Node.js does. The `deploy/` folder (systemd services, installer) is for Linux servers.
</details>

<details>
<summary><b>What should I back up?</b></summary>

Your `music/` folder and `config/`. Everything in `data/` can be rebuilt with `npm run build`.
</details>

## Project structure

```text
├── server.mjs          the player server (no dependencies)
├── access.mjs          password and share-link gateway (no dependencies)
├── build.mjs           library builder (uses music-metadata to read tags)
├── setup.mjs           interactive settings and password
├── demo.mjs            generates the royalty-free demo library
├── public/             the app: index.html, app.js, queue.js, style.css, sw.js, icons
├── config/             your settings (git-ignored) and *.example.json
├── deploy/             install.sh and systemd services for Linux servers
├── docs/               deploy guide, architecture notes, screenshots
└── test/run.mjs        end-to-end tests (npm test)
```

## License

[MIT](LICENSE). Turntable is a player. Only put music on it that you have the right to use, and keep the site private
(password, share links only with people you trust) unless you own the rights to share it publicly.
