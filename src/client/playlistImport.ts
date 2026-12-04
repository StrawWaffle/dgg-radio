import {
  MAX_IMPORT_PLAYLISTS,
  MAX_IMPORT_TRACKS,
  type PlaylistFile,
  type PlaylistImport,
  type PlaylistImportResult,
} from '../shared/contracts';

/**
 * The chosen playlists of an exported file as import requests, each within
 * what one request may hold. A playlist too big for what is left of a request
 * is split, and its parts keep its name, so the server adds each part to the
 * playlist the first one created. Playlists stay in the file's order.
 */
export function importRequests(
  file: PlaylistFile,
  chosen: ReadonlySet<number>,
  maxTracks = MAX_IMPORT_TRACKS,
  maxPlaylists = MAX_IMPORT_PLAYLISTS,
): PlaylistImport[] {
  const requests: PlaylistImport[] = [];
  let current: PlaylistImport | null = null;
  let room = 0;
  const open = () => {
    current = { source: file.source, playlists: [] };
    requests.push(current);
    room = maxTracks;
    return current;
  };

  file.playlists.forEach((playlist, index) => {
    if (!chosen.has(index)) return;
    let offset = 0;
    do {
      let request: PlaylistImport = current ?? open();
      if (request.playlists.length >= maxPlaylists || (room === 0 && playlist.tracks.length > offset)) {
        request = open();
      }
      const part = playlist.tracks.slice(offset, offset + room);
      request.playlists.push({ name: playlistName(playlist.name), tracks: part });
      offset += part.length;
      room -= part.length;
    } while (offset < playlist.tracks.length);
  });
  return requests;
}

/** A name as the library keeps it: playlist names are at most 80 characters. */
export function playlistName(name: string): string {
  return name.slice(0, 80).trim();
}

/**
 * A YouTube Mix saved to the library: a radio YouTube keeps generating from
 * a few artists, hundreds of tracks long, rather than a list someone made.
 * Its id starts RD, where a made playlist's starts PL (or LM for Liked Music).
 */
export function isMix(file: PlaylistFile, playlist: PlaylistFile['playlists'][number]): boolean {
  return file.source === 'youtube-music' && Boolean(playlist.id?.startsWith('RD'));
}

/** Which playlists start ticked: all but the mixes, which the listener can still tick. */
export function initialChoice(file: PlaylistFile): Set<number> {
  return new Set(
    file.playlists.flatMap((playlist, index) => (isMix(file, playlist) ? [] : [index])),
  );
}

type Outcome = PlaylistImportResult['playlists'][number];

/**
 * The answers to every request of one import, one line per playlist however
 * many parts it came in, with what the export itself could not carry across
 * reported alongside what the server skipped.
 */
export function mergeResults(
  file: PlaylistFile,
  chosen: ReadonlySet<number>,
  results: PlaylistImportResult[],
): Outcome[] {
  const merged = new Map<string, Outcome>();
  for (const result of results) {
    for (const entry of result.playlists) {
      const key = entry.name.toLowerCase();
      const known = merged.get(key);
      if (!known) {
        merged.set(key, { ...entry, skipped: [...entry.skipped] });
        continue;
      }
      known.created ||= entry.created;
      known.attempted += entry.attempted;
      known.saved += entry.saved;
      known.duplicates += entry.duplicates;
      known.skipped.push(...entry.skipped);
    }
  }

  file.playlists.forEach((playlist, index) => {
    if (!chosen.has(index) || playlist.unavailable.length === 0) return;
    const entry = merged.get(playlistName(playlist.name).toLowerCase());
    if (!entry) return;
    entry.attempted += playlist.unavailable.length;
    entry.skipped.push(
      ...playlist.unavailable.map(({ title }) => ({
        title,
        reason: UNAVAILABLE_REASON[file.source],
      })),
    );
  });
  return [...merged.values()];
}

const UNAVAILABLE_REASON: Record<PlaylistFile['source'], string> = {
  'youtube-music': 'No YouTube video: removed, or one of your own uploads.',
  queup: 'No longer on QueUp.',
};
