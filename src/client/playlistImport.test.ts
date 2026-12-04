import { describe, expect, it } from 'vitest';
import type { PlaylistFile } from '../shared/contracts';
import { importRequests, initialChoice, mergeResults } from './playlistImport';

const track = (id: string) => ({ provider: 'youtube', providerMediaId: id, title: `Track ${id}` });
const tracks = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => track(`${prefix}${index}`));

function file(playlists: Array<{ name: string; count: number; unavailable?: string[] }>): PlaylistFile {
  return {
    source: 'youtube-music',
    kind: 'playlists',
    playlists: playlists.map(({ name, count, unavailable = [] }) => ({
      name,
      tracks: tracks(name, count),
      unavailable: unavailable.map((title) => ({ title })),
    })),
  };
}

const sizes = (requests: ReturnType<typeof importRequests>) =>
  requests.map((request) => request.playlists.map((playlist) => `${playlist.name}:${playlist.tracks.length}`));

describe('importRequests', () => {
  it('fits small playlists into one request', () => {
    const exported = file([{ name: 'A', count: 3 }, { name: 'B', count: 2 }]);
    expect(sizes(importRequests(exported, new Set([0, 1]), 10))).toEqual([['A:3', 'B:2']]);
  });

  it('splits a playlist across requests under its own name, in order', () => {
    const exported = file([{ name: 'A', count: 4 }, { name: 'B', count: 7 }]);
    const requests = importRequests(exported, new Set([0, 1]), 5);
    expect(sizes(requests)).toEqual([['A:4', 'B:1'], ['B:5'], ['B:1']]);
    expect(requests.flatMap((request) => request.playlists.flatMap((playlist) => playlist.tracks))).toEqual([
      ...exported.playlists[0].tracks,
      ...exported.playlists[1].tracks,
    ]);
    expect(requests.every((request) => request.source === 'youtube-music')).toBe(true);
  });

  it('sends only the chosen playlists, empty ones included', () => {
    const exported = file([{ name: 'A', count: 2 }, { name: 'B', count: 0 }, { name: 'C', count: 1 }]);
    expect(sizes(importRequests(exported, new Set([1, 2]), 5))).toEqual([['B:0', 'C:1']]);
  });

  it('starts a new request when one names as many playlists as it may', () => {
    const exported = file([{ name: 'A', count: 1 }, { name: 'B', count: 1 }, { name: 'C', count: 1 }]);
    expect(sizes(importRequests(exported, new Set([0, 1, 2]), 10, 2))).toEqual([['A:1', 'B:1'], ['C:1']]);
  });

  it('sends a long name as a playlist name', () => {
    const exported = file([{ name: `${'Artist, '.repeat(40)}Mix`, count: 1 }]);
    const [request] = importRequests(exported, new Set([0]));
    expect(request.playlists[0].name).toBe('Artist, '.repeat(10).trim());
  });

  it('sends nothing when nothing is chosen', () => {
    expect(importRequests(file([{ name: 'A', count: 2 }]), new Set())).toEqual([]);
  });
});

describe('mergeResults', () => {
  it('adds up a playlist sent in parts and reports what the export left behind', () => {
    const exported = file([{ name: 'Driving', count: 3, unavailable: ['My own upload'] }]);
    const merged = mergeResults(exported, new Set([0]), [
      { playlists: [{ name: 'Driving', created: true, attempted: 2, saved: 2, duplicates: 0, skipped: [] }] },
      {
        playlists: [
          {
            name: 'Driving',
            created: false,
            attempted: 1,
            saved: 0,
            duplicates: 0,
            skipped: [{ title: 'Gone', reason: 'That YouTube video is unavailable.' }],
          },
        ],
      },
    ]);
    expect(merged).toEqual([
      {
        name: 'Driving',
        created: true,
        attempted: 4,
        saved: 2,
        duplicates: 0,
        skipped: [
          { title: 'Gone', reason: 'That YouTube video is unavailable.' },
          { title: 'My own upload', reason: 'No YouTube video: removed, or one of your own uploads.' },
        ],
      },
    ]);
  });
});

describe('initialChoice', () => {
  it('leaves YouTube Mixes unticked and ticks everything else', () => {
    const exported: PlaylistFile = {
      source: 'youtube-music',
      kind: 'playlists',
      playlists: [
        { id: 'LM', name: 'Liked Music', tracks: [], unavailable: [] },
        { id: 'RDAT123', name: 'Some artists Mix', tracks: [], unavailable: [] },
        { id: 'PL123', name: 'Mine', tracks: [], unavailable: [] },
      ],
    };
    expect([...initialChoice(exported)]).toEqual([0, 2]);
    expect([...initialChoice({ ...exported, source: 'queup' })]).toEqual([0, 1, 2]);
  });
});
