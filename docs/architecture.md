# How Turntable works

Notes for anyone who wants to change or extend it. The whole app is plain Node.js and browser JavaScript:
no framework, no bundler, no database.

## The three programs

```mermaid
flowchart TB
    subgraph build["npm run build (when music changes)"]
        M[("music/")] --> BU["build.mjs"]
        BU --> C["data/catalog.json<br/>one entry per song"]
        BU --> SC["data/stream-cache/<br/>&lt;id&gt;.mp3 (hard link) + &lt;id&gt;.json"]
        BU --> CV["data/covers/<br/>&lt;hash&gt;.jpg"]
    end
    subgraph run["Always running"]
        AC["access.mjs :4690"] -->|"signed-in requests,<br/>keep-alive"| SV["server.mjs :4680"]
        SV --> C & SC & CV
    end
    Internet((Tunnel)) --> AC
```

### `build.mjs`: the library builder

1. Walks `music/<Artist>/<Release>/…` (and loose singles), reads tags with
   [music-metadata](https://github.com/borewit/music-metadata).
2. Gives each song a stable id: a hash of its path inside `music/`.
3. Hard-links the file to `data/stream-cache/<id>.<ext>` (copies if linking isn't possible) and writes
   `<id>.json` with its size, mtime and parsed tags. Next build, unchanged files are skipped without opening them.
4. Stores covers once by content hash, so an album with twelve songs has one cover file.
5. Writes `catalog.json` atomically (temp file and rename), then deletes stream and cover files that nothing uses.

A song in `catalog.json`:

```json
{
  "id": "c6OxAaU38-YJJ6KI",
  "title": "Neon Harbor",
  "artist": "Velvet Orbit",
  "artistKey": "velvet-orbit",
  "artistName": "Velvet Orbit",
  "album": "Midnight Signals",
  "releaseName": "Midnight Signals",
  "releaseType": "Album",
  "releaseYear": 2025,
  "trackOrder": 1,
  "duration": 32,
  "coverArt": "r7XIfNpgpxfPHvmk.png",
  "contentType": "audio/wav",
  "suffix": "wav"
}
```

### `server.mjs`: the player server

| Route | Response | Cache-Control |
|---|---|---|
| `/` | The app page with the whole song list embedded as JSON, built and brotli/gzip-compressed **once per library version** | `private, no-cache, no-transform` + ETag (`304` on repeat visits) |
| `/app.js?v=<hash>`, `/style.css?v=…`, `/queue.js?v=…` | Static files, compressed once at start-up. The server writes the hashes into the page, so there are no manual version bumps | `private, max-age=31536000, immutable` |
| `/api/stream/<id>?v=<version>` | The original audio file, with byte ranges for seeking. `v` comes from the file's size and mtime, so a changed file gets a new URL | `private, max-age=31536000, immutable` |
| `/api/cover/<file>` | Cover image | `private, max-age=86400` |
| `/api/pool` | The song list as JSON (used when the page has none embedded) | `private, no-cache` + ETag |
| `/api/playlists`, `/api/playlists/<artist>` | One list per artist, plus *All Music* | `private, no-store` |
| `/health` | `{"ok": true, "tracks": N}` | `no-store` |

It answers only to `localhost` / `127.0.0.1` host names (plus `trustedHosts`), so it can't be reached around the
gateway even if a port is exposed by mistake. It reloads `catalog.json` when the file changes and pre-builds the
compressed page in the background, so the first visitor after a rebuild doesn't wait for compression.

### `access.mjs`: the gateway

- `/__login`: sign-in page and form (same-origin `POST` only, 8 failures per minute max, PBKDF2 check).
- `/listen/<token>`: share link. The token's SHA-256 is compared in constant time, then a share session starts.
- Everything else needs a valid session cookie (HMAC-SHA256 signed, 30 days) and is proxied to the player.
- Responses keep the player's caching but are always forced to `private`, so a CDN never stores them.
- Host names outside the allow-list get `403`. `X-Robots-Tag: noindex` everywhere, and `robots.txt` disallows all.

## In the browser

| File | Role |
|---|---|
| `index.html` | Markup and inline SVG for the turntable. The server fills in the site name and song list |
| `app.js` | Player, queue, library drawer, artist switches, theme colours, Media Session, device song cache |
| `queue.js` | Shuffle and album/EP grouping helpers |
| `style.css` | All styling. Theme colours are registered custom properties so they animate between songs |
| `sw.js` | Service worker: serves the saved page instantly and refreshes it in the background. It never touches audio |

### Playback engine

- Two `<audio>` elements: the active one and a standby one that's swapped in for gapless-feeling skips.
- When a song starts, the **next song is downloaded in full** into Cache Storage (`turntable-audio-v1`) and played
  later from a `blob:` URL. Skips, replays and seeks then need no network at all, on every browser including iOS Safari.
- The 30 most recently used songs are kept. Older ones are removed.
- If a saved copy fails to play, the player falls back to streaming the same original file.
- Stalls are retried on the same full-quality file. There is no lower-quality fallback by design.
- Nothing autoplays: at launch the player only reads the first song's metadata.

## Making changes

```bash
npm run demo          # a library to work with on http://localhost:4680
npm run check         # syntax check
npm test              # end-to-end tests against the demo
```

After editing files in `public/`, restart `server.mjs`: it hashes and compresses them at start-up.
Bump `SHELL_CACHE` in `sw.js` only when you change the service worker's own logic.
