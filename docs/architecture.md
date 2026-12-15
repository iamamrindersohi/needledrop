# How NeedleDrop Works

Engineering notes for anyone inspecting, benchmarking, or extending NeedleDrop. The entire server and client stack is plain Node.js and native browser ES modules — zero runtime npm dependencies on the server, zero frontend framework, zero bundler, and zero database.

## Visual Architecture

<img src="images/architecture-stack.svg" alt="NeedleDrop system architecture and loopback security boundary" width="100%">

## Zero-Buffer Playback Pipeline

Most web audio players either stream every track cold (stalling whenever mobile bandwidth fluctuates) or build a bloated offline sync client. NeedleDrop keeps playback instantaneous on every device — including iOS Safari and cellular links — with a disciplined four-stage client engine:

<img src="images/zero-buffer-engine.svg" alt="NeedleDrop sequential two-ahead Cache Storage playback pipeline" width="100%">

### Why each safeguard exists

1. **`cache: 'no-store'` on prefetch (`public/app.js`):** Browsers allow only one HTTP cache writer per URL at a time. When prefetching used the default HTTP cache, pressing **Next** mid-prefetch forced `<audio>` to stall until the entire background fetch completed (measured `1.46 s` buffering vs `0.26 s` with `cache: 'no-store'`). Finished files are persisted directly into Cache Storage (`needledrop-audio-v1`), so the HTTP cache is unnecessary for preloads.
2. **Sequential lead gate (`currentSongSettled()`):** Background downloading never starts until the active track is `100%` buffered or holds a `>= 20 s` buffer lead after `>= 3 s` of playback. Downloading two tracks simultaneously halves throughput and causes micro-stalls on constrained mobile lines.
3. **Two-ahead promotion (`secondUpcomingTrack()`):** Once `N+1` finishes into Cache Storage and its `blob:` URL is pre-armed on the standby `<audio>` element, `N+2` is prefetched too — making consecutive skips instant (`~0.11 s`).
4. **Bandwidth yielding (`stopBackgroundDownload()`):** Whenever a non-cached track must stream immediately, or stalls mid-song (`onwaiting`), background preloading aborts immediately so the active stream gets 100% of the socket.
5. **500 ms buffering debounce (`showBufferingSoon()`):** New tracks naturally take `100–300 ms` for first bytes; NeedleDrop waits `500 ms` before showing `"Buffering…"` or halting the platter spin so healthy starts stay visually glass-smooth.
6. **3 s dead-line watchdog (`watchForStall()`):** Tracks `onprogress` timestamps (`lastDataAt`). Zero incoming bytes for `3 s` (common when phones switch between Wi-Fi/5G or proxy exits) triggers immediate reconnect; slow-but-progressing connections get up to `8 s`.
7. **Service Worker Static Routing (`public/sw.js`):** On Chrome/Edge 123+, `event.addRoutes()` routes `/api/*`, `/listen/*`, and `/__login` straight to the network, bypassing a sleeping Service Worker thread completely.

## The Four Programs

### 1. `build.mjs` — Incremental Library Indexer

1. Walks `music/<Artist>/<Release>/…` (plus `Singles/`, multi-disc `CD 1/` sub-folders, and optional `release.json` overrides), reading tags via [music-metadata](https://github.com/borewit/music-metadata).
2. Assigns each track a deterministic `id` derived from its relative path inside `music/`.
3. Hard-links each original file into `data/stream-cache/<id>.<ext>` (falling back to copy across filesystems) and writes `<id>.json` with size, mtime, and parsed metadata. Subsequent builds skip unchanged tracks without reading audio headers.
4. Stores album artwork once by content hash in `data/covers/`, using race-free atomic temp writes.
5. Atomically swaps `data/catalog.json` and prunes orphaned streams and covers.

```json
{
  "id": "IsWK7A0IPfeMxxyK",
  "title": "Mellow Cafe Vibe",
  "artist": "John Bartmann",
  "artistKey": "john-bartmann",
  "artistName": "John Bartmann",
  "album": "Cafe & City",
  "releaseName": "Cafe & City",
  "releaseType": "Album",
  "releaseYear": 2021,
  "trackOrder": 1,
  "duration": 100,
  "coverArt": "UMo4vISiM1S-z3BZ.png",
  "contentType": "audio/mpeg",
  "suffix": "mp3"
}
```

### 2. `server.mjs` — Zero-Dependency Player Server

| Route | Response | Cache Policy |
|---|---|---|
| `/` | HTML shell with embedded JSON catalog, built & Brotli-11 compressed **once per catalog version** | `private, no-cache, no-transform` + `ETag` (`304` on revisit) + `X-Build` |
| `app.js?v=<hash>`, `style.css?v=…`, `queue.js?v=…` | Pre-compressed static ES modules with content-hashed URLs | `private, max-age=31536000, immutable` |
| `/api/stream/<id>?v=<v>` | Original audio file with `Accept-Ranges: bytes` (`206` seeking, `416` bounds) | `private, max-age=31536000, immutable` |
| `/api/cover/<file>` | Cover image (`png` / `webp` / `jpeg`) with in-memory LRU cache | `private, max-age=86400` + `ETag` |
| `/api/pool` | Pre-compressed JSON catalog | `private, no-cache, no-transform` + `ETag` |
| `/api/playlists`, `/api/playlists/<artist>` | Auto-discovered artist groups + *All Music* | `private, no-store` |
| `/health` | `{"ok": true, "tracks": N}` | `no-store` |

`server.mjs` binds only to `127.0.0.1` (`listenHost`), enforces a loopback/trusted-host check (`403` otherwise), polls `catalog.json` mtime every 15 s in the background (`warmCatalog()`), and pre-warms Brotli/Gzip buffers so the first visitor after a library rebuild pays zero compression cost.

### 3. `access.mjs` — Zero-Dependency Auth Gateway

- `/__login`: Apple-styled dark sign-in form (same-origin `POST` CSRF guard, max 8 failed attempts/min, PBKDF2-SHA256 600,000 iterations).
- `/listen/<token>`: Passwordless share link verified via SHA-256 + `crypto.timingSafeEqual`.
- Rolling 1-year `__Host-` session cookies (`Secure`, `HttpOnly`, `SameSite=Lax`, renewed at most once weekly on `GET /`).
- Reuses persistent HTTP keep-alive sockets (`maxSockets: 256`) to `server.mjs`, strips session cookies upstream, forces `Cache-Control: private` on every reply, normalizes `:443` `Host` headers from HTTP/2 proxies, and sets `X-Robots-Tag: noindex, nofollow, noarchive` + `robots.txt` disallow-all.

### 4. `build-pages.mjs` — Static Live Demo Exporter

Compiles the 12 verified CC0 tracks in `demo-cc0/` alongside the real `public/` modules into a zero-backend static site (`site/`) for GitHub Pages, proving that the exact same Cache Storage + dual-`<audio>` engine runs smoothly over plain HTTPS.

## Development Workflow

```bash
npm run demo          # Fast 19-track synthetic local library at http://localhost:4680
npm run demo:cc0      # Start local server with the 12 CC0 tracks at http://localhost:4680
npm run build:pages   # Build static GitHub Pages bundle into site/
npm run check         # Syntax-check every JS module
npm test              # 34-assertion end-to-end suite (server, gateway, pages bundle)
```

After editing files in `public/`, restart `server.mjs` so startup asset hashes and pre-compressed Brotli/Gzip buffers regenerate automatically.
