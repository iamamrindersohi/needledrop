import {
  shuffle,
  cleanSongTitle,
  cleanArtist,
  classifyTrack,
  buildDiscographySections
} from './queue.js';

const $ = id => document.getElementById(id);
const isDemo = document.body.dataset.demo === '1';
let audio = $('audio');
let standby = $('standby');
let allPool = [];
let pool = [];
let tracks = [];
let index = -1;
let generation = 0;
let theme = 0;
let pattern = 0;
let stallTimer = null;
let retryCount = 0;
let resumeAt = 0;
let needsRetry = false;
let isSeeking = false;
let repeatMode = localStorage.getItem('needledrop_repeat') === 'one' ? 'one' : 'off';
let queueMode = 'all';
let currentTab = 'all';
let selectedRelease = null;
let volume = Number(localStorage.getItem('needledrop_vol') ?? 1);
if (!Number.isFinite(volume) || volume < 0 || volume > 1) volume = 1;
let muted = localStorage.getItem('needledrop_muted') === '1';

const NO_ARTIST_HINT = 'Turn on an artist above';
let selectStartedAt = 0;
let demoToastTimer = null;

function setDemoNote(text, ttlMs = 3600) {
  if (!isDemo) return;
  clearTimeout(demoToastTimer);
  const el = $('status');
  if (!el) return;
  el.textContent = text;
  if (ttlMs > 0) {
    demoToastTimer = setTimeout(() => {
      if (el.textContent === text) el.textContent = '';
    }, ttlMs);
  }
}

// Artists come from the library itself (one per artist folder); only switched-off ones are stored.
let artists = []; // [{key, label}]
function loadEnabledArtists() {
  try {
    const raw = JSON.parse(localStorage.getItem('needledrop_artists') || 'null');
    if (raw && typeof raw === 'object') return raw;
  } catch {}
  return {};
}
let enabledArtists = loadEnabledArtists();
const isArtistOn = key => enabledArtists[key] !== false;
const getActivePool = () => allPool.filter(t => isArtistOn(t.artistKey));

const time = seconds => Number.isFinite(seconds)
  ? Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0')
  : '0:00';

const songName = track => cleanSongTitle(track);
const artistName = track => cleanArtist(track);
const releaseLabel = track => {
  const info = classifyTrack(track);
  if (info.releaseType === 'Album' || info.releaseType === 'EP') {
    return `${info.releaseName} · ${info.releaseType}`;
  }
  return info.releaseName;
};

// Always the original full-quality file. ?v= changes when the file changes, so the browser may cache it forever.
const streamUrl = track =>
  track.url || ('api/stream/' + encodeURIComponent(track.id) + '?v=' + encodeURIComponent(track.v || '0'));
const coverUrl = file =>
  !file ? '' : (file.includes('/') ? file : 'api/cover/' + encodeURIComponent(file));

/* ---------- Instant playback: songs kept on this device ----------
 * While a song plays, the next two are downloaded sequentially in full quality and stored in Cache Storage.
 * Playback then uses a local blob: URL, so skipping, replaying and seeking are instant on every
 * browser (iPhone included) and survive reloads. Songs not cached yet stream from the server. */
const AUDIO_CACHE = 'needledrop-audio-v1';
const AUDIO_CACHE_MAX = 30; // about 250 MB at 320 kbps
const AUDIO_LRU_KEY = 'needledrop_audio_lru';
const canCacheAudio = typeof caches !== 'undefined' && window.isSecureContext && typeof URL.createObjectURL === 'function';
const readyAudio = new Map(); // track id -> blob: URL in memory (current song and its neighbours)
const warming = new Map(); // track id -> in-flight promise
let download = null; // {id, controller, received, total, startedAt} for the one full-song download allowed at a time

function readLru() {
  try {
    const list = JSON.parse(localStorage.getItem(AUDIO_LRU_KEY) || '[]');
    return Array.isArray(list) ? list.filter(id => typeof id === 'string') : [];
  } catch {
    return [];
  }
}
let audioLru = readLru();
function saveLru() {
  try { localStorage.setItem(AUDIO_LRU_KEY, JSON.stringify(audioLru.slice(-200))); } catch {}
}
function touchLru(id) {
  audioLru = audioLru.filter(x => x !== id);
  audioLru.push(id);
  saveLru();
}

const sourceFor = track => readyAudio.get(track.id) || streamUrl(track);
const onSlowOrSaverConnection = () =>
  Boolean(navigator.connection?.saveData) || /(^|-)2g$/.test(navigator.connection?.effectiveType || '');

function warmTrack(track, allowDownload) {
  if (!canCacheAudio || !track || readyAudio.has(track.id)) return Promise.resolve();
  if (warming.has(track.id)) return warming.get(track.id);
  const job = (async () => {
    const cache = await caches.open(AUDIO_CACHE);
    const key = streamUrl(track);
    let response = await cache.match(key);
    let downloadedNow = false;
    if (!response) {
      if (!allowDownload || download || onSlowOrSaverConnection()) return;
      const controller = new AbortController();
      const entry = {id: track.id, controller, received: 0, total: 0, startedAt: performance.now()};
      download = entry;
      try {
        // cache: 'no-store' keeps this download out of the browser's HTTP cache. Otherwise the browser lets
        // only one request per URL write that cache at a time, so pressing Next while this song was still
        // downloading made the player's own request wait for the WHOLE file (measured 1.46 s -> 0.26 s).
        // The finished file is kept in Cache Storage below, so the HTTP cache is not needed for it.
        const net = await fetch(key, {credentials: 'same-origin', cache: 'no-store', signal: controller.signal});
        const type = net.headers.get('content-type') || '';
        if (net.status !== 200 || net.redirected || !type.startsWith('audio/')) return;
        // Read it piece by piece so the player knows how far along it is (see downloadEta).
        entry.total = Number(net.headers.get('content-length')) || 0;
        let blob;
        const reader = net.body?.getReader?.();
        if (reader) {
          const parts = [];
          for (;;) {
            const {done, value} = await reader.read();
            if (done) break;
            parts.push(value);
            entry.received += value.byteLength;
          }
          if (entry.total && entry.received !== entry.total) return; // cut off: never keep half a song
          blob = new Blob(parts, {type});
        } else {
          blob = await net.blob();
        }
        if (!blob.size) return;
        response = new Response(blob, {headers: {'Content-Type': type, 'Content-Length': String(blob.size)}});
        try {
          await cache.put(key, response.clone());
        } catch {
          // Storage full: make room for next time; this song still plays from memory.
          await trimAudioCache(Math.floor(AUDIO_CACHE_MAX / 2));
        }
        downloadedNow = true;
        trimAudioCache();
      } finally {
        if (download?.controller === controller) download = null;
      }
    }
    touchLru(track.id);
    const blob = await response.blob();
    if (blob.size && !readyAudio.has(track.id)) {
      readyAudio.set(track.id, URL.createObjectURL(blob));
      if (downloadedNow && isDemo && upcomingTrack()?.id === track.id && !$('status').textContent) {
        setDemoNote(`Pre-cached "${songName(track)}" — ready for ~0.1 s skip`, 3200);
      }
    }
  })().catch(() => {}).finally(() => warming.delete(track.id));
  warming.set(track.id, job);
  return job;
}

// Seconds until the background download finishes (Infinity if unknown yet).
function downloadEta(entry) {
  if (!entry?.total || !entry.received) return Infinity;
  const seconds = (performance.now() - entry.startedAt) / 1000;
  return seconds > 0 ? (entry.total - entry.received) / (entry.received / seconds) : Infinity;
}

// A song that has to stream gets the whole connection: stop any background download. On a slow or
// relayed line (e.g. iCloud Private Relay) two downloads at once made the playing song stall.
function stopBackgroundDownload() {
  if (!download) return;
  download.controller.abort();
  download = null;
}

// Drop cached songs that were rebuilt or removed, then the least recently played beyond the limit.
async function trimAudioCache(max = AUDIO_CACHE_MAX) {
  if (!canCacheAudio || !allPool.length) return;
  try {
    const cache = await caches.open(AUDIO_CACHE);
    const byTarget = new Map(allPool.map(t => {
      const u = new URL(streamUrl(t), location.href);
      return [u.pathname + u.search, t.id];
    }));
    const live = [];
    for (const request of await cache.keys()) {
      const u = new URL(request.url);
      const id = byTarget.get(u.pathname + u.search);
      if (!id) await cache.delete(request);
      else live.push({request, id});
    }
    const rank = id => audioLru.indexOf(id);
    live.sort((a, b) => rank(a.id) - rank(b.id));
    while (live.length > max) await cache.delete(live.shift().request);
    const kept = new Set(live.map(x => x.id));
    audioLru = audioLru.filter(id => kept.has(id));
    saveLru();
  } catch {}
}

// A saved copy that will not play (damaged or blocked): forget it so the server file is used instead.
function forgetDeviceCopy(track) {
  const url = readyAudio.get(track.id);
  if (url) {
    URL.revokeObjectURL(url);
    readyAudio.delete(track.id);
  }
  audioLru = audioLru.filter(id => id !== track.id);
  saveLru();
  if (canCacheAudio) caches.open(AUDIO_CACHE).then(cache => cache.delete(streamUrl(track))).catch(() => {});
}

// Keep blob URLs only for the songs around the current position (bounded memory).
function releaseAudio() {
  const keep = new Set([tracks[index - 1]?.id, tracks[index]?.id, tracks[index + 1]?.id, tracks[index + 2]?.id]);
  for (const [id, url] of readyAudio) {
    if (keep.has(id) || audio.getAttribute('src') === url || standby.getAttribute('src') === url) continue;
    URL.revokeObjectURL(url);
    readyAudio.delete(id);
  }
}

function randomDifferent(previous, count) {
  return (previous + 1 + Math.floor(Math.random() * (count - 1))) % count;
}

const isMobileOrTablet = () => window.matchMedia?.('(pointer: coarse), (max-width: 1024px)').matches;
const reduceMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/* ---------- Volume slider: PC only ---------- */
const volumeLocked = (() => {
  try {
    const probe = document.createElement('audio');
    probe.volume = 0.5;
    return Math.abs(probe.volume - 0.5) > 0.01;
  } catch {
    return false;
  }
})();
const touchQuery = window.matchMedia?.('(hover: none), (pointer: coarse)');
const showsVolumeSlider = () => !volumeLocked && !touchQuery?.matches;
const outputVolume = () => (showsVolumeSlider() ? volume : 1);

function syncVolumeSlider() {
  document.documentElement.classList.toggle('no-volume-slider', !showsVolumeSlider());
}
syncVolumeSlider();
touchQuery?.addEventListener?.('change', () => {
  syncVolumeSlider();
  applySavedSettings();
});

function replay(element, className) {
  element.classList.remove(className);
  void element.offsetWidth;
  element.classList.add(className);
  element.addEventListener('animationend', function done(event) {
    if (event.target !== element) return;
    element.classList.remove(className);
    element.removeEventListener('animationend', done);
  });
}

/* ---------- Artist switches ---------- */
// One switch per artist in the library; hidden when there is only one artist.
function renderArtistSwitches() {
  const labels = new Map();
  for (const t of allPool) if (t.artistKey && !labels.has(t.artistKey)) labels.set(t.artistKey, t.artistName || t.artist || t.artistKey);
  artists = [...labels].map(([key, label]) => ({key, label})).sort((a, b) => a.label.localeCompare(b.label));
  const box = $('artist-switches');
  box.replaceChildren(...artists.map(({key, label}) => {
    const btn = document.createElement('button');
    btn.className = 'artist-switch';
    btn.type = 'button';
    btn.setAttribute('role', 'switch');
    btn.dataset.artist = key;
    btn.title = label;
    const text = document.createElement('span');
    text.className = 'switch-label';
    text.textContent = label;
    const track = document.createElement('span');
    track.className = 'switch-track';
    track.setAttribute('aria-hidden', 'true');
    track.append(Object.assign(document.createElement('span'), {className: 'switch-thumb'}));
    btn.append(text, track);
    return btn;
  }));
  box.hidden = artists.length < 2;
  document.body.classList.toggle('many-artists', artists.length > 4);
  syncArtistSwitches();
}

function syncArtistSwitches() {
  for (const btn of $('artist-switches').querySelectorAll('.artist-switch')) {
    const on = isArtistOn(btn.dataset.artist);
    btn.classList.toggle('is-on', on);
    btn.setAttribute('aria-checked', String(on));
  }
}

/* ---------- Disc spin ---------- */
let discAngle = 0;
let spinRaf = null;
let spinLastTs = 0;
const SPIN_DEG_PER_MS = 360 / 10000;

function spinStep(now) {
  if (isMobileOrTablet()) {
    spinRaf = null;
    return;
  }
  if (!spinLastTs) spinLastTs = now;
  const dt = Math.min(100, Math.max(0, now - spinLastTs));
  spinLastTs = now;
  discAngle = (discAngle + dt * SPIN_DEG_PER_MS) % 360;
  $('disc').style.transform = `rotate(${discAngle.toFixed(2)}deg)`;
  spinRaf = requestAnimationFrame(spinStep);
}

function startDiscSpin() {
  const disc = $('disc');
  if (isMobileOrTablet()) {
    disc.style.transform = '';
    disc.classList.add('css-spin', 'is-css-playing');
    return;
  }
  disc.classList.remove('css-spin', 'is-css-playing');
  if (spinRaf !== null) return;
  spinLastTs = performance.now();
  spinRaf = requestAnimationFrame(spinStep);
}

function stopDiscSpin() {
  const disc = $('disc');
  if (spinRaf !== null) {
    cancelAnimationFrame(spinRaf);
    spinRaf = null;
  }
  spinLastTs = 0;
  if (isMobileOrTablet()) {
    disc.style.transform = '';
    disc.classList.add('css-spin');
    disc.classList.remove('is-css-playing');
    return;
  }
  disc.classList.remove('css-spin', 'is-css-playing');
  disc.style.transform = `rotate(${discAngle.toFixed(2)}deg)`;
}

function setPlayingVisuals(active) {
  $('visual').classList.toggle('is-playing', active);
  if (active) startDiscSpin();
  else stopDiscSpin();
}

/* ---------- Song-change motion ---------- */
let swapAnimations = [];
let swapToken = 0;
let isSwapping = false;

function animateDiscSwap(direction) {
  if (!direction || isMobileOrTablet()) return;
  const visual = $('visual');
  const stage = $('disc-stage');
  const disc = $('disc');

  for (const animation of swapAnimations) animation.cancel();
  swapAnimations = [];
  isSwapping = false;
  visual.querySelectorAll('.disc-ghost-stage').forEach(el => el.remove());

  const outgoingAngle = discAngle;
  stopDiscSpin();
  discAngle = 0;
  disc.style.transform = 'rotate(0deg)';

  if (reduceMotion() || typeof stage.animate !== 'function') return;

  const ghostStage = document.createElement('div');
  ghostStage.className = 'disc-ghost-stage';
  const ghostDisc = disc.cloneNode(true);
  ghostDisc.removeAttribute('id');
  ghostDisc.className = 'disc-ghost';
  ghostDisc.style.transform = `rotate(${outgoingAngle.toFixed(2)}deg)`;

  const styles = getComputedStyle(document.body);
  for (const v of ['--art-a', '--art-b', '--art-c']) {
    ghostStage.style.setProperty(v, styles.getPropertyValue(v));
  }
  ghostStage.append(ghostDisc);
  visual.insertBefore(ghostStage, stage);

  const shift = Math.max(200, Math.round((visual.clientWidth || 300) * 0.92));
  const enterX = direction > 0 ? shift : -shift;
  const exitX = -enterX;
  const timing = {duration: 560, easing: 'cubic-bezier(.32, .72, 0, 1)'};
  const token = ++swapToken;
  isSwapping = true;

  const enter = stage.animate([
    {transform: `translate3d(${enterX}px, 0, 0)`},
    {transform: 'translate3d(0, 0, 0)'}
  ], timing);
  const exit = ghostStage.animate([
    {transform: 'translate3d(0, 0, 0) scale(1)', opacity: 1},
    {transform: `translate3d(${exitX}px, 0, 0) scale(.88)`, opacity: 0.25}
  ], timing);
  swapAnimations = [enter, exit];

  enter.finished.then(() => {
    if (token !== swapToken) return;
    swapAnimations = [];
    isSwapping = false;
    ghostStage.remove();
    if (!audio.paused) {
      $('visual').classList.add('is-playing');
      if (audio.readyState >= 2) startDiscSpin();
    }
  }).catch(() => {});
}

function changeArtwork(direction = 0) {
  if (direction !== 0) {
    if (isMobileOrTablet()) {
      if (!reduceMotion()) replay($('disc-stage'), 'is-entering');
    } else {
      animateDiscSwap(direction);
    }
  }
  theme = randomDifferent(theme, 8);
  pattern = randomDifferent(pattern, 4);
  document.body.dataset.theme = String(theme);
  $('visual').dataset.pattern = String(pattern);
}

/* ---------- Progress & settings ---------- */
function setProgressUI(playedPct, bufferedPct) {
  const wrap = $('progress-wrap');
  const clamped = Math.max(0, Math.min(100, playedPct));
  wrap.style.setProperty('--played-ratio', (clamped / 100).toFixed(4));
  wrap.classList.toggle('is-zero', clamped <= 0.05);
  if (bufferedPct !== undefined) {
    const bufClamped = Math.max(0, Math.min(100, bufferedPct));
    wrap.style.setProperty('--buffered-ratio', (bufClamped / 100).toFixed(4));
  }
}

function applySavedSettings() {
  $('dice').classList.add('is-active');
  $('repeat').dataset.repeat = repeatMode;
  $('repeat').classList.toggle('is-active', repeatMode !== 'off');
  $('repeat').setAttribute('aria-label', 'Repeat ' + repeatMode);

  const level = outputVolume();
  audio.volume = level;
  standby.volume = level;
  audio.muted = muted;
  standby.muted = muted;
  $('volume').value = String(muted ? 0 : volume);
  $('volume').style.setProperty('--vol-pct', ((muted ? 0 : volume) * 100).toFixed(0) + '%');
  $('mute').classList.toggle('is-muted', muted || level === 0);
}

function updateControls() {
  const playing = !audio.paused && tracks.length > 0;
  $('play').classList.toggle('is-playing', playing);
  $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  $('play').disabled = tracks.length === 0;
  document.body.dataset.state = playing ? 'playing' : 'paused';
  $('previous').disabled = index < 0 || !tracks.length;
  $('next').disabled = index < 0 || !tracks.length;
  $('dice').disabled = !pool.length;
  $('queue-badge').textContent = tracks.length ? `${index + 1}/${tracks.length}` : 'Library';
}

function updateMetadata() {
  const valid = Number.isFinite(audio.duration) && audio.duration > 0;
  $('seek').disabled = !valid;
  if (valid) $('duration').textContent = time(audio.duration);
  if (resumeAt > 0 && valid) {
    audio.currentTime = Math.min(resumeAt, audio.duration);
    resumeAt = 0;
  }
}

/* ---------- Playback engine ---------- */
function clearStandby() {
  if (!standby.getAttribute('src')) return;
  standby.pause();
  standby.removeAttribute('src');
  standby.preload = 'none';
  standby.load();
}

const upcomingTrack = () =>
  repeatMode === 'one' ? null : (tracks[index + 1] || (queueMode === 'album' ? tracks[0] : null));
// The song after next, so skipping twice in a row is instant as well.
const secondUpcomingTrack = () => {
  if (repeatMode === 'one' || tracks.length < 3) return null;
  return tracks[index + 2] || (queueMode === 'album' ? tracks[(index + 2) % tracks.length] : null);
};

// The current song has fully arrived (or has a long lead), so downloading the next one cannot slow it
// down. Starting earlier made both downloads share the line: the next song took ~2.5x longer and the
// current one could stall for a moment.
// If this song already had to wait for data once, the line is slow right now: download nothing else
// until the whole song has arrived.
let slowLineGeneration = -1;
function currentSongSettled() {
  if (audio.paused || !audio.buffered.length || !Number.isFinite(audio.duration)) return false;
  const end = audio.buffered.end(audio.buffered.length - 1);
  if (end >= audio.duration - 0.5) return true;
  if (slowLineGeneration === generation) return false;
  return audio.currentTime >= 3 && end - audio.currentTime >= 20;
}

function prepareNext() {
  const track = upcomingTrack();
  if (!track) {
    clearStandby();
    return;
  }
  if (canCacheAudio) {
    const ahead = secondUpcomingTrack();
    // A download for a song we skipped past is no longer useful.
    if (download && ![tracks[index]?.id, track.id, ahead?.id].includes(download.id)) download.controller.abort();
    const ready = readyAudio.get(track.id);
    if (ready) {
      if (standby.getAttribute('src') !== ready) {
        standby.preload = 'auto';
        standby.src = ready;
      }
      if (ahead && !readyAudio.has(ahead.id) && currentSongSettled()) warmTrack(ahead, true);
      return;
    }
    if (!currentSongSettled()) return;
    warmTrack(track, true).then(() => {
      if (readyAudio.has(track.id) && upcomingTrack()?.id === track.id) prepareNext();
    });
    return;
  }
  if (navigator.connection?.saveData) {
    clearStandby();
    return;
  }
  const source = streamUrl(track);
  if (standby.getAttribute('src') === source) return;
  if (audio.paused || !audio.buffered.length) return;
  const ahead = audio.buffered.end(audio.buffered.length - 1) - audio.currentTime;
  if (ahead < Math.min(8, Math.max(0, audio.duration - audio.currentTime))) return;
  standby.preload = 'auto';
  standby.src = source;
}

function useStandby() {
  const previous = audio;
  audio = standby;
  standby = previous;
  audio.autoplay = true;
  standby.autoplay = false;
  audio.volume = outputVolume();
  audio.muted = muted;
  audio.dataset.active = 'true';
  delete standby.dataset.active;
  return previous;
}

// Every new song briefly waits for its first bytes (0.1-0.3 s). Only say "Buffering…" and stop the disc
// when a wait is real (over half a second), so a normal start never looks like buffering.
let bufferingTimer = null;
function showBufferingSoon() {
  clearTimeout(bufferingTimer);
  const element = audio;
  const current = generation;
  bufferingTimer = setTimeout(() => {
    if (current !== generation || audio !== element || element.paused || element.readyState >= 3) return;
    stopDiscSpin();
    $('status').textContent = 'Buffering…';
  }, 500);
}
function clearBuffering() {
  clearTimeout(bufferingTimer);
  bufferingTimer = null;
  if ($('status').textContent === 'Buffering…') $('status').textContent = '';
}

function clearWatchdog() {
  clearTimeout(stallTimer);
  stallTimer = null;
}

// A connection that delivers nothing for 3 s is dead (e.g. a phone switching network or relay):
// reconnect then. A slow connection that still delivers data gets up to 8 s before a reconnect.
let lastDataAt = 0;
function watchForStall() {
  if (stallTimer !== null) return;
  const current = generation;
  const element = audio;
  const position = element.currentTime;
  const started = performance.now();
  const check = () => {
    stallTimer = null;
    if (current !== generation || audio !== element || element.paused || element.ended) return;
    if (element.currentTime > position + 0.1) return;
    const now = performance.now();
    if (now - Math.max(lastDataAt, started) >= 3000 || now - started >= 8000) {
      recoverPlayback();
      return;
    }
    stallTimer = setTimeout(check, 500);
  };
  stallTimer = setTimeout(check, 3000);
}

function recoverPlayback() {
  clearWatchdog();
  clearStandby();
  stopBackgroundDownload();
  const track = tracks[index];
  if (!track) return;
  if (retryCount >= 2) {
    needsRetry = true;
    audio.pause();
    setPlayingVisuals(false);
    $('status').textContent = 'Connection stalled. Tap Play to retry.';
    updateControls();
    return;
  }
  needsRetry = false;
  retryCount++;
  generation++;
  slowLineGeneration = generation; // the line just failed: no background downloads until this song is in
  resumeAt = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
  audio.pause();
  // Retry the same full-quality song (never a lower bitrate): from the device if it is cached,
  // otherwise over a fresh connection.
  const cached = readyAudio.get(track.id);
  const sep = streamUrl(track).includes('?') ? '&' : '?';
  audio.src = cached && audio.getAttribute('src') !== cached ? cached : streamUrl(track) + sep + 'retry=' + generation;
  $('status').textContent = 'Reconnecting…';
  play();
}

let awaitingGesture = false;

function clearGestureUnlock() {
  if (!awaitingGesture) return;
  awaitingGesture = false;
  $('play').classList.remove('needs-gesture');
  document.removeEventListener('touchend', onFirstGesture, true);
  document.removeEventListener('click', onFirstGesture, true);
  document.removeEventListener('keydown', onFirstGesture, true);
}

function onFirstGesture(event) {
  if (!awaitingGesture) return;
  if (event.target?.closest?.('button, input, a, .drawer, .volume-slider, .progress-wrap')) return;
  clearGestureUnlock();
  play();
}

function armGestureUnlock() {
  if (awaitingGesture) return;
  awaitingGesture = true;
  $('play').classList.add('needs-gesture');
  document.addEventListener('touchend', onFirstGesture, {capture: true, passive: true});
  document.addEventListener('click', onFirstGesture, true);
  document.addEventListener('keydown', onFirstGesture, true);
}

async function play(fallback = null) {
  if (!tracks[index]) return;
  playRequested = true;
  if (!selectStartedAt) selectStartedAt = performance.now();
  const current = generation;
  const element = audio;
  if (needsRetry) {
    needsRetry = false;
    retryCount = 0;
    recoverPlayback();
    return;
  }
  if (!element.paused) {
    clearGestureUnlock();
    $('status').textContent = '';
    $('visual').classList.add('is-playing');
    if (element.readyState >= 2) startDiscSpin();
    updateControls();
    return;
  }
  if (element.readyState < 2) showBufferingSoon();
  watchForStall();
  try {
    await element.play();
    if (current === generation && audio === element) {
      clearGestureUnlock();
      if ($('status').textContent === 'Buffering…' || $('status').textContent === 'Reconnecting…') {
        $('status').textContent = '';
      }
    }
  } catch (error) {
    if (current !== generation || audio !== element || error.name === 'AbortError') return;
    clearWatchdog();
    if (fallback && error.name === 'NotAllowedError') {
      const source = element.getAttribute('src');
      useStandby();
      audio.preload = 'auto';
      audio.src = source;
      clearStandby();
      return play();
    }
    setPlayingVisuals(false);
    if (error.name === 'NotAllowedError') {
      armGestureUnlock();
      $('status').textContent = 'Tap anywhere to play.';
    } else {
      recoverPlayback();
      return;
    }
    updateControls();
  }
}

let hasShownTrack = false;
let pendingSelect = 0;
let playRequested = false; // the listener wants sound (pressed Play and has not paused since)
const pausePlayback = () => {
  playRequested = false;
  audio.pause();
};

function selectTrack(autoPlay = true, direction = 0) {
  const track = tracks[index];
  if (!track) return;
  selectStartedAt = autoPlay ? performance.now() : 0;
  const token = ++pendingSelect;
  // A song played before is probably on this device: load that copy first (a few ms) so it starts
  // instantly. Same if its background download is about to finish (under half a second): waiting for it
  // beats starting a second download of the same song. Only after the first Play of the session, so iOS
  // still sees a direct tap for that one.
  const almostSaved = download?.id === track.id && downloadEta(download) < 0.5;
  if (autoPlay && hasPlayed && canCacheAudio && !readyAudio.has(track.id) && (almostSaved || audioLru.includes(track.id))) {
    const giveUp = new Promise(resolve => setTimeout(resolve, almostSaved ? 1000 : 1500));
    Promise.race([warmTrack(track, false), giveUp]).finally(() => {
      if (token === pendingSelect && tracks[index]?.id === track.id) selectTrackNow(track, autoPlay, direction);
    });
    return;
  }
  selectTrackNow(track, autoPlay, direction);
}

function selectTrackNow(track, autoPlay, direction) {
  generation++;
  clearWatchdog();
  clearBuffering();
  clearGestureUnlock();
  retryCount = 0;
  resumeAt = 0;
  needsRetry = false;
  if (!autoPlay) playRequested = false;
  const source = sourceFor(track);
  audio.pause();
  setPlayingVisuals(false);
  $('title').textContent = songName(track);
  const artist = artistName(track);
  const info = classifyTrack(track);
  $('subtitle').textContent = `${artist} · ${info.releaseName}`;
  if (hasShownTrack && !reduceMotion()) replay($('meta-text'), 'is-changing');
  hasShownTrack = true;
  $('seek').value = 0;
  $('seek').disabled = true;
  setProgressUI(0, 0);
  $('elapsed').textContent = '0:00';
  $('duration').textContent = time(track.duration);
  if (!isDemo || autoPlay) $('status').textContent = '';
  changeArtwork(direction);

  // Streaming this song: it gets the whole connection (background downloads restart once it has arrived).
  if (autoPlay && !source.startsWith('blob:')) stopBackgroundDownload();
  let fallback = null;
  if (standby.getAttribute('src') === source) {
    fallback = useStandby();
  } else {
    clearStandby();
    // Only fetch the audio itself when asked to play; on launch just read the metadata.
    audio.preload = autoPlay ? 'auto' : 'metadata';
    if (audio.getAttribute('src') !== source) audio.src = source;
  }
  releaseAudio();
  if (!autoPlay && canCacheAudio && !readyAudio.has(track.id) && audioLru.includes(track.id)) {
    // Not playing yet (e.g. launch): quietly switch to the device copy if there is one.
    const current = generation;
    warmTrack(track, false).then(() => {
      const local = readyAudio.get(track.id);
      if (local && current === generation && audio.paused && !audio.currentTime && audio.getAttribute('src') !== local) {
        audio.src = local;
      }
    });
  }
  $('play').disabled = false;
  updateControls();
  if (audio.readyState >= 1) updateMetadata();
  const label = $('disc').querySelector('.disc-label');
  const cover = coverUrl(track.coverArt);
  if (cover) label.style.setProperty('--cover', `url("${cover}")`);
  else label.style.removeProperty('--cover');
  if ('mediaSession' in navigator && typeof MediaMetadata !== 'undefined') {
    const artSrc = cover || 'icon-512.png';
    const artType = /\.png$/i.test(artSrc) ? 'image/png' : /\.webp$/i.test(artSrc) ? 'image/webp' : 'image/jpeg';
    navigator.mediaSession.metadata = new MediaMetadata({
      title: songName(track),
      artist,
      album: info.releaseName === 'Single' ? artist : info.releaseName,
      // Album cover on the lock screen and in media notifications, when the library has one.
      artwork: [{src: artSrc, sizes: '512x512', type: artType}]
    });
  }
  if ($('drawer').classList.contains('is-open')) renderDrawer();
  if (autoPlay) play(fallback);
}

function buildQueue(list, initialId = null, direction = 0, autoPlay = true) {
  queueMode = 'all';
  const previous = tracks[index]?.id;
  tracks = shuffle(list);
  if (!tracks.length) {
    index = -1;
    updateControls();
    return;
  }
  if (initialId) {
    const first = tracks.findIndex(t => t.id === initialId);
    if (first > 0) [tracks[0], tracks[first]] = [tracks[first], tracks[0]];
  } else if (tracks.length > 1 && tracks[0].id === previous) {
    [tracks[0], tracks[1]] = [tracks[1], tracks[0]];
  }
  index = 0;
  selectTrack(autoPlay, direction);
}

function toggleArtist(key) {
  if (isArtistOn(key)) enabledArtists[key] = false;
  else delete enabledArtists[key];
  try {
    localStorage.setItem('needledrop_artists', JSON.stringify(enabledArtists));
  } catch {}
  syncArtistSwitches();

  const previousCount = pool.length;
  pool = getActivePool();
  const currentTrack = tracks[index];

  if (selectedRelease && selectedRelease.artistKey === key && !isArtistOn(key)) {
    selectedRelease = null;
    listMotion = 'pop';
  }

  if (!pool.length) {
    clearWatchdog();
    clearBuffering();
    clearStandby();
    clearGestureUnlock();
    generation++;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    setPlayingVisuals(false);
    tracks = [];
    index = -1;
    $('title').textContent = 'No artist selected';
    $('subtitle').textContent = NO_ARTIST_HINT;
    $('seek').value = 0;
    $('seek').disabled = true;
    setProgressUI(0, 0);
    $('elapsed').textContent = '0:00';
    $('duration').textContent = '0:00';
    $('status').textContent = 'Switch on an artist above to play.';
    updateControls();
    if ($('drawer').classList.contains('is-open')) renderDrawer();
    return;
  }

  const wasPlaying = !audio.paused;
  if (!currentTrack || previousCount === 0) {
    buildQueue(pool, null, 1, wasPlaying || previousCount === 0);
  } else if (!isArtistOn(key)) {
    if (currentTrack.artistKey === key) {
      buildQueue(pool, null, 1, wasPlaying);
    } else {
      const filtered = tracks.filter(t => isArtistOn(t.artistKey));
      index = Math.max(0, filtered.findIndex(t => t.id === currentTrack.id));
      tracks = filtered;
      clearStandby();
      prepareNext();
      updateControls();
    }
  } else {
    if (queueMode === 'all') {
      const existingIds = new Set(tracks.map(t => t.id));
      const added = shuffle(pool.filter(t => !existingIds.has(t.id)));
      if (added.length) {
        const prefix = tracks.slice(0, index + 1);
        const upcoming = shuffle([...tracks.slice(index + 1), ...added]);
        tracks = [...prefix, ...upcoming];
        clearStandby();
        prepareNext();
      }
    }
    updateControls();
  }

  if ($('drawer').classList.contains('is-open')) renderDrawer();
}

function rollDice() {
  if (!pool.length) return;
  const diceBtn = $('dice');
  diceBtn.classList.remove('is-rolling');
  void diceBtn.offsetWidth;
  diceBtn.classList.add('is-rolling');
  setTimeout(() => diceBtn.classList.remove('is-rolling'), 520);
  buildQueue(pool, null, 1);
}

function next() {
  if (!tracks.length) return;
  if (index + 1 < tracks.length) {
    index++;
    selectTrack(true, 1);
  } else if (queueMode === 'album') {
    index = 0;
    selectTrack(true, 1);
  } else if (pool.length) {
    buildQueue(pool, null, 1);
  }
}

function previous() {
  if (index < 0 || !tracks.length) return;
  if (audio.currentTime > 3 || index === 0) {
    if (Number.isFinite(audio.duration)) audio.currentTime = 0;
  } else {
    index--;
    selectTrack(true, -1);
  }
}

/* ---------- Library ---------- */
const CHEVRON = '<svg class="row-chev" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9.5 5 7 7-7 7"/></svg>';
let listMotion = null;

// Row artwork: the album cover when the library has one, otherwise initials (or a track number).
function makeBadge(label, cover = '') {
  const badge = document.createElement('div');
  badge.className = 'row-art';
  const text = String(label || 'M');
  if (/^\d+$/.test(text)) {
    badge.classList.add('is-number');
    badge.textContent = text;
  } else if (cover) {
    badge.classList.add('has-cover');
    badge.style.setProperty('--cover', `url("${coverUrl(cover)}")`);
  } else {
    badge.textContent = text.slice(0, 2).toUpperCase();
  }
  return badge;
}

function makeTrackRow(track, {active = false, subtitle = '', badgeText = '', onClick}) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'list-row' + (active ? ' is-current' : '');
  btn.append(makeBadge(badgeText || songName(track), badgeText ? '' : track.coverArt));
  const info = document.createElement('div');
  info.className = 'row-info';
  const title = document.createElement('div');
  title.className = 'row-title';
  title.textContent = songName(track);
  const sub = document.createElement('div');
  sub.className = 'row-sub';
  sub.textContent = subtitle || releaseLabel(track);
  info.append(title, sub);
  const dur = document.createElement('span');
  dur.className = 'row-dur';
  dur.textContent = time(track.duration);
  btn.append(info, dur);
  btn.onclick = onClick;
  return btn;
}

function emptyMessage(text) {
  const empty = document.createElement('p');
  empty.className = 'drawer-empty';
  empty.textContent = text;
  return empty;
}

function buildDrawerList() {
  const listEl = $('drawer-list');
  const query = $('search-input').value.trim().toLowerCase();
  const subhead = $('drawer-subhead');
  listEl.replaceChildren();

  if (!pool.length) {
    subhead.hidden = true;
    listEl.append(emptyMessage(NO_ARTIST_HINT + ' to browse songs.'));
    return;
  }

  // Search always searches across ALL songs of active artists regardless of current tab or folder.
  if (query) {
    subhead.hidden = true;
    const matches = pool.filter(t =>
      songName(t).toLowerCase().includes(query) ||
      artistName(t).toLowerCase().includes(query) ||
      releaseLabel(t).toLowerCase().includes(query)
    );
    if (!matches.length) {
      listEl.append(emptyMessage('No matching songs found.'));
      return;
    }
    const frag = document.createDocumentFragment();
    const activeId = tracks[index]?.id;
    for (const t of matches) {
      frag.append(makeTrackRow(t, {
        active: t.id === activeId,
        subtitle: `${artistName(t)} · ${releaseLabel(t)}`,
        onClick: () => {
          const existing = tracks.findIndex(x => x.id === t.id);
          if (existing >= 0) {
            const dir = existing < index ? -1 : 1;
            index = existing;
            selectTrack(true, dir);
          } else {
            buildQueue(pool, t.id, 1);
          }
        }
      }));
    }
    listEl.append(frag);
    return;
  }

  if (currentTab === 'all') {
    subhead.hidden = true;
    const upcoming = tracks.map((t, i) => ({t, i})).slice(Math.max(0, index));
    const seen = new Set(upcoming.map(({t}) => t.id));
    const rest = pool.filter(t => !seen.has(t.id));

    const frag = document.createDocumentFragment();
    for (const {t, i} of upcoming) {
      frag.append(makeTrackRow(t, {
        active: i === index,
        subtitle: i === index
          ? `Now playing · ${artistName(t)} · ${releaseLabel(t)}`
          : `${artistName(t)} · ${releaseLabel(t)}`,
        onClick: () => {
          const dir = i < index ? -1 : 1;
          index = i;
          selectTrack(true, dir);
        }
      }));
    }
    for (const t of rest) {
      frag.append(makeTrackRow(t, {
        active: false,
        subtitle: `${artistName(t)} · ${releaseLabel(t)}`,
        onClick: () => buildQueue(pool, t.id, 1)
      }));
    }
    listEl.append(frag);
    return;
  }

  if (currentTab === 'albums') {
    if (selectedRelease) {
      subhead.hidden = false;
      $('drawer-subhead-title').textContent = selectedRelease.year
        ? `${selectedRelease.name} · ${selectedRelease.type} (${selectedRelease.year})`
        : `${selectedRelease.name} · ${selectedRelease.type}`;
      $('drawer-play-all').onclick = () => {
        queueMode = 'album';
        tracks = [...selectedRelease.tracks];
        index = 0;
        selectTrack(true, 1);
      };
      const frag = document.createDocumentFragment();
      const activeId = tracks[index]?.id;
      selectedRelease.tracks.forEach((t, i) => {
        frag.append(makeTrackRow(t, {
          active: t.id === activeId,
          badgeText: String(i + 1),
          subtitle: artistName(t),
          onClick: () => {
            queueMode = 'album';
            tracks = [...selectedRelease.tracks];
            index = i;
            selectTrack(true, 1);
          }
        }));
      });
      listEl.append(frag);
      return;
    }

    subhead.hidden = true;
    const {albums, eps} = buildDiscographySections(pool);
    const releases = [...albums, ...eps].sort((a, b) => b.year - a.year || a.name.localeCompare(b.name));
    if (!releases.length) {
      listEl.append(emptyMessage('No albums or EPs found.'));
      return;
    }
    const frag = document.createDocumentFragment();
    for (const rel of releases) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'list-row';
      btn.append(makeBadge(rel.name, rel.tracks.find(t => t.coverArt)?.coverArt));
      const info = document.createElement('div');
      info.className = 'row-info';
      const title = document.createElement('div');
      title.className = 'row-title';
      title.textContent = rel.name;
      const sub = document.createElement('div');
      sub.className = 'row-sub';
      sub.textContent = [rel.year || null, rel.type, rel.artistLabel, `${rel.tracks.length} tracks`].filter(Boolean).join(' · ');
      info.append(title, sub);
      btn.append(info);
      btn.insertAdjacentHTML('beforeend', CHEVRON);
      btn.onclick = () => {
        selectedRelease = rel;
        listMotion = 'push';
        renderDrawer();
      };
      frag.append(btn);
    }
    listEl.append(frag);
    return;
  }

  if (currentTab === 'singles') {
    subhead.hidden = true;
    const singles = pool
      .filter(t => classifyTrack(t).releaseType === 'Single')
      .sort((a, b) => songName(a).localeCompare(songName(b)));
    if (!singles.length) {
      listEl.append(emptyMessage('No singles found.'));
      return;
    }
    const frag = document.createDocumentFragment();
    const activeId = tracks[index]?.id;
    singles.forEach((t, i) => {
      frag.append(makeTrackRow(t, {
        active: t.id === activeId,
        subtitle: artistName(t),
        onClick: () => {
          queueMode = 'all';
          tracks = [...singles];
          index = i;
          selectTrack(true, 1);
        }
      }));
    });
    listEl.append(frag);
  }
}

function renderDrawer() {
  buildDrawerList();
  const motion = listMotion;
  listMotion = null;
  if (!motion) return;
  const listEl = $('drawer-list');
  listEl.scrollTop = 0;
  if (reduceMotion()) return;
  listEl.classList.remove('motion-fade', 'motion-push', 'motion-pop');
  replay(listEl, 'motion-' + motion);
}

function setDrawerOpen(open) {
  const drawer = $('drawer');
  drawer.classList.toggle('is-open', open);
  drawer.setAttribute('aria-hidden', String(!open));
  document.body.classList.toggle('drawer-open', open);
  $('drawer-btn').setAttribute('aria-expanded', String(open));
  if (open) renderDrawer();
}

/* ---------- Controls ---------- */
$('artist-switches').onclick = event => {
  const btn = event.target.closest('.artist-switch');
  if (btn) toggleArtist(btn.dataset.artist);
};

$('play').onclick = () => audio.paused ? play() : pausePlayback();
$('next').onclick = next;
$('previous').onclick = previous;
$('dice').onclick = rollDice;

$('repeat').onclick = () => {
  repeatMode = repeatMode === 'one' ? 'off' : 'one';
  localStorage.setItem('needledrop_repeat', repeatMode);
  if (isMobileOrTablet()) $('disc').classList.add('css-spin');
  applySavedSettings();
  clearStandby();
};

$('mute').onclick = () => {
  muted = !muted;
  localStorage.setItem('needledrop_muted', muted ? '1' : '0');
  applySavedSettings();
};

function setVolume(value) {
  volume = Math.max(0, Math.min(1, Math.round(Number(value) * 50) / 50));
  muted = volume === 0;
  localStorage.setItem('needledrop_vol', String(volume));
  localStorage.setItem('needledrop_muted', muted ? '1' : '0');
  applySavedSettings();
}

$('volume').oninput = () => setVolume($('volume').value);

const volumeSlider = $('volume-slider');
const VOLUME_THUMB = 18;
let volumePointer = null;

function volumeAt(event) {
  const rect = $('volume').getBoundingClientRect();
  const usable = Math.max(1, rect.width - VOLUME_THUMB);
  return (event.clientX - rect.left - VOLUME_THUMB / 2) / usable;
}

function endVolumeDrag(event) {
  if (event.pointerId !== volumePointer) return;
  volumePointer = null;
  volumeSlider.classList.remove('is-dragging');
}

volumeSlider.addEventListener('pointerdown', event => {
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  event.preventDefault();
  volumePointer = event.pointerId;
  volumeSlider.classList.add('is-dragging');
  try { volumeSlider.setPointerCapture(event.pointerId); } catch {}
  setVolume(volumeAt(event));
});
volumeSlider.addEventListener('pointermove', event => {
  if (event.pointerId === volumePointer) setVolume(volumeAt(event));
});
volumeSlider.addEventListener('pointerup', endVolumeDrag);
volumeSlider.addEventListener('pointercancel', endVolumeDrag);

$('drawer-btn').onclick = () => setDrawerOpen(!$('drawer').classList.contains('is-open'));
$('drawer-backdrop').onclick = () => setDrawerOpen(false);
$('drawer-close').onclick = () => setDrawerOpen(false);
$('drawer-back').onclick = () => {
  selectedRelease = null;
  listMotion = 'pop';
  renderDrawer();
};
let searchFrame = 0;
$('search-input').oninput = () => {
  cancelAnimationFrame(searchFrame);
  searchFrame = requestAnimationFrame(() => renderDrawer());
};
const tabButtons = [...document.querySelectorAll('.tab-btn')];
tabButtons.forEach((btn, tabIndex) => {
  btn.onclick = () => {
    const changed = currentTab !== btn.dataset.tab || selectedRelease !== null || $('search-input').value !== '';
    currentTab = btn.dataset.tab;
    selectedRelease = null;
    $('search-input').value = '';
    $('tabs').style.setProperty('--i', String(tabIndex));
    tabButtons.forEach(b => {
      const active = b === btn;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-selected', String(active));
    });
    if (changed) listMotion = 'fade';
    renderDrawer();
  };
});

document.addEventListener('keydown', event => {
  const tag = document.activeElement?.tagName;
  if (event.key === 'Escape' && $('drawer').classList.contains('is-open')) {
    event.preventDefault();
    setDrawerOpen(false);
    return;
  }
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.key === ' ') {
    event.preventDefault();
    if (!$('play').disabled) audio.paused ? play() : pausePlayback();
  } else if (event.key === 'ArrowRight') {
    event.preventDefault();
    if (event.shiftKey) next();
    else if (Number.isFinite(audio.duration)) audio.currentTime = Math.min(audio.duration, audio.currentTime + 10);
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault();
    if (event.shiftKey) previous();
    else if (Number.isFinite(audio.duration)) audio.currentTime = Math.max(0, audio.currentTime - 10);
  } else if (event.key.toLowerCase() === 'n') {
    next();
  } else if (event.key.toLowerCase() === 'p') {
    previous();
  } else if (event.key.toLowerCase() === 'm') {
    $('mute').click();
  } else if (event.key === '/') {
    event.preventDefault();
    setDrawerOpen(true);
    setTimeout(() => $('search-input').focus(), 40);
  }
});

/* ---------- Audio events ---------- */
audio.dataset.active = 'true';
for (const element of [audio, standby]) {
  element.onplay = () => {
    if (element !== audio) return;
    hasPlayed = true;
    if (!isSwapping) $('visual').classList.add('is-playing');
    updateControls();
  };
  element.onplaying = () => {
    if (element !== audio) return;
    clearBuffering();
    retryCount = 0; // it plays again: a later drop gets fresh reconnect attempts
    if (!isSwapping) setPlayingVisuals(true);
    if (isDemo && selectStartedAt) {
      const elapsed = Math.max(1, Math.round(performance.now() - selectStartedAt));
      const fromCache = (element.getAttribute('src') || '').startsWith('blob:');
      setDemoNote(fromCache
        ? `Instant playback from device cache (${elapsed} ms)`
        : `Streaming full-quality audio (${elapsed} ms) · pre-caching next`, 3600);
      selectStartedAt = 0;
    } else if (!isDemo) {
      $('status').textContent = '';
    }
    updatePositionState();
    updateControls();
    watchForStall();
    prepareNext();
    // Going back should be instant too, if the previous song is already on this device.
    if (tracks[index - 1] && audioLru.includes(tracks[index - 1].id)) warmTrack(tracks[index - 1], false);
  };
  element.onpause = () => {
    if (element !== audio) return;
    if (element.paused) {
      clearWatchdog();
      clearTimeout(bufferingTimer);
      updatePositionState();
      if (!needsRetry && ['Buffering…', 'Reconnecting…'].includes($('status').textContent)) {
        $('status').textContent = '';
      }
    }
    setPlayingVisuals(false);
    updateControls();
  };
  element.onwaiting = () => {
    if (element !== audio || element.paused) return;
    showBufferingSoon();
    // A standby that is streaming the next song competes for the connection, so drop it while we wait.
    // A standby holding a saved song (blob:) uses no network: keep it ready.
    if (element.readyState < 2 && !(standby.getAttribute('src') || '').startsWith('blob:')) clearStandby();
    // Same for a background download while this song streams; and download nothing else until it has
    // fully arrived (the line is slow right now).
    if (!(element.getAttribute('src') || '').startsWith('blob:')) {
      stopBackgroundDownload();
      if (element.currentTime > 0.5) slowLineGeneration = generation;
    }
    watchForStall();
  };
  element.onended = () => {
    if (element !== audio) return;
    if (repeatMode === 'one') {
      audio.currentTime = 0;
      play();
    } else {
      next();
    }
  };
  element.onloadedmetadata = () => { if (element === audio) { updateMetadata(); updatePositionState(); } };
  element.onseeked = () => { if (element === audio) updatePositionState(); };
  element.ontimeupdate = () => {
    if (element !== audio || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
    const pct = (audio.currentTime / audio.duration) * 100;
    if (!isSeeking) {
      $('seek').value = String(pct);
      $('elapsed').textContent = time(audio.currentTime);
      let bufPct;
      if (audio.buffered.length) {
        bufPct = (audio.buffered.end(audio.buffered.length - 1) / audio.duration) * 100;
      }
      setProgressUI(pct, bufPct);
    }
    if (audio.readyState >= 3 && !audio.seeking) clearWatchdog();
    if (!audio.paused && audio.readyState >= 3) prepareNext();
  };
  element.onprogress = () => {
    if (element !== audio) return;
    lastDataAt = performance.now();
    if (!Number.isFinite(audio.duration) || audio.duration <= 0 || !audio.buffered.length) return;
    const bufPct = (audio.buffered.end(audio.buffered.length - 1) / audio.duration) * 100;
    setProgressUI(Number($('seek').value), bufPct);
  };
  element.onerror = () => {
    if (element !== audio || !element.error) return;
    const track = tracks[index];
    if (track && (element.getAttribute('src') || '').startsWith('blob:')) {
      // The copy on this device failed: drop it and play the same full-quality file from the server.
      forgetDeviceCopy(track);
      if (element.currentTime > 0) resumeAt = element.currentTime;
      element.preload = playRequested ? 'auto' : 'metadata';
      element.src = streamUrl(track);
      if (playRequested) play();
      return;
    }
    setPlayingVisuals(false);
    if (audio.paused) {
      needsRetry = true;
      $('status').textContent = 'Could not load this song. Tap Play to retry.';
      updateControls();
    } else recoverPlayback();
  };
}

/* ---------- Scrubber ---------- */
const seek = $('seek');
const progressWrap = $('progress-wrap');
let scrubPointer = null;

function scrubTo(pct) {
  if (!Number.isFinite(audio.duration)) return;
  seek.value = String(pct);
  setProgressUI(pct);
  $('elapsed').textContent = time((pct * audio.duration) / 100);
}

function commitSeek() {
  isSeeking = false;
  if (!seek.disabled && Number.isFinite(audio.duration)) {
    audio.currentTime = (Number(seek.value) * audio.duration) / 100;
  }
}

function pointerPct(event) {
  const rect = progressWrap.getBoundingClientRect();
  return Math.max(0, Math.min(100, ((event.clientX - rect.left) / rect.width) * 100));
}

function endScrub(event, apply) {
  if (event.pointerId !== scrubPointer) return;
  scrubPointer = null;
  progressWrap.classList.remove('is-scrubbing');
  if (apply) commitSeek();
  else isSeeking = false;
}

progressWrap.addEventListener('pointerdown', event => {
  if (seek.disabled || !Number.isFinite(audio.duration)) return;
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  event.preventDefault();
  scrubPointer = event.pointerId;
  isSeeking = true;
  progressWrap.classList.add('is-scrubbing');
  try { progressWrap.setPointerCapture(event.pointerId); } catch {}
  scrubTo(pointerPct(event));
});
progressWrap.addEventListener('pointermove', event => {
  if (event.pointerId === scrubPointer) scrubTo(pointerPct(event));
});
progressWrap.addEventListener('pointerup', event => endScrub(event, true));
progressWrap.addEventListener('pointercancel', event => endScrub(event, false));

seek.oninput = () => {
  if (!Number.isFinite(audio.duration)) return;
  const pct = Number(seek.value);
  setProgressUI(pct);
  $('elapsed').textContent = time((pct * audio.duration) / 100);
};
seek.onchange = commitSeek;

// Progress bar on the lock screen / Windows media flyout (they move it along by themselves while playing).
function updatePositionState() {
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.playbackState = audio.paused ? 'paused' : 'playing';
  const duration = audio.duration;
  if (typeof navigator.mediaSession.setPositionState !== 'function' || !Number.isFinite(duration) || duration <= 0) return;
  try {
    navigator.mediaSession.setPositionState({
      duration,
      playbackRate: audio.playbackRate || 1,
      position: Math.min(Math.max(0, audio.currentTime || 0), duration)
    });
  } catch {}
}

if ('mediaSession' in navigator) {
  const seekBy = seconds => {
    if (!Number.isFinite(audio.duration)) return;
    audio.currentTime = Math.min(audio.duration, Math.max(0, audio.currentTime + seconds));
    updatePositionState();
  };
  const actions = {
    play: () => play(),
    pause: pausePlayback,
    nexttrack: next,
    previoustrack: previous,
    seekbackward: details => seekBy(-(details?.seekOffset || 10)),
    seekforward: details => seekBy(details?.seekOffset || 10),
    seekto: details => {
      if (Number.isFinite(audio.duration) && Number.isFinite(details.seekTime)) {
        audio.currentTime = details.seekTime;
        updatePositionState();
      }
    }
  };
  for (const [action, handler] of Object.entries(actions)) {
    try { navigator.mediaSession.setActionHandler(action, handler); } catch {}
  }
}

let hasPlayed = false;
let userInteracted = false;
document.addEventListener('pointerdown', () => { userInteracted = true; }, {once: true, capture: true, passive: true});

function setupServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.addEventListener('message', event => {
    const type = event.data?.type;
    if (type === 'auth') {
      // The page came from the offline copy but the sign-in has expired.
      location.replace('/__login');
    } else if (type === 'shell-updated' && !hasPlayed && !userInteracted && audio.paused) {
      // New songs or a new app version: swap it in only if the visitor has not started using the page.
      location.reload();
    }
  });
  navigator.serviceWorker.startMessages?.();
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

const whenIdle = fn => (window.requestIdleCallback ? requestIdleCallback(fn, {timeout: 5000}) : setTimeout(fn, 2500));

async function load() {
  applySavedSettings();
  setupServiceWorker();
  try {
    const embedded = $('startup-pool');
    let data;
    if (embedded) {
      data = JSON.parse(embedded.textContent);
    } else {
      const response = await fetch('api/pool');
      if (!response.ok) throw new Error('Music is temporarily unavailable.');
      data = await response.json();
    }
    allPool = data.tracks || [];
    if (!allPool.length) throw new Error('No songs yet: add music to the music folder and run npm run build.');
    renderArtistSwitches();
    pool = getActivePool();
    if (!pool.length) {
      audio.removeAttribute('src');
      audio.load();
      $('title').textContent = 'No artist selected';
      $('subtitle').textContent = NO_ARTIST_HINT;
      $('status').textContent = 'Switch on an artist above to play.';
      updateControls();
      return;
    }
    // Never autoplay on launch: show a random song and wait for Play.
    audio.autoplay = false;
    buildQueue(pool, null, 0, false);
    if (isDemo) setDemoNote('CC0 Public Domain Demo · Press Play to test zero-buffer pre-caching', 0);
    whenIdle(() => trimAudioCache());
  } catch (error) {
    $('title').textContent = 'Unable to load music';
    $('status').textContent = error.message;
  }
}
load();
