// Queue state and discography helpers. Artist names come from the catalog (one artist per music folder).
export function shuffle(tracks, random = Math.random) {
  const unique = [...new Map(tracks.map(t => [t.id, t])).values()];
  for (let i = unique.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [unique[i], unique[j]] = [unique[j], unique[i]];
  }
  return unique;
}

export class Queue {
  tracks = [];
  index = -1;
  reset(tracks) {
    this.tracks = shuffle(tracks);
    this.index = this.tracks.length ? 0 : -1;
  }
  get current() {
    return this.tracks[this.index];
  }
  next() {
    if (this.index + 1 >= this.tracks.length) return false;
    this.index++;
    return true;
  }
  previous() {
    if (this.index <= 0) return false;
    this.index--;
    return true;
  }
  select(index) {
    if (index >= 0 && index < this.tracks.length) this.index = index;
  }
}

export function cleanSongTitle(track) {
  return String(track?.title || '').trim() || 'Untitled';
}

export function cleanArtist(track) {
  return String(track?.artist || '').trim() || String(track?.artistName || '').trim() || 'Unknown artist';
}

export function primaryArtistLabel(track) {
  return String(track?.artistName || '').trim() || cleanArtist(track);
}

export function classifyTrack(track) {
  const releaseType = track?.releaseType || 'Single';
  const releaseName = track?.releaseName || 'Single';
  const releaseYear = track?.releaseYear ?? null;
  const order = Number.isFinite(track?.trackOrder) ? track.trackOrder : 999;
  return {releaseName, releaseType, releaseYear, order};
}

export function buildDiscographySections(pool) {
  const grouped = new Map();
  for (const track of pool) {
    const info = classifyTrack(track);
    if (info.releaseType !== 'Album' && info.releaseType !== 'EP') continue;
    const key = `${track.artistKey || 'unknown'}::${info.releaseType}::${info.releaseName}`;
    let bucket = grouped.get(key);
    if (!bucket) {
      bucket = {
        key,
        name: info.releaseName,
        type: info.releaseType,
        year: info.releaseYear || 0,
        artistKey: track.artistKey || '',
        artistLabel: primaryArtistLabel(track),
        tracks: []
      };
      grouped.set(key, bucket);
    }
    bucket.tracks.push({track, order: info.order});
  }

  const albums = [];
  const eps = [];
  for (const bucket of grouped.values()) {
    const ordered = bucket.tracks
      .sort((a, b) => a.order - b.order || cleanSongTitle(a.track).localeCompare(cleanSongTitle(b.track)))
      .map(x => x.track);
    if (!ordered.length) continue;
    const entry = {
      key: bucket.key,
      name: bucket.name,
      type: bucket.type,
      year: bucket.year,
      artistKey: bucket.artistKey,
      artistLabel: bucket.artistLabel,
      tracks: ordered
    };
    if (bucket.type === 'Album') albums.push(entry);
    else eps.push(entry);
  }
  return {albums, eps};
}
