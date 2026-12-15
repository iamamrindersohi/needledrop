# Changelog

All notable changes to NeedleDrop are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed
- `music-metadata` 11.16.1 -> 13.4.0 (used only by the library builder).
- GitHub Actions: `checkout` and `setup-node` v7, `upload-pages-artifact` and `deploy-pages` v5.

## [1.1.1] - 2026-12-15

### Security
- Sign-in rate limit: each attempt is now counted before the request body is read. Previously, many
  sign-in requests sent at the same moment all passed the 8-per-minute check before any of them was
  counted, so the limit could be bypassed and each guess cost the server a full PBKDF2 run.
  The test suite now sends a burst of slow parallel guesses to keep this fixed.

### Added
- `CHANGELOG.md`, `CONTRIBUTING.md`, issue and pull request templates.
- Dependabot: weekly update checks for npm packages and GitHub Actions.

## [1.1.0] - 2026-12-13

Renamed from `turntable-music-player` to **NeedleDrop**.

### Added
- Zero-buffer playback: the next two songs are saved in Cache Storage (30-song LRU) and played from
  `blob:` URLs, so skip, replay and seek take about 0.1 s, including on iOS Safari.
- Live demo on GitHub Pages with 12 CC0 public-domain tracks (`npm run build:pages`, `demo:cc0`).
- Album covers on the spinning record label and in library rows.
- Linux network tuning (`deploy/sysctl/90-needledrop-net.conf`): BBR, no slow start after idle,
  7.5 MB UDP buffers for HTTP/3.
- `deploy/caddy/Caddyfile.example` for direct HTTPS + HTTP/3.
- Architecture and benchmark diagrams in `docs/`.

### Changed
- Background downloads stop whenever the song being played has to stream, so it gets the whole connection.
- Prefetch uses `cache: 'no-store'`, so pressing Next during a download no longer waits for the whole
  file (1.46 s -> 0.26 s).
- "Buffering…" appears only after a real wait of more than 0.5 s; a dead connection is retried after 3 s.
- The service worker uses the Static Routing API so `/api/*`, `/listen/*` and `/__login` skip it.
- systemd units renamed to `needledrop.service` and `needledrop-access.service`.

## [1.0.0] - 2026-12-09

First public release, as `turntable-music-player`.

### Added
- Folder-based library builder (`build.mjs`): artist / release folders, tags, covers and track order.
- Player server (`server.mjs`) with a page that embeds the catalog, compressed once per library version.
- Access gateway (`access.mjs`): password sign-in, share links and signed session cookies.
- Turntable player UI, installable as a PWA, with an offline-capable service worker.
- Setup script, synthesized demo library, systemd units, deployment and architecture docs.
- End-to-end test suite and CI on Node 20, 22 and 24.

[Unreleased]: https://github.com/iamamrindersohi/needledrop/compare/v1.1.1...HEAD
[1.1.1]: https://github.com/iamamrindersohi/needledrop/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/iamamrindersohi/needledrop/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/iamamrindersohi/needledrop/releases/tag/v1.0.0
