<div align="center">

# NeedleDrop

**A zero-buffer personal music player for your own library, on your own server.**
Full-quality audio, a tactile vinyl turntable, and instant ~0.1 s skips on every phone.

**[▶ Try the Live Interactive Demo](https://iamamrindersohi.github.io/needledrop/)** *(12 CC0 Public Domain tracks — runs live in your browser)*

[![CI](https://github.com/iamamrindersohi/needledrop/actions/workflows/ci.yml/badge.svg)](https://github.com/iamamrindersohi/needledrop/actions/workflows/ci.yml)
[![Live Demo](https://github.com/iamamrindersohi/needledrop/actions/workflows/pages.yml/badge.svg)](https://github.com/iamamrindersohi/needledrop/actions/workflows/pages.yml)
![Node 20.11+](https://img.shields.io/badge/node-20.11%2B-3c873a)
![Server dependencies: 0](https://img.shields.io/badge/server%20dependencies-0-blue)
![License: MIT](https://img.shields.io/badge/license-MIT-lightgrey)

<br>

<img src="docs/images/hero.webp" alt="NeedleDrop running on desktop and mobile devices" width="100%">

</div>

NeedleDrop turns a folder of music into a private streaming app you and the people you trust can open in any browser or install on a phone's home screen. The runtime server and authentication gateway are pure Node.js with **zero runtime npm dependencies**, engineered from the ground up so music starts immediately and **never buffers mid-listening**.

---

## Contents

- [Why NeedleDrop Never Buffers](#why-needledrop-never-buffers)
- [Measured Performance](#measured-performance)
- [Features & Gallery](#features--gallery)
- [Try It Live or Locally](#try-it-live-or-locally)
- [Use Your Own Music](#use-your-own-music)
- [Put It Online](#put-it-online)
- [System Architecture](#system-architecture)
- [Configuration & Commands](#configuration--commands)
- [FAQ](#faq)
- [Contributing](#contributing)

---

## Why NeedleDrop Never Buffers

Conventional web players treat every song as a fresh cold network request. On mobile cellular links, VPNs, or high-latency proxies, pressing *Next* stalls while sockets negotiate, HTTP cache locks contend, and background downloads starve the active stream.

NeedleDrop eliminates buffering across both the **browser playback engine** and the **Linux network stack**:

<img src="docs/images/zero-buffer-engine.svg" alt="NeedleDrop Zero-Buffer Playback Pipeline" width="100%">

- **Two-ahead device Cache Storage (`blob:` promotion):** While Track `N` plays, NeedleDrop waits until `N` has a `20 s` buffer lead (or 100% arrival) so downloads never compete, then sequentially caches `N+1` and `N+2` into `Cache Storage` (`needledrop-audio-v1`, 30-track LRU). Skipping, replaying, and scrubbing run purely from memory/disk `blob:` URLs in **~0.11 s** — even on iOS Safari.
- **HTTP cache lock bypass (`cache: 'no-store'`):** Browsers serialize HTTP-cache writes per URL. Background prefetching with `cache: 'no-store'` eliminates the single-writer lock so pressing *Next* mid-prefetch drops from **1.46 s -> 0.26 s**.
- **Automatic bandwidth yielding:** If a non-cached song must stream immediately or stalls (`onwaiting`), NeedleDrop aborts background preloads (`stopBackgroundDownload()`) so the active stream claims 100% of the connection — crucial on throttled mobile networks and relayed links.
- **500 ms false-buffering debounce + 3 s dead-line watchdog:** Healthy starts (`0.1–0.3 s`) never flash `"Buffering…"` or stutter the spinning vinyl. If incoming `progress` bytes stall for `3 s`, a fresh reconnect kicks in automatically.
- **Service Worker Static Routing API:** Chrome/Edge 123+ bypass the service worker completely for `/api/*`, `/listen/*`, and `/__login` so a sleeping worker adds zero startup latency.

---

## Measured Performance

<img src="docs/images/performance-benchmarks.svg" alt="NeedleDrop Measured Speed and Network Benchmarks" width="100%">

| Optimization | Measured Result | How It Works |
|---|---|---|
| **Repeat page loads** | **`0 B`** (`304 Not Modified`) | HTML + embedded JSON catalog pre-compressed once per library version with **Brotli-11** (`111 KB` -> `23 KB` in demo) + `ETag` / `X-Build` |
| **Skip to pre-cached song** | **`~0.11 s`** (`~0.15 s` live) | Pre-armed standby `<audio>` element promoted with a local `blob:` URL from `Cache Storage` |
| **Skip mid-prefetch** | **`1.46 s` -> `0.26 s`** | Prefetch `fetch()` uses `cache: 'no-store'` to avoid the browser's per-URL HTTP cache writer lock |
| **Direct HTTPS + HTTP/3** | **`0.28 s`** first 256 KB (`0.13 s` TTFB) | Direct Caddy TLS with `flush_interval -1` avoids slow edge-proxy detours (`2–5 s` before cutover) |
| **HTTP/3 QUIC throughput** | **`5.0–6.5 MB/s`** (`= TCP`) | `deploy/sysctl/90-needledrop-net.conf` enables **BBR**, disables `tcp_slow_start_after_idle`, and raises UDP buffers to **7.5 MB** |

---

## Features & Gallery

| | |
|---|---|
| 🎧 **Bit-exact original audio** | Streams your exact files as-is (`MP3`, `AAC/M4A`, `FLAC`, `WAV`, `OGG/Opus`) with byte-range (`206`) seeking. No transcoding, no degraded bitrate copies. |
| 💿 **Tactile vinyl interface** | Continuous `requestAnimationFrame` platter rotation on desktop, counterweighted tonearm drop, album art pressed onto the center label, and smooth animated `@property` color palettes per song. |
| 🗂️ **Zero-config discography** | One top-bar toggle switch per artist folder, ordered Albums & EPs with `Play all` looping, Singles tab, and instant cross-library search. |
| 🔒 **Hardened privacy** | Separate loopback gateway (`access.mjs`) with PBKDF2-SHA256 (600k rounds), HMAC-signed 1-year `__Host-` session cookies, time-constant share links (`/listen/<token>`), `Cache-Control: private` enforcement, and `noindex`. |
| 📱 **Installable PWA + Media Session** | Add to Home Screen on iOS & Android; full lock-screen and desktop media flyout controls with cover artwork, live progress scrubber (`setPositionState`), and 10 s seek actions. |
| 🪶 **Tiny footprint** | Zero runtime npm dependencies for `server.mjs` and `access.mjs`. Incremental `build.mjs` hard-links audio files (zero duplicate disk usage) and deduplicates cover art by SHA-256. |

<div align="center">

<table>
  <tr>
    <td align="center"><img src="docs/images/phone-player.webp" width="195" alt="NeedleDrop mobile player"><br><sub><b>Now Playing</b><br>Dynamic palette &amp; spinning label</sub></td>
    <td align="center"><img src="docs/images/phone-albums.webp" width="195" alt="NeedleDrop albums list"><br><sub><b>Albums &amp; EPs</b><br>Newest-first discography</sub></td>
    <td align="center"><img src="docs/images/phone-album.webp" width="195" alt="NeedleDrop album tracklist"><br><sub><b>Album Track Order</b><br>Track numbers &amp; Play all</sub></td>
    <td align="center"><img src="docs/images/phone-login.webp" width="195" alt="NeedleDrop private sign-in"><br><sub><b>Private Gate</b><br>PBKDF2 + 1-yr rolling cookie</sub></td>
  </tr>
</table>

<details>
<summary><b>Desktop library drawer preview</b></summary>
<br>
<img src="docs/images/desktop-library.webp" alt="NeedleDrop desktop view with frosted library drawer open" width="88%">
</details>

</div>

---

## Try It Live or Locally

- **Live in your browser (free GitHub Pages host):** **[iamamrindersohi.github.io/needledrop](https://iamamrindersohi.github.io/needledrop/)**
  Runs the exact production frontend and `Cache Storage` pre-caching engine with 12 verified **CC0 1.0 Public Domain** tracks (see [demo-cc0/CREDITS.md](demo-cc0/CREDITS.md)).

- **Run locally in 60 seconds** (requires [Node.js](https://nodejs.org) 20.11+):

```bash
git clone https://github.com/iamamrindersohi/needledrop.git
cd needledrop
npm install
npm run demo:cc0      # starts NeedleDrop at http://localhost:4680 with the 12 CC0 tracks
```

Or run `npm run demo` to synthesize a completely offline 19-track fictional library locally in `demo/`.

---

## Use Your Own Music

**1. Drop your folders into `music/`** (one folder per artist = one filter switch in the top bar):

```text
music/
├── Artist Name/
│   ├── 2024 - Album Name/            ← "YEAR - Name"; add [EP] to mark as EP
│   │   ├── 01 - First Song.mp3       ← leading numbers set track order (tags win)
│   │   ├── 02 - Second Song.flac
│   │   └── cover.jpg                 ← optional; falls back to embedded file artwork
│   ├── 2023 - Night Drive [EP]/
│   │   └── ...
│   └── Singles/                      ← or loose files directly under the artist folder
│       ├── 2025 - A Single.m4a       ← "YEAR - Title" attaches a release year
│       └── 2025 - A Single.png       ← optional per-single cover matching filename
└── Another Artist/
    └── ...
```

<details>
<summary><b>All supported folder &amp; metadata rules</b></summary>

| Pattern | Result |
|---|---|
| `2024 - Name`, `[2024] Name`, `Name (2024)` | Release *Name* from *2024* |
| `Name [EP]`, `Name (EP)`, `Name - EP` | Marked as `EP` (otherwise 1 track = `Single`, >1 = `Album`) |
| `Name [Single]`, `Name [Album]` | Forces release type |
| `release.json` inside any folder | Overrides release & track fields: `{"name", "year", "type", "tracks": {"file.mp3": {"title", "artist", "order"}}}` |
| `01 - Title`, `01. Title`, `01 Title`, `1-03 Title` | Sets track / disc-track order (`7 Rings.mp3` stays a title) |
| `CD 2/` or `Disc 2/` sub-folders | Multi-disc ordering |
| `cover`, `folder`, `front`, `album`, `artwork` (`.jpg/.png/.webp`) | Album cover (or single image in folder) |
| Names starting with `.` or `_` | Ignored |

Embedded audio tags (`title`, `artist`, `track`, `disc`, `year`, embedded cover) take precedence when present.

</details>

**2. Build the catalog** (incremental — skips unchanged songs and prunes removed ones):

```bash
npm run build
```

**3. Start the player** at `http://localhost:4680`:

```bash
npm start
```

---

## Put It Online

Configure authentication and allowed domains once, then start the access gateway on `127.0.0.1:4690`:

```bash
npm run setup          # site name, password, hostnames, optional share link
npm run access         # starts the auth gateway alongside npm start
```

| Deployment Path | Best For | Setup |
|---|---|---|
| **Direct Caddy HTTPS/HTTP3 + BBR** | Fastest playback from a VPS / cloud VM (`80`/`443` open) | [`deploy/caddy/Caddyfile.example`](deploy/caddy/Caddyfile.example) + [`deploy/sysctl/90-needledrop-net.conf`](deploy/sysctl/90-needledrop-net.conf) |
| **Cloudflare Tunnel** | Your own domain with zero open router/firewall ports | Point `music.example.com` -> `http://127.0.0.1:4690` in Zero Trust |
| **Tailscale Serve** | Strictly your own Tailnet devices, no domain needed | `tailscale serve --bg --https=8445 http://127.0.0.1:4690` |

On Ubuntu/Debian/Raspberry Pi, `sudo ./deploy/install.sh --with-net-tuning` installs `/opt/needledrop` under two sandboxed systemd units (`needledrop`, `needledrop-access`) and applies kernel BBR + HTTP/3 buffer tuning. Full walkthrough in **[docs/deploy.md](docs/deploy.md)**.

Share links (`npm run setup -- --share`) let trusted guests listen without entering your password; `--revoke-share` disables them and `--logout-all` invalidates every active cookie immediately.

---

## System Architecture

<img src="docs/images/architecture-stack.svg" alt="NeedleDrop system architecture and security boundary" width="100%">

| Component | Purpose | Dependencies |
|---|---|---|
| [`server.mjs`](server.mjs) | Loopback player server: pre-compressed Brotli-11 shell, ETag/304, hashed immutable static assets, byte-range original audio streaming | **0** |
| [`access.mjs`](access.mjs) | Internet-facing auth proxy: PBKDF2-SHA256 login, share tokens, 1-yr rolling `__Host-` cookies, `:443` normalization, `Cache-Control: private` enforcement | **0** |
| [`build.mjs`](build.mjs) | Incremental folder indexer: reads audio tags & embedded art, hard-links streams, deduplicates covers by SHA-256 | `music-metadata` |
| [`public/`](public) | Vanilla HTML5 / CSS3 / ES module frontend + Service Worker (`sw.js`) | **0** |
| [`build-pages.mjs`](build-pages.mjs) | Static GitHub Pages demo exporter (`npm run build:pages` -> `site/`) | `build.mjs` |

Deep dive in **[docs/architecture.md](docs/architecture.md)**.

---

## Configuration & Commands

<details>
<summary><b><code>config/player.json</code> &amp; <code>config/access.json</code></b> (git-ignored, see <a href="config"><code>config/*.example.json</code></a>)</summary>

**`config/player.json`** (`$NEEDLEDROP_CONFIG`):
- `siteName`: Brand title in header, browser tab, and PWA manifest (default `"NeedleDrop"`)
- `musicDir` / `dataDir`: Source audio folder and built catalog/hard-link cache (keep on the same filesystem for zero-copy hard links)
- `port`: Loopback listen port (`4680`)
- `trustedHosts`: Optional host allow-list if fronting `server.mjs` directly behind a custom proxy

**`config/access.json`** (`$NEEDLEDROP_ACCESS_CONFIG`):
- `siteName`, `tagline`: Displayed on the sign-in screen
- `hosts`: Explicit allowed hostnames (`["music.example.com", "box.tailnet.ts.net:8445"]`)
- `allowQuickTunnel`: Allow `*.trycloudflare.com` quick tunnels
- `passwordHash`, `passwordSalt`, `sessionKey`, `shareKeyHash`: Generated by `npm run setup`

</details>

| Command | Action |
|---|---|
| `npm run demo` | Synthesize local 19-track library and run player at `:4680` |
| `npm run demo:cc0` | Run player at `:4680` with the 12 bundled CC0 tracks |
| `npm run build` | Incrementally scan `music/` into `data/catalog.json` |
| `npm run build:pages` | Export standalone static live demo site into `site/` |
| `npm run setup` | Configure site name, password, hosts, share links (`-- --share`, `--revoke-share`, `--logout-all`) |
| `npm start` / `npm run access` | Start player (`:4680`) and auth gateway (`:4690`) |
| `npm run check` / `npm test` | Syntax check and 34-assertion end-to-end test suite |

**Keyboard shortcuts:** `Space` play/pause · `N` / `P` next, previous · `←` `→` seek 10 s · `Shift + ←` `→` previous, next · `M` mute · `/` search · `Esc` close library.

---

## FAQ

<details>
<summary><b>Which audio formats work?</b></summary>

MP3, AAC/M4A, and FLAC play natively across desktop and iOS Safari. WAV works everywhere with larger files; OGG/Opus works across Chromium/Firefox and modern iOS. Audio is never transcoded.
</details>

<details>
<summary><b>Does NeedleDrop duplicate my music on disk?</b></summary>

No. `build.mjs` hard-links files from `music/` into `data/stream-cache/` so zero extra storage is used. (Falls back to copying only if `music/` and `data/` span different drives or permissions disallow linking.)
</details>

<details>
<summary><b>How much phone storage does the zero-buffer cache use?</b></summary>

Up to 30 recently played/prefetched songs (`~250 MB` at 320 kbps), evicted least-recently-used automatically. Clearing site data removes it cleanly.
</details>

<details>
<summary><b>Can I run it on Windows, macOS, or Raspberry Pi?</b></summary>

Yes — Node.js runs everywhere identically. The `deploy/` systemd units and `sysctl` tuning are specifically for Linux servers.
</details>

---

## Contributing

Bug reports and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Release notes are in
[CHANGELOG.md](CHANGELOG.md). Please report security issues privately as described in [SECURITY.md](SECURITY.md).

---

## License & Demo Credits

- Code & procedural artwork: **[MIT License](LICENSE)**.
- Demo audio in `demo-cc0/`: **CC0 1.0 Universal (Public Domain)** tracks by Bryan Teoh, John Bartmann, and HinaCC0 — see [`demo-cc0/CREDITS.md`](demo-cc0/CREDITS.md).
- NeedleDrop is a personal player: only host audio you own or have rights to stream, and keep `access.mjs` enabled unless the music is dedicated to the public domain.
