#!/usr/bin/env node
// npm run demo: make a small, royalty-free demo library (songs synthesized right here, generated
// cover art, three made-up artists), build it and start the player on http://localhost:4680.
//
//   npm run demo                 build synthetic library and start
//   npm run demo -- --cc0        start with the bundled CC0 public-domain library (demo-cc0/)
//   npm run demo -- --no-start   only build (used by the tests)
//   npm run demo -- --fresh      regenerate the demo songs
// Everything lives in demo/ (git-ignored). Your own music and config are never touched.
import {spawn} from 'node:child_process';
import {existsSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {deflateSync} from 'node:zlib';

const root = import.meta.dirname;
const demoDir = path.join(root, 'demo');
const musicDir = path.join(demoDir, 'music');
const args = new Set(process.argv.slice(2));
const RATE = 32000;
const SECONDS = 32;

// ---------- Made-up library ----------
const LIBRARY = [
  {
    artist: 'Velvet Orbit',
    style: 'synthwave',
    releases: [
      {folder: '2025 - Midnight Signals', cover: ['sun', '#ff4f8b', '#2a1458', '#ffb347'],
        songs: ['Neon Harbor', 'Slow Satellites', 'Glass Avenue', 'After the Static', 'Signal Fade']},
      {single: '2024 - Paper Moons', cover: ['rings', '#7f5cff', '#0d0b2a', '#f7d1ff']}
    ]
  },
  {
    artist: 'Marlow Haze',
    style: 'lofi',
    releases: [
      {folder: '2024 - Low Tide [EP]', cover: ['waves', '#3fb6b2', '#0e2a3a', '#f2e8cf'],
        songs: ['Undertow', 'Saltwater Letters', 'Tidal Lights']},
      {folder: '2022 - Weekend Rooms', cover: ['window', '#f4a259', '#3b2c35', '#fff3d6'],
        songs: ['Sunday Window', 'Polaroid Summer', 'Hallway Dance', 'Last Train Home']},
      {single: '2025 - Lantern', cover: ['sun', '#ffd166', '#5a2a27', '#fff1c1']}
    ]
  },
  {
    artist: 'Sunday Arcade',
    style: 'chip',
    releases: [
      {folder: '2023 - Pixel Bloom', cover: ['grid', '#2ee6a6', '#101436', '#ff5fd2'],
        songs: ['Coin Slot Heart', 'Arcade Rain', 'High Score', 'Continue']},
      {single: '2025 - Bright Static', cover: ['rings', '#ffe066', '#132a13', '#4cc9f0']}
    ]
  }
];

const STYLES = {
  synthwave: {bpm: [98, 112], minor: true, arp: 4, hats: true, lead: 'saw', bassPattern: [0, 1, 2, 3, 4, 5, 6, 7]},
  lofi: {bpm: [76, 88], minor: false, arp: 2, hats: true, lead: 'soft', bassPattern: [0, 3, 4], swing: 0.12},
  chip: {bpm: [124, 140], minor: false, arp: 4, hats: true, lead: 'square', bassPattern: [0, 2, 4, 6]}
};

// ---------- Tiny deterministic synth ----------
function seeded(text) {
  let h = 2166136261;
  for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => {
    h += 0x6d2b79f5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const midiHz = n => 440 * 2 ** ((n - 69) / 12);
const TAU = Math.PI * 2;
const wave = {
  soft: p => Math.sin(p) + 0.12 * Math.sin(3 * p),
  saw: p => Math.sin(p) + Math.sin(2 * p) / 2 + Math.sin(3 * p) / 3 + Math.sin(4 * p) / 4 + Math.sin(5 * p) / 5,
  square: p => Math.sin(p) + Math.sin(3 * p) / 3 + Math.sin(5 * p) / 5 + Math.sin(7 * p) / 7
};

function synthesize(title, styleName) {
  const style = STYLES[styleName];
  const rand = seeded(styleName + ':' + title);
  const bpm = style.bpm[0] + Math.round(rand() * (style.bpm[1] - style.bpm[0]));
  const beat = 60 / bpm;
  const root = 45 + Math.floor(rand() * 7); // A2..D#3
  const scale = style.minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
  const progressions = style.minor ? [[0, 5, 2, 6], [0, 3, 5, 4], [0, 6, 5, 6]] : [[0, 4, 5, 3], [0, 5, 3, 4], [3, 4, 2, 5]];
  const prog = progressions[Math.floor(rand() * progressions.length)];
  const degree = (d, octave = 0) => root + scale[((d % 7) + 7) % 7] + 12 * (Math.floor(d / 7) + octave);
  const chordAt = bar => {
    const d = prog[bar % prog.length];
    return [degree(d), degree(d + 2), degree(d + 4), degree(d + 6)];
  };

  const n = RATE * SECONDS;
  const out = new Float32Array(n);
  const bar = beat * 4;
  const leadWave = wave[style.lead];
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    const b = Math.floor(t / bar);
    const inBar = t - b * bar;
    const chord = chordAt(b);
    let s = 0;

    // Pad: slow-attack chord, two detuned voices per note.
    const padEnv = Math.min(1, inBar / 0.6) * (0.75 + 0.25 * Math.cos(TAU * t / (bar * 2)));
    for (const note of chord.slice(0, 3)) {
      const f = midiHz(note + 12);
      s += 0.045 * padEnv * (Math.sin(TAU * f * t) + Math.sin(TAU * f * 1.004 * t + 1.3));
    }

    // Bass on the pattern's eighth notes.
    const eighth = beat / 2;
    const step = Math.floor(inBar / eighth);
    if (style.bassPattern.includes(step)) {
      const since = inBar - step * eighth;
      const f = midiHz(chord[0] - 12);
      s += 0.2 * Math.exp(-since * 5) * (Math.sin(TAU * f * t) + 0.3 * Math.sin(TAU * 2 * f * t));
    }

    // Arpeggio over the chord tones (swing pushes every other note late).
    const arpLen = beat / style.arp;
    let arpStep = Math.floor(t / arpLen);
    let since = t - arpStep * arpLen;
    if (style.swing && arpStep % 2 === 1) {
      since -= arpLen * style.swing;
      if (since < 0) {
        arpStep--;
        since += arpLen;
      }
    }
    if (b >= 1) {
      const note = chord[[0, 1, 2, 3, 2, 1][arpStep % 6]] + 24;
      const f = midiHz(note);
      s += 0.05 * Math.exp(-since * 9) * leadWave(TAU * f * t);
    }

    // Drums from bar 2: kick on 1 and 3 (every beat for chip), hat on the off-beats.
    if (b >= 2 && t < SECONDS - 4) {
      const beatIdx = Math.floor(inBar / beat);
      const sinceBeat = inBar - beatIdx * beat;
      if (styleName === 'chip' || beatIdx % 2 === 0) {
        const pitch = 45 + 90 * Math.exp(-sinceBeat * 30);
        s += 0.32 * Math.exp(-sinceBeat * 9) * Math.sin(TAU * pitch * sinceBeat);
      }
      if (style.hats) {
        const sinceOff = (inBar + beat / 2) % beat;
        s += 0.025 * Math.exp(-sinceOff * 60) * (rand() * 2 - 1);
      }
    }

    // Fade in and out, gentle saturation.
    const fade = Math.min(1, t / 1.2, (SECONDS - t) / 3.5);
    out[i] = Math.tanh(s * 1.3) * 0.85 * Math.max(0, fade);
  }
  return out;
}

function wav(samples) {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), i * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

// ---------- Tiny PNG cover generator ----------
const CRC_TABLE = Array.from({length: 256}, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function png(size, pixel) {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b] = pixel(x / size, y / size);
      const o = y * (size * 3 + 1) + 1 + x * 3;
      raw[o] = r;
      raw[o + 1] = g;
      raw[o + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, {level: 9})), chunk('IEND', Buffer.alloc(0))]);
}

const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * Math.max(0, Math.min(1, t)));
const smooth = (edge, width, v) => Math.max(0, Math.min(1, (v - edge) / width + 0.5));

function cover([kind, accent, base, glow]) {
  const A = hex(accent);
  const B = hex(base);
  const G = hex(glow);
  return png(600, (x, y) => {
    let c = mix(B, mix(B, A, 0.55), y * 0.9 + x * 0.2);
    const dx = x - 0.5;
    const dy = y - 0.5;
    const r = Math.hypot(dx, dy);
    if (kind === 'sun') {
      const sy = y - 0.46;
      const d = Math.hypot(dx, sy);
      const inSun = 1 - smooth(0.24, 0.004, d);
      const stripes = y > 0.46 && Math.sin((y - 0.46) * 90 + (y - 0.46) ** 2 * 260) > 0.2 ? 0 : 1;
      c = mix(c, mix(G, A, (y - 0.22) / 0.48), inSun * stripes);
      c = mix(c, A, (1 - smooth(0.42, 0.25, d)) * 0.25 * (1 - inSun));
      c = mix(c, B, smooth(0.8, 0.2, y) * 0.8);
    } else if (kind === 'rings') {
      const ring = Math.abs(Math.sin(r * 58)) < 0.22 ? 1 : 0;
      c = mix(c, mix(A, G, r * 1.6), ring * (1 - smooth(0.45, 0.04, r)));
      c = mix(c, G, 1 - smooth(0.06, 0.006, r));
    } else if (kind === 'waves') {
      for (let k = 0; k < 7; k++) {
        const yy = 0.32 + k * 0.085 + 0.03 * Math.sin(x * 9 + k * 1.7);
        const band = 1 - smooth(0.012, 0.004, Math.abs(y - yy));
        c = mix(c, mix(G, A, k / 6), band);
      }
      c = mix(c, G, (1 - smooth(0.09, 0.004, Math.hypot(x - 0.72, y - 0.2))) * 0.95);
    } else if (kind === 'window') {
      const inFrame = Math.abs(dx) < 0.27 && Math.abs(dy + 0.02) < 0.33;
      const bars = Math.abs(dx) < 0.008 || Math.abs(dy + 0.02) < 0.008;
      if (inFrame) c = mix(mix(G, A, (y - 0.17) / 0.66), B, bars ? 0.85 : 0);
      if (!inFrame && Math.abs(dx) < 0.29 && Math.abs(dy + 0.02) < 0.35) c = mix(B, [0, 0, 0], 0.3);
      if (y > 0.83) c = mix(c, A, 0.35);
    } else if (kind === 'grid') {
      if (y > 0.5) {
        const depth = (y - 0.5) / 0.5;
        const gx = Math.abs(((dx / (depth + 0.05)) * 4) % 1);
        const gy = Math.abs(Math.sin(1 / (depth + 0.04) * 3.2));
        const line = (gx < 0.06 || gx > 0.94 || gy < 0.12) ? 1 : 0;
        c = mix(c, A, line * depth * 1.2);
      } else {
        const d = Math.hypot(dx, y - 0.42);
        c = mix(c, mix(G, A, (y - 0.2) / 0.3), 1 - smooth(0.2, 0.004, d));
      }
    }
    // Soft vignette and film grain.
    const vignette = smooth(0.45, 0.5, r) * 0.45;
    const grain = (Math.sin(x * 12.9898e3 + y * 78.233e3) * 43758.5453) % 1 * 10;
    return mix(c, [0, 0, 0], vignette).map(v => Math.max(0, Math.min(255, Math.round(v + grain))));
  });
}

function generate() {
  rmSync(musicDir, {recursive: true, force: true});
  let count = 0;
  for (const {artist, style, releases} of LIBRARY) {
    for (const release of releases) {
      if (release.single) {
        const dir = path.join(musicDir, artist, 'Singles');
        mkdirSync(dir, {recursive: true});
        const title = release.single.replace(/^\d{4} - /, '');
        writeFileSync(path.join(dir, release.single + '.wav'), wav(synthesize(title, style)));
        writeFileSync(path.join(dir, release.single + '.png'), cover(release.cover));
        count++;
        continue;
      }
      const dir = path.join(musicDir, artist, release.folder);
      mkdirSync(dir, {recursive: true});
      writeFileSync(path.join(dir, 'cover.png'), cover(release.cover));
      release.songs.forEach((title, i) => {
        writeFileSync(path.join(dir, `${String(i + 1).padStart(2, '0')} - ${title}.wav`), wav(synthesize(title, style)));
        count++;
      });
    }
    process.stdout.write(`  made ${artist}\n`);
  }
  return count;
}

const run = (script, env) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, script)], {stdio: 'inherit', env: {...process.env, ...env}});
    child.on('exit', code => (code === 0 ? resolve() : reject(new Error(`${script} exited with ${code}`))));
  });

const port = Number(process.env.PORT || 4680);
const useCc0 = args.has('--cc0') && existsSync(path.join(root, 'demo-cc0', 'music'));
const activeDemoDir = useCc0 ? path.join(root, 'demo-cc0') : demoDir;
const configPath = path.join(activeDemoDir, 'player.json');
mkdirSync(activeDemoDir, {recursive: true});
writeFileSync(configPath, JSON.stringify({
  siteName: 'NeedleDrop',
  musicDir: useCc0 ? 'demo-cc0/music' : 'demo/music',
  dataDir: useCc0 ? 'demo-cc0/data' : 'demo/data',
  port
}, null, 2));

if (!useCc0 && (args.has('--fresh') || !existsSync(musicDir))) {
  console.log('Making demo songs and covers (about 20 short, royalty-free tracks)...');
  console.log(`  ${generate()} songs written to demo/music`);
}
await run('build.mjs', {NEEDLEDROP_CONFIG: configPath});
if (!args.has('--no-start')) {
  console.log(`\nDemo ready: open http://localhost:${port}/  (Ctrl+C to stop)\n`);
  await run('server.mjs', {NEEDLEDROP_CONFIG: configPath, PORT: String(port)});
}
