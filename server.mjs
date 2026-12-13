// NeedleDrop player server: serves the app, the catalog and the audio files from your data folder.
// It listens on loopback only; put access.mjs (password / share links) in front of it to go online.
import http from 'node:http';
import {readFile, stat} from 'node:fs/promises';
import {createReadStream, existsSync, readFileSync, statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {pipeline} from 'node:stream/promises';
import {brotliCompressSync, gzipSync, constants as zlib} from 'node:zlib';
import path from 'node:path';

// Max compression is only ever done once per file/catalog version; per-request responses use a fast level.
const BR_MAX = {params: {[zlib.BROTLI_PARAM_QUALITY]: 11}};
const BR_FAST = {params: {[zlib.BROTLI_PARAM_QUALITY]: 4}};
const shortHash = buf => createHash('sha256').update(buf).digest('base64url').slice(0, 12);

// Config: $NEEDLEDROP_CONFIG (or $TURNTABLE_CONFIG), else ./config/player.json, else built-in defaults.
const configPath = process.env.NEEDLEDROP_CONFIG || process.env.TURNTABLE_CONFIG || path.join(import.meta.dirname, 'config', 'player.json');
const config = existsSync(configPath) ? JSON.parse(await readFile(configPath, 'utf8')) : {};
const siteName = String(config.siteName || 'NeedleDrop');
const publicDir = path.join(import.meta.dirname, 'public');
const dataDir = path.resolve(import.meta.dirname, config.dataDir || 'data');
// Extra Host headers allowed besides localhost (only needed if you proxy without access.mjs).
const trustedHosts = new Set(Array.isArray(config.trustedHosts) ? config.trustedHosts : []);
const streamCache = path.join(dataDir, 'stream-cache');
const coverDir = path.join(dataDir, 'covers');
const catalogPath = config.catalogPath || path.join(dataDir, 'catalog.json');
const idPattern = /^[a-zA-Z0-9_.:-]{1,240}$/;
// Formats the builder accepts; the file is always served exactly as it is in your music folder.
const AUDIO_TYPES = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  opus: 'audio/ogg'
};

let catalogState = {mtimeMs: 0, tracks: [], byId: new Map()};
function loadCatalog() {
  if (!existsSync(catalogPath)) {
    if (!catalogState.missing) console.warn(`No catalog at ${catalogPath} yet. Run: npm run build`);
    catalogState = {mtimeMs: 0, tracks: [], byId: new Map(), shell: null, pool: null, missing: true};
    return catalogState;
  }
  const info = statSync(catalogPath);
  if (catalogState.tracks.length && info.mtimeMs === catalogState.mtimeMs) return catalogState;
  const parsed = JSON.parse(readFileSync(catalogPath, 'utf8'));
  const tracks = Array.isArray(parsed.tracks) ? parsed.tracks : [];
  // Version every track by its stream file so the browser can cache audio forever:
  // a rebuilt file gets a new ?v= and therefore a new URL.
  for (const t of tracks) {
    try {
      const s = statSync(path.join(streamCache, t.id + '.' + (AUDIO_TYPES[t.suffix] ? t.suffix : 'mp3')));
      t.v = shortHash(s.size + ':' + Math.trunc(s.mtimeMs)).slice(0, 8);
    } catch {
      t.v = '0';
    }
  }
  catalogState = {
    mtimeMs: info.mtimeMs,
    tracks,
    byId: new Map(tracks.map(t => [t.id, t])),
    shell: null,
    pool: null
  };
  return catalogState;
}
loadCatalog();

const escapeHtml = value => value.replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[c]);
const withSiteName = (text, escape = escapeHtml) => text.replaceAll('__SITE_NAME__', escape(siteName));

function pickEncoding(req) {
  const ae = String(req.headers['accept-encoding'] || '');
  if (ae.includes('br')) return 'br';
  if (ae.includes('gzip')) return 'gzip';
  return null;
}

function sendCompressed(req, res, status, contentType, bodyBuf, cacheControl = 'no-store', extraHeaders = {}) {
  const buf = Buffer.isBuffer(bodyBuf) ? bodyBuf : Buffer.from(bodyBuf);
  const enc = buf.length >= 512 ? pickEncoding(req) : null;
  let payload = buf;
  const headers = {
    'Content-Type': contentType,
    'Cache-Control': cacheControl,
    ...extraHeaders
  };
  if (enc === 'br') {
    payload = brotliCompressSync(buf, BR_FAST);
    headers['Content-Encoding'] = 'br';
    headers['Vary'] = 'Accept-Encoding';
  } else if (enc === 'gzip') {
    payload = gzipSync(buf);
    headers['Content-Encoding'] = 'gzip';
    headers['Vary'] = 'Accept-Encoding';
  }
  headers['Content-Length'] = payload.length;
  res.writeHead(status, headers);
  res.end(req.method === 'HEAD' ? undefined : payload);
}

function send(req, res, status, value, cacheControl = 'no-store') {
  sendCompressed(req, res, status, 'application/json; charset=utf-8', JSON.stringify(value), cacheControl);
}

const assetTypes = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  png: 'image/png',
  webmanifest: 'application/manifest+json'
};
const routeToFile = {
  '/': 'index.html',
  '/app.js': 'app.js',
  '/style.css': 'style.css',
  '/queue.js': 'queue.js',
  '/sw.js': 'sw.js',
  '/apple-touch-icon.png': 'apple-touch-icon.png',
  '/icon-192.png': 'icon-192.png',
  '/icon-512.png': 'icon-512.png',
  '/manifest.webmanifest': 'manifest.webmanifest',
  '/favicon.ico': 'icon-192.png'
};
const assetCache = new Map();
function addAsset(filename, raw) {
  const ext = filename.split('.').pop();
  const compressible = ['html', 'js', 'css', 'webmanifest'].includes(ext);
  const hash = shortHash(raw);
  assetCache.set(filename, {
    raw,
    text: ext === 'html' ? raw.toString('utf8') : null,
    gzip: compressible ? gzipSync(raw, {level: 9}) : null,
    br: compressible ? brotliCompressSync(raw, BR_MAX) : null,
    etag: '"' + hash + '"',
    hash,
    type: assetTypes[ext] || 'application/octet-stream'
  });
}
const rawAssets = new Map();
for (const filename of new Set(Object.values(routeToFile))) {
  try {
    let raw = readFileSync(path.join(publicDir, filename));
    // The site name from config/player.json appears in the page title, header and installed-app name.
    if (filename === 'index.html') raw = Buffer.from(withSiteName(raw.toString('utf8')));
    if (filename === 'manifest.webmanifest') raw = Buffer.from(withSiteName(raw.toString('utf8'), v => JSON.stringify(v).slice(1, -1)));
    rawAssets.set(filename, raw);
  } catch {
    // Optional asset may not exist yet during partial deploys.
  }
}
const queueHash = rawAssets.has('queue.js') ? shortHash(rawAssets.get('queue.js')) : '0';
if (rawAssets.has('app.js')) {
  // Point app.js at the exact queue.js build so both can be cached as immutable.
  const appText = rawAssets.get('app.js').toString('utf8')
    .replace(/(['"])\.\/queue\.js(?:\?v=[\w-]*)?\1/g, `$1./queue.js?v=${queueHash}$1`);
  rawAssets.set('app.js', Buffer.from(appText));
}
for (const [filename, raw] of rawAssets) addAsset(filename, raw);

// The HTML shell embeds the catalog, so it is rebuilt (and max-compressed) once per catalog version.
function getShell(state) {
  if (state.shell) return state.shell;
  const page = assetCache.get('index.html');
  if (!page) return null;
  const cssHash = assetCache.get('style.css')?.hash;
  const jsHash = assetCache.get('app.js')?.hash;
  let html = page.text;
  if (cssHash) html = html.replace('href="style.css"', `href="style.css?v=${cssHash}"`).replace('/style.css"', `/style.css?v=${cssHash}"`);
  if (jsHash) html = html.replace('src="app.js"', `src="app.js?v=${jsHash}"`).replace('/app.js"', `/app.js?v=${jsHash}"`);
  html = html.replace('</head>', `  <link rel="modulepreload" href="queue.js?v=${queueHash}">\n</head>`);
  const serialized = JSON.stringify({tracks: state.tracks}).replace(/</g, '\\u003c');
  html = html.replace('<!--startup-pool-->', '<script type="application/json" id="startup-pool">' + serialized + '</script>');
  const raw = Buffer.from(html);
  state.shell = {raw, br: brotliCompressSync(raw, BR_MAX), gzip: gzipSync(raw, {level: 9}), etag: '"' + shortHash(raw) + '"', type: page.type};
  return state.shell;
}

function getPoolBody(state) {
  if (state.pool) return state.pool;
  const raw = Buffer.from(JSON.stringify({tracks: state.tracks}));
  state.pool = {raw, br: brotliCompressSync(raw, BR_MAX), gzip: gzipSync(raw, {level: 9}), etag: '"' + shortHash(raw) + '"', type: 'application/json; charset=utf-8'};
  return state.pool;
}

// Serve a precompressed body with ETag revalidation (a repeat visit costs a 304, not a download).
// X-Build repeats the version because Cloudflare may drop ETag from HTML it is allowed to modify;
// no-transform (set by callers) tells it not to modify, which keeps ETag and our compression.
function sendPrebuilt(req, res, body, cacheControl) {
  const headers = {'Content-Type': body.type, 'Cache-Control': cacheControl, 'ETag': body.etag, 'X-Build': body.etag.slice(1, -1), 'Vary': 'Accept-Encoding'};
  if (req.headers['if-none-match'] === body.etag) {
    res.writeHead(304, headers);
    return res.end();
  }
  const enc = pickEncoding(req);
  let payload = body.raw;
  if (enc === 'br' && body.br) {
    payload = body.br;
    headers['Content-Encoding'] = 'br';
  } else if (enc === 'gzip' && body.gzip) {
    payload = body.gzip;
    headers['Content-Encoding'] = 'gzip';
  }
  headers['Content-Length'] = payload.length;
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : payload);
}

// Keep the shell warm so the first visitor after a rebuild does not pay for compression.
function warmCatalog() {
  try {
    const state = loadCatalog();
    getShell(state);
    getPoolBody(state);
  } catch {
    /* Catalog may be mid-rebuild; the next request retries. */
  }
}
warmCatalog();
setInterval(warmCatalog, 15000).unref();

function byteRange(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || start >= size) return null;
  return {start, end};
}

const manifestCache = new Map();
async function getManifest(id) {
  if (manifestCache.has(id)) return manifestCache.get(id);
  const manifest = JSON.parse(await readFile(path.join(streamCache, id + '.json'), 'utf8'));
  if (!AUDIO_TYPES[manifest.kind]) return null;
  if (manifestCache.size >= 1500) manifestCache.delete(manifestCache.keys().next().value);
  manifestCache.set(id, manifest);
  return manifest;
}

async function serveStream(req, res, id, versioned = false) {
  let file, info, mediaType;
  try {
    const manifest = await getManifest(id);
    if (!manifest) return false;
    // Always the original file: there is no lower-quality copy.
    file = path.join(streamCache, id + '.' + manifest.kind);
    info = await stat(file);
    if (!info.isFile() || !info.size) return false;
    mediaType = AUDIO_TYPES[manifest.kind];
  } catch {
    return false;
  }
  const etag = '"' + info.size.toString(16) + '-' + Math.trunc(info.mtimeMs).toString(16) + '"';
  const modified = info.mtime.toUTCString();
  const headers = {
    'Content-Type': mediaType,
    'Accept-Ranges': 'bytes',
    // ?v= changes whenever the file changes, so versioned URLs never go stale.
    'Cache-Control': versioned ? 'private, max-age=31536000, immutable' : 'private, max-age=86400',
    'ETag': etag,
    'Last-Modified': modified
  };
  const rangeHeader = req.headers.range;
  const ifRange = req.headers['if-range'];
  const honorRange = rangeHeader && (!ifRange || ifRange === etag || ifRange === modified);
  if (!honorRange && (req.headers['if-none-match'] === etag || (!req.headers['if-none-match'] && req.headers['if-modified-since'] === modified))) {
    res.writeHead(304, headers);
    res.end();
    return true;
  }
  let range = {start: 0, end: info.size - 1};
  if (honorRange) {
    range = byteRange(rangeHeader, info.size);
    if (!range) {
      res.writeHead(416, {...headers, 'Content-Range': 'bytes */' + info.size});
      res.end();
      return true;
    }
    headers['Content-Range'] = 'bytes ' + range.start + '-' + range.end + '/' + info.size;
  }
  headers['Content-Length'] = range.end - range.start + 1;
  res.writeHead(honorRange ? 206 : 200, headers);
  if (req.method === 'HEAD') res.end();
  else await pipeline(createReadStream(file, range), res);
  return true;
}

const coverCache = new Map();
async function serveCover(req, res, id) {
  const safeName = path.basename(id);
  if (!safeName || safeName !== id) return send(req, res, 404, {error: 'Artwork not found'});
  const now = Date.now();
  const cached = coverCache.get(safeName);
  if (cached && now - cached.at < 600_000) {
    const headers = {'Content-Type': cached.contentType, 'Cache-Control': 'private, max-age=86400', 'ETag': cached.etag};
    if (req.headers['if-none-match'] === cached.etag) {
      res.writeHead(304, headers);
      return res.end();
    }
    headers['Content-Length'] = cached.body.length;
    res.writeHead(200, headers);
    return res.end(req.method === 'HEAD' ? undefined : cached.body);
  }
  let body;
  try {
    body = await readFile(path.join(coverDir, safeName));
  } catch {
    return send(req, res, 404, {error: 'Artwork not found'});
  }
  const ext = safeName.split('.').pop().toLowerCase();
  const contentType = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
  const etag = '"' + createHash('sha256').update(body).digest('hex').slice(0, 16) + '"';
  if (body.length <= 512 * 1024) {
    if (coverCache.size >= 300) coverCache.delete(coverCache.keys().next().value);
    coverCache.set(safeName, {at: now, contentType, etag, body});
  }
  const headers = {'Content-Type': contentType, 'Cache-Control': 'private, max-age=86400', 'ETag': etag};
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    return res.end();
  }
  headers['Content-Length'] = body.length;
  res.writeHead(200, headers);
  return res.end(req.method === 'HEAD' ? undefined : body);
}

// One playlist per artist folder, discovered from the catalog (no artist list to maintain).
function playlistGroups(tracks) {
  const artists = new Map();
  for (const t of tracks) {
    if (!artists.has(t.artistKey)) artists.set(t.artistKey, {id: t.artistKey, name: t.artistName || t.artist, list: []});
    artists.get(t.artistKey).list.push(t);
  }
  return [{id: 'all', name: 'All Music', list: tracks}, ...artists.values()];
}

function getPlaylists(tracks) {
  const groups = playlistGroups(tracks);
  return groups.map(g => ({
    id: g.id,
    name: g.name,
    songCount: g.list.length,
    duration: g.list.reduce((sum, t) => sum + (t.duration || 0), 0),
    coverArt: g.list.find(t => t.coverArt)?.coverArt || ''
  }));
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; script-src 'self'; style-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'"
  );
  try {
    const url = new URL(req.url, 'http://localhost');
    if (!['GET', 'HEAD'].includes(req.method)) return send(req, res, 405, {error: 'Method not allowed'});
    const host = req.headers.host || '';
    const local = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host);
    if (!local && !trustedHosts.has(host)) {
      return send(req, res, 403, {error: 'Open the player through the access gateway.'});
    }

    const state = loadCatalog();
    const {tracks, byId} = state;

    if (url.pathname === '/api/pool') {
      return sendPrebuilt(req, res, getPoolBody(state), 'private, no-cache, no-transform');
    }
    if (url.pathname === '/api/playlists') {
      return send(req, res, 200, {playlists: getPlaylists(tracks)}, 'private, no-store');
    }
    const pl = url.pathname.match(/^\/api\/playlists\/([^/]+)$/);
    if (pl && idPattern.test(pl[1])) {
      const group = playlistGroups(tracks).find(g => g.id === pl[1]);
      if (group) return send(req, res, 200, {id: group.id, name: group.name, tracks: group.list}, 'private, no-store');
      return send(req, res, 404, {error: 'Playlist not found'});
    }

    const media = url.pathname.match(/^\/api\/(stream|cover)\/([^/]+)$/);
    if (media && idPattern.test(media[2])) {
      if (media[1] === 'cover') return await serveCover(req, res, media[2]);
      if (!byId.has(media[2])) return send(req, res, 404, {error: 'Track not found'});
      const ok = await serveStream(req, res, media[2], url.searchParams.has('v'));
      if (!ok) return send(req, res, 502, {error: 'Media is temporarily unavailable.'});
      return;
    }

    if (url.pathname === '/health') return send(req, res, 200, {ok: true, tracks: tracks.length});

    const filename = routeToFile[url.pathname];
    const asset = filename ? assetCache.get(filename) : null;
    if (!asset) return send(req, res, 404, {error: 'Not found'});

    if (url.pathname === '/') {
      // Static per catalog version: precompressed once, revalidated with ETag (304 on repeat visits).
      return sendPrebuilt(req, res, getShell(state), 'private, no-cache, no-transform');
    }

    const cachePolicy = filename === 'sw.js'
      ? 'private, no-cache'
      : filename.endsWith('.png') || filename === 'manifest.webmanifest'
        ? 'private, max-age=604800'
        : url.searchParams.get('v') === asset.hash
          ? 'private, max-age=31536000, immutable'
          : 'private, no-cache';

    if (req.headers['if-none-match'] === asset.etag) {
      res.writeHead(304, {'ETag': asset.etag, 'Cache-Control': cachePolicy});
      return res.end();
    }

    const enc = pickEncoding(req);
    let body = asset.raw;
    const headers = {'Content-Type': asset.type, 'Cache-Control': cachePolicy, 'ETag': asset.etag};
    if (enc === 'br' && asset.br) {
      body = asset.br;
      headers['Content-Encoding'] = 'br';
      headers['Vary'] = 'Accept-Encoding';
    } else if (enc === 'gzip' && asset.gzip) {
      body = asset.gzip;
      headers['Content-Encoding'] = 'gzip';
      headers['Vary'] = 'Accept-Encoding';
    }
    headers['Content-Length'] = body.length;
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch {
    if (!res.headersSent) send(req, res, 502, {error: 'Cannot reach your music library. Please try again.'});
    else res.destroy();
  }
});

const port = Number(process.env.PORT || config.port || 4680);
const listenHost = config.listenHost || '127.0.0.1';
server.listen(port, listenHost, () => {
  const count = loadCatalog().tracks.length;
  console.log(`${siteName}: ${count} songs. Player on http://${listenHost === '127.0.0.1' ? 'localhost' : listenHost}:${port}/`);
});
