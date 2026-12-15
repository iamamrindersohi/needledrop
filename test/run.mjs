// End-to-end test: builds the demo library, starts the player and the access gateway on spare
// ports, checks speed-critical behaviour (caching, compression, seeking), access control, and
// verifies the static GitHub Pages CC0 demo bundle.
// Run with: npm test
import {spawn} from 'node:child_process';
import {createHash, pbkdf2Sync, randomBytes} from 'node:crypto';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {brotliDecompressSync} from 'node:zlib';

const root = path.resolve(import.meta.dirname, '..');
const PLAYER = 4781;
const ACCESS = 4791;
const HOST = 'music.test';
const PASSWORD = 'correct horse battery';
const SHARE = randomBytes(32).toString('base64url');
const children = [];
let failed = 0;
let passed = 0;

function check(name, ok, detail = '') {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}${!ok && detail ? ` (${detail})` : ''}`);
}

// bodyDelay sends the headers first and the body later, like a slow network (used for the rate-limit test).
function request(port, pathname, {method = 'GET', headers = {}, body, bodyDelay = 0} = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({host: '127.0.0.1', port, path: pathname, method, headers}, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks)}));
    });
    req.on('error', reject);
    if (!bodyDelay) return req.end(body);
    req.flushHeaders();
    setTimeout(() => req.end(body), bodyDelay);
  });
}

function start(script, env) {
  const child = spawn(process.execPath, [path.join(root, script)], {env: {...process.env, ...env}, stdio: ['ignore', 'pipe', 'inherit']});
  children.push(child);
  return new Promise((resolve, reject) => {
    child.stdout.once('data', () => resolve(child));
    child.once('exit', code => reject(new Error(`${script} exited early (${code})`)));
  });
}

const run = (script, args, env) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, script), ...args], {env: {...process.env, ...env}, stdio: 'inherit'});
    child.on('exit', code => (code === 0 ? resolve() : reject(new Error(`${script} failed`))));
  });

const tmp = mkdtempSync(path.join(os.tmpdir(), 'needledrop-test-'));
try {
  console.log('Building the demo library...');
  await run('demo.mjs', ['--no-start'], {PORT: String(PLAYER)});
  const playerConfig = path.join(root, 'demo', 'player.json');

  const salt = randomBytes(16).toString('hex');
  const accessConfig = path.join(tmp, 'access.json');
  writeFileSync(accessConfig, JSON.stringify({
    siteName: 'Test',
    passwordSalt: salt,
    passwordHash: pbkdf2Sync(PASSWORD, salt, 600000, 32, 'sha256').toString('hex'),
    sessionKey: randomBytes(32).toString('hex'),
    shareKeyHash: createHash('sha256').update(SHARE).digest('hex'),
    hosts: [HOST],
    playerPort: PLAYER,
    accessPort: ACCESS
  }));

  await start('server.mjs', {NEEDLEDROP_CONFIG: playerConfig, PORT: String(PLAYER)});
  await start('access.mjs', {NEEDLEDROP_ACCESS_CONFIG: accessConfig});

  console.log('\nPlayer');
  const health = JSON.parse((await request(PLAYER, '/health')).body);
  check('health reports 19 demo songs', health.tracks === 19, JSON.stringify(health));

  const page = await request(PLAYER, '/', {headers: {'accept-encoding': 'br'}});
  const html = brotliDecompressSync(page.body).toString();
  check('page is brotli-compressed', page.headers['content-encoding'] === 'br');
  check('page embeds the song list', html.includes('id="startup-pool"'));
  check('site name is filled in', html.includes('<title>NeedleDrop</title>') && !html.includes('__SITE_NAME__'));
  check('page has an ETag', /^"[\w-]+"$/.test(page.headers.etag || ''));
  const again = await request(PLAYER, '/', {headers: {'if-none-match': page.headers.etag}});
  check('repeat visit is a 304', again.status === 304 && again.body.length === 0);

  const appUrl = html.match(/src="(\/?app\.js\?v=[\w-]+)"/)?.[1];
  const app = await request(PLAYER, '/' + String(appUrl || 'app.js').replace(/^\//, ''));
  check('hashed app.js is cached forever', /immutable/.test(app.headers['cache-control'] || ''), app.headers['cache-control']);

  const pool = JSON.parse((await request(PLAYER, '/api/pool')).body);
  const artists = new Set(pool.tracks.map(t => t.artistName));
  check('three artists, one per folder', artists.size === 3, [...artists].join(', '));
  const ep = pool.tracks.filter(t => t.releaseType === 'EP');
  check('"[EP]" folder becomes an EP', ep.length === 3 && ep[0].releaseName === 'Low Tide');
  const singles = pool.tracks.filter(t => t.releaseType === 'Single');
  check('Singles folder gives singles with a year', singles.length === 3 && singles.every(t => t.releaseYear >= 2024));
  const album = pool.tracks.filter(t => t.releaseName === 'Midnight Signals').sort((a, b) => a.trackOrder - b.trackOrder);
  check('album order comes from "01 - " prefixes', album.map(t => t.title).join('|') === 'Neon Harbor|Slow Satellites|Glass Avenue|After the Static|Signal Fade');
  check('every song has a duration and a cover', pool.tracks.every(t => t.duration > 30 && t.coverArt));

  const track = album[0];
  const streamPath = `/api/stream/${track.id}?v=${track.v}`;
  const full = await request(PLAYER, streamPath);
  check('stream is the original file', full.status === 200 && full.headers['content-type'] === 'audio/wav');
  check('versioned stream is cached forever', /private, max-age=31536000, immutable/.test(full.headers['cache-control'] || ''));
  const range = await request(PLAYER, streamPath, {headers: {range: 'bytes=1000-1099'}});
  check('seeking (range request) works', range.status === 206 && range.body.length === 100 && range.headers['content-range'] === `bytes 1000-1099/${full.body.length}`);
  const cover = await request(PLAYER, `/api/cover/${track.coverArt}`);
  check('cover art is served', cover.status === 200 && cover.headers['content-type'] === 'image/png');
  const foreign = await request(PLAYER, '/', {headers: {host: 'evil.example'}});
  check('player refuses unknown hosts', foreign.status === 403);

  console.log('\nAccess gateway');
  const gate = (p, opts = {}) => request(ACCESS, p, {...opts, headers: {host: HOST, ...opts.headers}});
  const anon = await gate('/');
  check('visitors are sent to sign in', anon.status === 303 && anon.headers.location === '/__login');
  check('host:443 is treated as the same site', (await gate('/', {headers: {host: HOST + ':443'}})).status === 303);
  check('unknown hosts are refused', (await request(ACCESS, '/', {headers: {host: 'other.example'}})).status === 403);
  check('songs need a session', (await gate(streamPath)).status === 303);
  const form = {method: 'POST', headers: {origin: 'https://' + HOST, 'content-type': 'application/x-www-form-urlencoded'}};
  check('wrong password is rejected', (await gate('/__login', {...form, body: 'password=nope'})).status === 401);
  check('cross-site login is blocked', (await gate('/__login', {...form, headers: {...form.headers, origin: 'https://evil.example'}, body: 'password=x'})).status === 403);
  const login = await gate('/__login', {...form, body: 'password=' + encodeURIComponent(PASSWORD)});
  const setCookie = String(login.headers['set-cookie'] || '');
  const cookie = setCookie.split(';')[0];
  check('right password signs in with 1-year session', login.status === 303 && cookie.startsWith('__Host-needledrop_session=') && setCookie.includes('Max-Age=31536000'));
  const signedIn = await gate('/', {headers: {cookie}});
  check('signed-in visitor gets the player', signedIn.status === 200 && String(signedIn.headers['content-type']).includes('text/html'));
  const viaGate = await gate(streamPath, {headers: {cookie, range: 'bytes=0-9'}});
  check('songs stay private but browser-cacheable', viaGate.status === 206 && /^private, max-age=31536000, immutable/.test(viaGate.headers['cache-control'] || ''), viaGate.headers['cache-control']);
  const share = await gate('/listen/' + SHARE);
  const shareCookie = String(share.headers['set-cookie'] || '').split(';')[0];
  check('share link signs in without a password', share.status === 303 && shareCookie.startsWith('__Host-needledrop_share='));
  check('share session can listen', (await gate('/', {headers: {cookie: shareCookie}})).status === 200);
  check('wrong share link is refused', (await gate('/listen/' + 'x'.repeat(43))).status === 404);
  check('search engines are told to stay out', String(anon.headers['x-robots-tag']).includes('noindex'));
  // Last in this section: it locks sign-in for a minute.
  const burst = await Promise.all(Array.from({length: 12}, () => gate('/__login', {...form, headers: {...form.headers, 'content-length': '14'}, body: 'password=wrong', bodyDelay: 150})));
  const codes = burst.map(r => r.status);
  check('parallel guesses are rate limited too', codes.filter(c => c === 401).length <= 8 && codes.includes(429), codes.join(','));

  console.log('\nStatic Pages live demo (CC0)');
  await run('build-pages.mjs', [], {});
  const siteDir = path.join(root, 'site');
  const siteHtml = readFileSync(path.join(siteDir, 'index.html'), 'utf8');
  const poolMatch = siteHtml.match(/<script type="application\/json" id="startup-pool">([\s\S]*?)<\/script>/);
  const siteTracks = poolMatch ? JSON.parse(poolMatch[1]).tracks : [];
  check('static site has 12 CC0 tracks across 3 artists', siteTracks.length === 12 && new Set(siteTracks.map(t => t.artistName)).size === 3);
  check('static site sets data-demo="1" and .nojekyll', siteHtml.includes('data-demo="1"') && existsSync(path.join(siteDir, '.nojekyll')));
  check('static audio and cover files exist for every track', siteTracks.every(t =>
    existsSync(path.join(siteDir, t.url.split('?')[0])) && existsSync(path.join(siteDir, t.coverArt))
  ));
} catch (error) {
  failed++;
  console.error(error);
} finally {
  for (const child of children) child.kill();
  rmSync(tmp, {recursive: true, force: true});
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
