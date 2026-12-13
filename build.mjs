#!/usr/bin/env node
// Build the library: scan your music folder, read tags and covers, write data/catalog.json, and put
// every song into data/stream-cache (a hard link, so no extra disk space; a copy when linking is not possible).
//
//   music/
//   ├── Artist Name/                      one folder per artist (= one switch in the top bar)
//   │   ├── 2024 - Album Name/            release folder: "YEAR - Name"; add [EP] or [Single] to set the type
//   │   │   ├── 01 - First Song.mp3       leading numbers set the order (tags win when present)
//   │   │   └── cover.jpg                 optional; otherwise artwork embedded in the files is used
//   │   └── Singles/                      singles: this folder, or loose files in the artist folder
//   │       └── Some Single.m4a
//
// Usage: npm run build            (uses config/player.json: musicDir, dataDir)
//        node build.mjs --music <dir> --data <dir>
// Safe to re-run any time: unchanged songs are skipped, removed songs are cleaned out of data/.
import {parseFile} from 'music-metadata';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {copyFile, link, mkdir, readdir, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';

const root = import.meta.dirname;
const args = process.argv.slice(2);
const flag = name => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const configPath = process.env.NEEDLEDROP_CONFIG || process.env.TURNTABLE_CONFIG || path.join(root, 'config', 'player.json');
const config = existsSync(configPath) ? JSON.parse(await readFile(configPath, 'utf8')) : {};
const musicDir = path.resolve(root, flag('--music') || config.musicDir || 'music');
const dataDir = path.resolve(root, flag('--data') || config.dataDir || 'data');
const streamCache = path.join(dataDir, 'stream-cache');
const coverDir = path.join(dataDir, 'covers');

const AUDIO = {mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', wav: 'audio/wav', ogg: 'audio/ogg', opus: 'audio/ogg'};
const IMAGE = /\.(jpe?g|png|webp)$/i;
const PREFERRED_COVER = /^(cover|folder|front|album|artwork)\.(jpe?g|png|webp)$/i;
const MANIFEST_VERSION = 2;

const hash = (value, length = 16) => createHash('sha256').update(value).digest('base64url').slice(0, length);
const isHidden = name => name.startsWith('.') || name.startsWith('_');
const collator = new Intl.Collator(undefined, {numeric: true, sensitivity: 'base'});
const warnings = [];

function slugify(name) {
  return name.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

// "2024 - Name", "[2024] Name", "Name (2024)", plus an optional [EP] / (Single) / [Album] marker.
function parseReleaseFolder(folderName) {
  let name = folderName.trim();
  let type = null;
  let year = null;
  const typeMatch = name.match(/\s*[[(](ep|single|album)[\])]\s*$/i) || name.match(/\s+-\s+(ep|single)\s*$/i);
  if (typeMatch) {
    type = {ep: 'EP', single: 'Single', album: 'Album'}[typeMatch[1].toLowerCase()];
    name = name.slice(0, typeMatch.index).trim();
  }
  let m = name.match(/^(\d{4})\s*[-–—.]\s*(.+)$/) || name.match(/^\[(\d{4})\]\s*(.+)$/);
  if (m) {
    year = Number(m[1]);
    name = m[2].trim();
  } else if ((m = name.match(/^(.+?)\s*[[(](\d{4})[\])]$/))) {
    year = Number(m[2]);
    name = m[1].trim();
  }
  return {name, type, year};
}

// "01 - Title", "01. Title", "01 Title", "1-03 Title" (disc-track), "2023 - Title" (a single's year), "Title".
// A lone digit before a space is part of the title ("7 Rings"), not a track number.
function parseFileName(fileName) {
  const base = fileName.replace(/\.[^.]+$/, '').trim();
  let m = base.match(/^((?:19|20)\d{2})\s*[-–—]\s*(.+)$/);
  if (m) return {year: Number(m[1]), disc: null, order: null, title: m[2].trim()};
  m = base.match(/^(\d{1,2})-(\d{1,3})(?:\s*[-–—.)_]\s*|\s+)(.+)$/) || // disc-track
    base.match(/^()(\d{1,3})\s*[-–—.)_]\s*(.+)$/) ||
    base.match(/^()(\d{2,3})\s+(.+)$/);
  if (m) return {year: null, disc: m[1] ? Number(m[1]) : null, order: Number(m[2]), title: m[3].trim()};
  return {year: null, disc: null, order: null, title: base};
}

async function listDir(dir) {
  try {
    return (await readdir(dir, {withFileTypes: true})).filter(e => !isHidden(e.name)).sort((a, b) => collator.compare(a.name, b.name));
  } catch {
    return [];
  }
}

// Audio files in a release folder, including one level of "CD 1" / "Disc 2" sub-folders.
async function collectAudio(dir, discHint = null) {
  const files = [];
  for (const entry of await listDir(dir)) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory() && discHint === null) {
      const disc = Number((entry.name.match(/(?:cd|disc|disk)\s*(\d+)/i) || [])[1]) || null;
      files.push(...await collectAudio(full, disc ?? 0));
    } else if (entry.isFile() && AUDIO[path.extname(entry.name).slice(1).toLowerCase()]) {
      files.push({file: full, disc: discHint || null});
    }
  }
  return files;
}

async function findFolderCover(dir) {
  const images = (await listDir(dir)).filter(e => e.isFile() && IMAGE.test(e.name));
  const pick = images.find(e => PREFERRED_COVER.test(e.name)) || (images.length === 1 ? images[0] : null);
  return pick ? path.join(dir, pick.name) : null;
}

// Covers are stored once by content hash, so a whole album shares one file.
const bigCovers = new Set();
const coversInUse = new Set(); // every cover a song can fall back to, even if an album cover wins today
const coverWrites = new Map();
async function storeCover(bytes, ext, source) {
  const id = hash(bytes) + '.' + ext;
  coversInUse.add(id);
  if (bytes.length > 1024 * 1024 && !bigCovers.has(id)) {
    bigCovers.add(id);
    warnings.push(`Large cover (${(bytes.length / 1048576).toFixed(1)} MB) in ${source}: a 600-1000 px cover.jpg loads faster on phones.`);
  }
  const target = path.join(coverDir, id);
  if (!existsSync(target)) {
    let writing = coverWrites.get(id);
    if (!writing) {
      const tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
      writing = (async () => {
        await writeFile(tmp, bytes);
        await rename(tmp, target);
      })();
      coverWrites.set(id, writing);
    }
    await writing;
  }
  return id;
}
const coverExt = format => (/png/i.test(format) ? 'png' : /webp/i.test(format) ? 'webp' : 'jpg');

async function readManifest(id) {
  try {
    return JSON.parse(await readFile(path.join(streamCache, id + '.json'), 'utf8'));
  } catch {
    return null;
  }
}

// Read tags once per changed file; unchanged files reuse what the previous build stored.
async function probe(file, id, kind) {
  const info = await stat(file);
  const signature = [info.size, Math.trunc(info.mtimeMs)];
  const prev = await readManifest(id);
  const target = path.join(streamCache, id + '.' + kind);
  const coverOk = !prev?.meta?.embeddedCover || existsSync(path.join(coverDir, prev.meta.embeddedCover));
  if (prev?.v === MANIFEST_VERSION && prev.kind === kind && prev.signature?.join() === signature.join() && existsSync(target) && coverOk) {
    if (prev.meta.embeddedCover) coversInUse.add(prev.meta.embeddedCover);
    return {meta: prev.meta, changed: false};
  }
  let meta = {};
  let picture = null;
  try {
    const parsed = await parseFile(file, {duration: true, skipCovers: false});
    const c = parsed.common;
    meta = {
      title: c.title || null,
      artist: c.artist || null,
      year: c.year || null,
      track: c.track?.no || null,
      disc: c.disk?.no || null,
      duration: Math.round(parsed.format.duration || 0)
    };
    picture = c.picture?.[0] || null;
  } catch (error) {
    warnings.push(`Could not read tags of ${path.relative(musicDir, file)} (${error.message}); using its file name.`);
  }
  if (!meta.duration) warnings.push(`No duration found for ${path.relative(musicDir, file)}; the player reads it when the song loads.`);
  if (picture?.data?.length) meta.embeddedCover = await storeCover(Buffer.from(picture.data), coverExt(picture.format), path.relative(musicDir, file));

  // Hard link the original file (no extra disk space). Copy when linking is not possible (another drive).
  const tmp = target + '.tmp';
  await rm(tmp, {force: true});
  try {
    await link(file, tmp);
  } catch {
    await copyFile(file, tmp);
  }
  await rename(tmp, target);
  const manifest = {v: MANIFEST_VERSION, kind, signature, source: path.relative(musicDir, file).split(path.sep).join('/'), meta};
  await writeFile(path.join(streamCache, id + '.json'), JSON.stringify(manifest));
  return {meta, changed: true};
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({length: Math.min(limit, items.length)}, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }));
  return results;
}

async function buildRelease({artistName, artistKey, files, release, folderCover, trackOverrides = {}}) {
  const folderCoverId = folderCover ? await storeCover(await readFile(folderCover), coverExt(path.extname(folderCover)), path.relative(musicDir, folderCover)) : null;
  const probed = await mapLimit(files, 4, async ({file, disc}) => {
    const kind = path.extname(file).slice(1).toLowerCase();
    const rel = path.relative(musicDir, file).split(path.sep).join('/');
    const id = hash('track:' + rel);
    const {meta, changed} = await probe(file, id, kind);
    const fromName = parseFileName(path.basename(file));
    const ov = trackOverrides[path.basename(file)] || {};
    return {
      id, kind, rel, meta, changed,
      disc: meta.disc || disc || fromName.disc || 1,
      order: ov.order ?? meta.track ?? fromName.order,
      title: ov.title || meta.title || fromName.title,
      artist: ov.artist || meta.artist || artistName,
      year: ov.year || meta.year || fromName.year
    };
  });
  probed.sort((a, b) => a.disc - b.disc || (a.order ?? 1e6) - (b.order ?? 1e6) || collator.compare(a.title, b.title));

  const isSingles = release === null;
  const type = isSingles ? 'Single' : release.type || (probed.length === 1 ? 'Single' : 'Album');
  const albumCover = folderCoverId || probed.find(p => p.meta.embeddedCover)?.meta.embeddedCover || '';
  return probed.map((p, i) => {
    const releaseName = type === 'Single' ? 'Single' : release.name;
    return {
      id: p.id,
      title: p.title,
      artist: p.artist || artistName,
      artistKey,
      artistName,
      album: type === 'Single' ? p.title : release.name,
      releaseName,
      releaseType: type,
      releaseYear: release?.year || p.year || null,
      trackOrder: type === 'Single' ? null : i + 1,
      duration: p.meta.duration || 0,
      // Singles keep their own artwork; album tracks share the album cover.
      coverArt: (type === 'Single' ? p.meta.embeddedCover || albumCover : albumCover) || '',
      contentType: AUDIO[p.kind],
      suffix: p.kind,
      changed: p.changed
    };
  });
}

async function main() {
  if (!existsSync(musicDir)) {
    console.error(`Music folder not found: ${musicDir}\nCreate it (one sub-folder per artist) or set "musicDir" in config/player.json.`);
    process.exit(1);
  }
  await mkdir(streamCache, {recursive: true});
  await mkdir(coverDir, {recursive: true});
  const started = Date.now();
  const tracks = [];
  const usedKeys = new Set();

  for (const artistEntry of await listDir(musicDir)) {
    if (!artistEntry.isDirectory()) {
      if (AUDIO[path.extname(artistEntry.name).slice(1).toLowerCase()]) {
        warnings.push(`Skipped ${artistEntry.name}: songs go inside an artist folder (music/<Artist>/...).`);
      }
      continue;
    }
    const artistDir = path.join(musicDir, artistEntry.name);
    const artistName = artistEntry.name.trim();
    let artistKey = slugify(artistName) || 'artist-' + hash(artistName, 6).toLowerCase();
    while (usedKeys.has(artistKey)) artistKey += '-2';
    usedKeys.add(artistKey);

    const entries = await listDir(artistDir);
    const looseSingles = [];
    for (const entry of entries) {
      const full = path.join(artistDir, entry.name);
      if (entry.isFile() && AUDIO[path.extname(entry.name).slice(1).toLowerCase()]) {
        looseSingles.push({file: full, disc: null});
      } else if (entry.isDirectory()) {
        const files = await collectAudio(full);
        if (!files.length) continue;
        const folderCover = await findFolderCover(full);
        if (/^singles?$/i.test(entry.name.trim())) {
          let singlesTracks = {};
          try {
            singlesTracks = JSON.parse(await readFile(path.join(full, 'release.json'), 'utf8')).tracks || {};
          } catch {
            /* no override */
          }
          // Each single may have its own cover file named like the song ("Song.jpg").
          for (const single of files) {
            const own = path.join(path.dirname(single.file), path.basename(single.file).replace(/\.[^.]+$/, ''));
            const cover = ['.jpg', '.jpeg', '.png', '.webp'].map(ext => own + ext).find(existsSync) || folderCover;
            tracks.push(...await buildRelease({artistName, artistKey, files: [single], release: null, folderCover: cover, trackOverrides: singlesTracks}));
          }
          continue;
        }
        let release = parseReleaseFolder(entry.name);
        try {
          // Optional release.json in the folder overrides anything: {"name", "year", "type", "tracks"}
          release = {...release, ...JSON.parse(await readFile(path.join(full, 'release.json'), 'utf8'))};
        } catch {
          /* no override */
        }
        tracks.push(...await buildRelease({artistName, artistKey, files, release, folderCover, trackOverrides: release.tracks || {}}));
      }
    }
    for (const single of looseSingles) {
      const own = single.file.replace(/\.[^.]+$/, '');
      const cover = ['.jpg', '.jpeg', '.png', '.webp'].map(ext => own + ext).find(existsSync) || null;
      tracks.push(...await buildRelease({artistName, artistKey, files: [single], release: null, folderCover: cover}));
    }
  }

  const ids = new Set();
  for (const t of tracks) {
    if (ids.has(t.id)) throw new Error(`Duplicate song id ${t.id}; refusing to write the catalog.`);
    ids.add(t.id);
  }

  // Remove files of songs that are no longer in the music folder, and covers nothing uses.
  const keep = new Set(tracks.flatMap(t => [t.id + '.' + t.suffix, t.id + '.json']));
  const keepCovers = new Set([...coversInUse, ...tracks.map(t => t.coverArt).filter(Boolean)]);
  let removed = 0;
  for (const name of await readdir(streamCache)) {
    if (!keep.has(name)) {
      await rm(path.join(streamCache, name), {force: true});
      if (name.endsWith('.json')) removed++;
    }
  }
  for (const name of await readdir(coverDir)) if (!keepCovers.has(name)) await rm(path.join(coverDir, name), {force: true});

  const changed = tracks.filter(t => t.changed).length;
  const catalog = {generatedAt: new Date().toISOString(), tracks: tracks.map(({changed: _, ...t}) => t)};
  const catalogPath = path.join(dataDir, 'catalog.json');
  await writeFile(catalogPath + '.tmp', JSON.stringify(catalog, null, 1));
  await rename(catalogPath + '.tmp', catalogPath);

  const byArtist = new Map();
  for (const t of tracks) {
    const a = byArtist.get(t.artistName) || {songs: 0, releases: new Set(), seconds: 0};
    a.songs++;
    a.seconds += t.duration;
    if (t.releaseType !== 'Single') a.releases.add(t.releaseName);
    byArtist.set(t.artistName, a);
  }
  for (const w of warnings) console.warn('  ! ' + w);
  for (const [name, a] of byArtist) {
    console.log(`  ${name}: ${a.songs} songs, ${a.releases.size} albums/EPs, ${Math.round(a.seconds / 60)} min`);
  }
  console.log(`Built ${tracks.length} songs from ${byArtist.size} artists in ${((Date.now() - started) / 1000).toFixed(1)} s ` +
    `(${changed} new or changed${removed ? `, ${removed} removed` : ''}) -> ${path.relative(root, catalogPath) || catalogPath}`);
  if (!tracks.length) console.log(`No songs found. Put music in ${musicDir}/<Artist>/<Album>/ and run this again.`);
}

await main();
