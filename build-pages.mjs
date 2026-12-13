#!/usr/bin/env node
// Build a self-contained static website in site/ for GitHub Pages (zero backend required),
// bundling the real NeedleDrop player and the 12 verified CC0 public-domain tracks from demo-cc0/.
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = import.meta.dirname;
const musicDir = path.join(root, 'demo-cc0', 'music');
const publicDir = path.join(root, 'public');
const siteDir = path.join(root, 'site');

if (!existsSync(musicDir)) {
  console.error('Missing demo-cc0/music folder.');
  process.exit(1);
}

const shortHash = buf => createHash('sha256').update(buf).digest('base64url').slice(0, 12);
const tmpData = mkdtempSync(path.join(os.tmpdir(), 'needledrop-pages-'));

try {
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, 'build.mjs'), '--music', musicDir, '--data', tmpData], {stdio: 'inherit'});
    child.on('exit', code => (code === 0 ? resolve() : reject(new Error(`build.mjs exited with ${code}`))));
  });

  const catalog = JSON.parse(readFileSync(path.join(tmpData, 'catalog.json'), 'utf8'));
  const tracks = catalog.tracks || [];

  rmSync(siteDir, {recursive: true, force: true});
  mkdirSync(path.join(siteDir, 'media'), {recursive: true});
  mkdirSync(path.join(siteDir, 'covers'), {recursive: true});
  cpSync(publicDir, siteDir, {recursive: true});

  const copiedCovers = new Set();
  const staticTracks = tracks.map(t => {
    const mediaName = `${t.id}.${t.suffix}`;
    const srcMedia = path.join(tmpData, 'stream-cache', mediaName);
    const stat = statSync(srcMedia);
    const v = shortHash(`${stat.size}:${Math.trunc(stat.mtimeMs)}`).slice(0, 8);
    cpSync(srcMedia, path.join(siteDir, 'media', mediaName));

    let coverArt = '';
    if (t.coverArt) {
      if (!copiedCovers.has(t.coverArt)) {
        cpSync(path.join(tmpData, 'covers', t.coverArt), path.join(siteDir, 'covers', t.coverArt));
        copiedCovers.add(t.coverArt);
      }
      coverArt = `covers/${t.coverArt}`;
    }

    return {
      ...t,
      v,
      url: `media/${mediaName}?v=${v}`,
      coverArt
    };
  });

  const queueHash = shortHash(readFileSync(path.join(siteDir, 'queue.js')));
  const appPath = path.join(siteDir, 'app.js');
  const appText = readFileSync(appPath, 'utf8')
    .replace(/(['"])\.\/queue\.js(?:\?v=[\w-]*)?\1/g, `$1./queue.js?v=${queueHash}$1`);
  writeFileSync(appPath, appText);

  const cssHash = shortHash(readFileSync(path.join(siteDir, 'style.css')));
  const jsHash = shortHash(readFileSync(appPath));

  const manifestPath = path.join(siteDir, 'manifest.webmanifest');
  writeFileSync(manifestPath, readFileSync(manifestPath, 'utf8').replaceAll('__SITE_NAME__', 'NeedleDrop'));

  const indexPath = path.join(siteDir, 'index.html');
  let html = readFileSync(indexPath, 'utf8')
    .replaceAll('__SITE_NAME__', 'NeedleDrop')
    .replace('<title>NeedleDrop</title>', '<title>NeedleDrop · Live Zero-Buffer Vinyl Player</title>')
    .replace('<body ', '<body data-demo="1" ')
    .replace('href="style.css"', `href="style.css?v=${cssHash}"`)
    .replace('src="app.js"', `src="app.js?v=${jsHash}"`)
    .replace('</head>', `  <link rel="modulepreload" href="queue.js?v=${queueHash}">\n</head>`);
  const serialized = JSON.stringify({tracks: staticTracks}).replace(/</g, '\\u003c');
  html = html.replace('<!--startup-pool-->', `<script type="application/json" id="startup-pool">${serialized}</script>`);
  writeFileSync(indexPath, html);
  writeFileSync(path.join(siteDir, '.nojekyll'), '');

  console.log(`Built static live demo in site/ (${staticTracks.length} CC0 tracks, ${copiedCovers.size} covers).`);
} finally {
  rmSync(tmpData, {recursive: true, force: true});
}
