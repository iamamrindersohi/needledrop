// NeedleDrop access gateway: the only part that faces the internet (through Caddy, Cloudflare Tunnel,
// or Tailscale). Visitors need the password or a share link; everything else is proxied to server.mjs.
// Create its config with: npm run setup
import http from 'node:http';
import path from 'node:path';
import {readFile} from 'node:fs/promises';
import {createHash, createHmac, timingSafeEqual, randomBytes, pbkdf2} from 'node:crypto';
import {promisify} from 'node:util';

const configPath = process.env.NEEDLEDROP_ACCESS_CONFIG || process.env.TURNTABLE_ACCESS_CONFIG || path.join(import.meta.dirname, 'config', 'access.json');
const config = JSON.parse(await readFile(configPath, 'utf8'));
for (const key of ['passwordHash', 'passwordSalt', 'sessionKey']) {
  if (!config[key]) throw new Error(`${configPath} is missing "${key}". Run: npm run setup`);
}
const cookieName = '__Host-needledrop_session';
const shareCookieName = '__Host-needledrop_share';
const loginPath = '/__login';
const sharePath = '/listen/';
const siteName = String(config.siteName || 'NeedleDrop');
const tagline = String(config.tagline || 'Your private music library.');
const playerPort = config.playerPort || 4680;
const accessPort = config.accessPort || 4690;
const htmlEscape = value => String(value).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[c]);

const digest = value => createHash('sha256').update(value).digest('hex');
const derive = promisify(pbkdf2);

// PBKDF2-SHA256, 600k iterations (OWASP 2023 guidance); the plain password is never stored.
async function passwordDigest(password) {
  return (await derive(password, config.passwordSalt, 600000, 32, 'sha256')).toString('hex');
}

const equal = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const sign = value => createHmac('sha256', config.sessionKey).update(value).digest('hex');
let failures = [];

// Signed-in devices stay signed in for a year, renewed at most once a week while active.
const SESSION_MS = 365 * 86400000;
const RENEW_WHEN_LEFT_MS = 358 * 86400000;

function sessionCookie(name) {
  const payload = (Date.now() + SESSION_MS) + '.' + randomBytes(16).toString('hex');
  const signed = name === shareCookieName ? 'share:' + payload : payload;
  return `${name}=${payload}.${sign(signed)}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MS / 1000}`;
}

// Returns the session's expiry time (ms) when genuine and unexpired, otherwise 0.
function validSession(req, name = cookieName) {
  const cookie = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith(name + '='));
  if (!cookie) return 0;
  const [expiry, nonce, signature] = cookie.slice(name.length + 1).split('.');
  const payload = expiry + '.' + nonce;
  const signed = name === shareCookieName ? 'share:' + payload : payload;
  const ok = signature && /^[a-f0-9]{64}$/.test(signature) && Number(expiry) > Date.now() && equal(signature, sign(signed));
  return ok ? Number(expiry) : 0;
}

function page(res, code, message = '') {
  const safeMsg = String(message).replace(/[<>&"]/g, '');
  res.writeHead(code, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer'
  });
  res.end(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${htmlEscape(siteName)} · Sign in</title>
<meta name="theme-color" content="#0b0b0e">
<style>
  *,*::before,*::after{box-sizing:border-box}
  :root{color-scheme:dark;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;-webkit-tap-highlight-color:transparent;
    --ease:cubic-bezier(.16,1,.3,1);--spring:cubic-bezier(.34,1.36,.64,1)}
  body{
    position:relative;isolation:isolate;overflow:hidden;
    margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;
    padding:max(24px,env(safe-area-inset-top)) max(24px,env(safe-area-inset-right)) max(24px,env(safe-area-inset-bottom)) max(24px,env(safe-area-inset-left));
    background:radial-gradient(130% 85% at 50% -12%,#443654 0%,#111216 64%,#0b0b0e 100%);
    color:rgba(255,255,255,.96);
    font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Helvetica Neue","Segoe UI Variable Text","Segoe UI",Inter,system-ui,sans-serif;
  }
  body::before,body::after{content:"";position:fixed;z-index:-1;width:82vmax;height:82vmax;border-radius:50%;pointer-events:none}
  body::before{left:-30vmax;top:-36vmax;background:radial-gradient(closest-side,rgba(115,86,139,.6),transparent);animation:driftA 26s cubic-bezier(.65,0,.35,1) infinite alternate}
  body::after{right:-36vmax;bottom:-44vmax;background:radial-gradient(closest-side,rgba(33,29,70,.9),transparent);animation:driftB 32s cubic-bezier(.65,0,.35,1) infinite alternate}
  @keyframes driftA{to{transform:translate3d(12vmax,9vmax,0) scale(1.14)}}
  @keyframes driftB{to{transform:translate3d(-10vmax,-7vmax,0) scale(.9)}}
  main{width:min(360px,100%);text-align:center}
  .badge{
    width:80px;height:80px;margin:0 auto 22px;border-radius:18px;overflow:hidden;
    box-shadow:0 20px 44px -14px rgba(0,0,0,.75),0 0 0 .5px rgba(255,255,255,.16);
    animation:pop 1s var(--spring) both;
  }
  .badge img{width:100%;height:100%;display:block}
  h1{margin:0;font-size:30px;font-weight:700;letter-spacing:-.026em;animation:rise .9s var(--ease) .08s both}
  .sub{margin:8px 0 30px;font-size:15px;line-height:1.4;letter-spacing:-.01em;color:rgba(235,235,245,.62);animation:rise .9s var(--ease) .14s both}
  form{text-align:left;animation:rise .9s var(--ease) .2s both}
  label{display:block;margin:0 0 8px 4px;font-size:13px;font-weight:500;color:rgba(235,235,245,.62)}
  input{
    display:block;width:100%;height:52px;padding:0 16px;border:0;border-radius:13px;outline:none;
    background:rgba(118,118,128,.22);box-shadow:inset 0 0 0 .5px rgba(255,255,255,.1);
    color:#fff;font:inherit;font-size:17px;letter-spacing:-.01em;
    transition:background .3s var(--ease),box-shadow .3s var(--ease);
  }
  input:focus{background:rgba(118,118,128,.3);box-shadow:inset 0 0 0 1px rgba(255,255,255,.28),0 0 0 4px rgba(228,182,228,.2)}
  button{
    display:block;width:100%;height:52px;margin-top:12px;border:0;border-radius:13px;cursor:pointer;
    background:#f5f5f7;color:#0b0b0e;font:inherit;font-size:17px;font-weight:600;letter-spacing:-.012em;
    touch-action:manipulation;transition:transform .45s var(--spring),background .2s;
  }
  button:hover{background:#fff}
  button:active{transform:scale(.97);transition-duration:.12s,.2s}
  button:focus-visible{outline:2px solid rgba(255,255,255,.85);outline-offset:3px}
  .msg{margin:16px 0 0;min-height:20px;font-size:14px;color:#ff6961;text-align:center}
  .msg:not(:empty){animation:rise .5s var(--ease) both}
  main:has(.msg:not(:empty)) form{animation:shake .5s cubic-bezier(.36,.07,.19,.97) both}
  @keyframes rise{from{opacity:0;transform:translate3d(0,12px,0)}}
  @keyframes pop{from{opacity:0;transform:scale(.82)}}
  @keyframes shake{10%,90%{transform:translateX(-1px)}20%,80%{transform:translateX(3px)}30%,50%,70%{transform:translateX(-7px)}40%,60%{transform:translateX(7px)}}
  @media (pointer:coarse),(max-width:1024px){body::before,body::after{animation:none}}
  @media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}}
</style>
</head>
<body>
  <main>
    <div class="badge"><img src="/apple-touch-icon.png" alt=""></div>
    <h1>${htmlEscape(siteName)}</h1>
    <p class="sub">${htmlEscape(tagline)}</p>
    <form method="post" action="${loginPath}">
      <label for="pw">Access password</label>
      <input id="pw" type="password" name="password" autocomplete="current-password" required autofocus>
      <button type="submit">Sign in</button>
    </form>
    <p class="msg" role="status">${safeMsg}</p>
  </main>
</body>
</html>`);
}

function redirect(res, path, headers = {}) {
  res.writeHead(303, {Location: path, 'Cache-Control': 'no-store', ...headers});
  res.end();
}

function share(req, res) {
  if (req.method !== 'GET' || !config.shareKeyHash) return false;
  const reqPath = req.url.split('?')[0];
  const token = reqPath.slice(sharePath.length);
  if (!/^[A-Za-z0-9_-]{32,100}$/.test(token) || !equal(digest(token), config.shareKeyHash)) return false;
  redirect(res, '/', {'Set-Cookie': sessionCookie(shareCookieName), 'Referrer-Policy': 'no-referrer'});
  return true;
}

const isLocalHost = host => /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);

async function login(req, res, publicHost) {
  if (req.method === 'GET') return page(res, 200);
  // Same-origin form posts only (CSRF guard). Plain http is accepted for localhost testing.
  const origins = ['https://' + publicHost, ...(isLocalHost(publicHost) ? ['http://' + publicHost] : [])];
  if (req.method !== 'POST' || !origins.includes(req.headers.origin)) {
    res.writeHead(403);
    return res.end();
  }
  failures = failures.filter(t => Date.now() - t < 60000);
  if (failures.length >= 8) return page(res, 429, 'Too many attempts. Try again in a minute.');
  // Count the attempt before anything is awaited: otherwise many parallel requests all pass the check
  // above at once (no limit at all, and each one costs a PBKDF2 run on the server's CPU).
  failures.push(Date.now());
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 4096) {
      res.writeHead(413);
      return res.end();
    }
  }
  const password = new URLSearchParams(body).get('password') || '';
  if (!equal(await passwordDigest(password), config.passwordHash)) return page(res, 401, 'Incorrect password.');
  failures = [];
  return redirect(res, '/', {'Set-Cookie': sessionCookie(cookieName)});
}

// Reuse loopback connections to the player instead of opening one per request.
const upstreamAgent = new http.Agent({keepAlive: true, keepAliveMsecs: 15000, maxSockets: 256});

// Browsers may cache what the player allows (versioned audio, hashed JS/CSS), but every
// response stays `private` so Cloudflare or any shared proxy never stores it.
function privateCacheControl(value) {
  const cc = String(value || '').trim();
  if (!cc) return 'private, no-cache';
  if (/\b(private|no-store)\b/i.test(cc)) return cc;
  return 'private, ' + cc.replace(/\bpublic\b,?\s*/i, '');
}

// Only answer for the hostnames you configured (your domain, your Tailscale name) and localhost.
const allowedHosts = new Set([...(config.hosts || []), 'localhost:' + accessPort, '127.0.0.1:' + accessPort]);
const quickTunnelPattern = /^[a-z0-9-]+\.trycloudflare\.com$/;
function resolvePublicHost(rawHost) {
  // HTTP/2 reverse proxies (such as Caddy) may spell out :443 on the Host header.
  const host = String(rawHost || '').replace(/:443$/, '');
  if (allowedHosts.has(host)) return host;
  if (config.allowQuickTunnel && quickTunnelPattern.test(host)) return host;
  return null;
}

http.createServer(async (req, res) => {
  try {
    const publicHost = resolvePublicHost(req.headers.host);
    if (!publicHost) {
      res.writeHead(403);
      return res.end();
    }
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const reqPath = req.url.split('?')[0];
    if (reqPath === '/robots.txt') {
      res.writeHead(200, {'Content-Type': 'text/plain; charset=utf-8'});
      return res.end('User-agent: *\nDisallow: /\n');
    }
    if (reqPath.startsWith(sharePath)) {
      if (share(req, res)) return;
      res.writeHead(404, {'Cache-Control': 'no-store'});
      return res.end('Link unavailable');
    }
    if (reqPath === loginPath) return await login(req, res, publicHost);
    const publicBrandAsset = ['GET', 'HEAD'].includes(req.method) && ['/apple-touch-icon.png', '/icon-192.png', '/icon-512.png', '/manifest.webmanifest', '/favicon.ico'].includes(reqPath);
    const loginExpiry = validSession(req);
    const shareExpiry = !loginExpiry && config.shareKeyHash ? validSession(req, shareCookieName) : 0;
    if (!publicBrandAsset && !loginExpiry && !shareExpiry) {
      return redirect(res, loginPath);
    }
    // Restart the year on page loads (not on every song request), at most once a week.
    let renewCookie = null;
    if (reqPath === '/' && req.method === 'GET') {
      if (loginExpiry && loginExpiry - Date.now() < RENEW_WHEN_LEFT_MS) renewCookie = sessionCookie(cookieName);
      else if (shareExpiry && shareExpiry - Date.now() < RENEW_WHEN_LEFT_MS) renewCookie = sessionCookie(shareCookieName);
    }

    const headers = {
      ...req.headers,
      host: '127.0.0.1:' + playerPort,
      'x-forwarded-proto': 'https',
      'x-forwarded-host': publicHost
    };
    delete headers['tailscale-user-login'];
    delete headers['tailscale-user-name'];
    delete headers['tailscale-user-profile-pic'];
    delete headers['x-forwarded-for'];
    delete headers['x-real-ip'];
    headers.cookie = (headers.cookie || '').split(';').filter(s => ![cookieName, shareCookieName].some(name => s.trim().startsWith(name + '='))).join(';');

    delete headers.connection;
    const upstream = http.request({hostname: '127.0.0.1', port: playerPort, path: req.url, method: req.method, headers, agent: upstreamAgent}, reply => {
      const responseHeaders = {...reply.headers};
      delete responseHeaders.connection;
      delete responseHeaders['keep-alive'];
      responseHeaders['cache-control'] = privateCacheControl(reply.headers['cache-control']);
      if (renewCookie) responseHeaders['set-cookie'] = [...(reply.headers['set-cookie'] || []), renewCookie];
      res.writeHead(reply.statusCode, responseHeaders);
      reply.pipe(res);
    });
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    // Only abort the upstream request if the visitor left early (keeps pooled sockets alive otherwise).
    res.on('close', () => {
      if (!res.writableFinished) upstream.destroy();
    });
    req.pipe(upstream);
  } catch {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
}).listen(accessPort, '127.0.0.1', () => {
  console.log(`${siteName} access gateway on http://localhost:${accessPort}/ -> player on port ${playerPort}`);
  console.log(`Allowed hosts: ${[...allowedHosts].join(', ')}${config.allowQuickTunnel ? ', *.trycloudflare.com' : ''}`);
});
