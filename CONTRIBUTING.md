# Contributing to NeedleDrop

Thanks for your interest! Bug reports, fixes and small focused improvements are welcome.

## Getting started

```sh
git clone https://github.com/iamamrindersohi/needledrop.git
cd needledrop
npm ci
npm run demo        # builds a synthesized demo library and starts the player
```

Requires Node.js 20.11 or newer. The server and gateway have no runtime dependencies beyond Node;
`music-metadata` is only used by `build.mjs` to read tags.

## Before you open a pull request

1. `npm run check` — syntax check of every script.
2. `npm test` — the end-to-end suite (player, access gateway, static demo). It must stay green on Node 20, 22 and 24 (CI runs all three).
3. Add or update a test in `test/run.mjs` when you change behaviour.
4. Add a line to the `Unreleased` section of [`CHANGELOG.md`](CHANGELOG.md) (create it if missing).

## Guidelines

- **Speed first.** NeedleDrop's point is that music starts at once and never buffers. Changes to
  playback, caching or the network path should say how they were measured (before/after timings).
- **No new runtime dependencies** in `server.mjs` or `access.mjs` without a strong reason.
- **Privacy.** Never commit music, covers, `data/`, or any `config/*.json` other than the examples.
  Demo audio must be public domain (CC0) and credited in `demo-cc0/CREDITS.md`.
- Keep the code style of the surrounding file: plain ES modules, no build step, short comments that
  explain *why*.

## Security issues

Please do **not** open a public issue for vulnerabilities. See [SECURITY.md](SECURITY.md) and use
GitHub's private vulnerability reporting.

## License

By contributing you agree that your contributions are licensed under the [MIT License](LICENSE).
