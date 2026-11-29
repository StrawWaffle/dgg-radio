const { resolveTrack, forceNewClientId, searchTracks, youtubeSearch } = vi.hoisted(() => ({
  resolveTrack: vi.fn(),
  forceNewClientId: vi.fn(),
  searchTracks: vi.fn(),
  youtubeSearch: vi.fn(),
}));

vi.mock('@distube/ytsr', () => ({ default: youtubeSearch }));

vi.mock('soundcloud.ts', () => {
  class Soundcloud {
    resolve = { get: resolveTrack };
    api = { getClientId: forceNewClientId };
    tracks = { search: searchTracks };
  }
  return { Soundcloud, default: Soundcloud };
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  inspectMedia,
  inspectYouTubeVideos,
  isYouTubeAvailableInTargetCountry,
  lookupMedia,
  parseMediaUrl,
  parsePlaylistUrl,
  searchMedia,
  searchYouTube,
  soundCloudQuality,
  withYouTubeDefinitions,
  YOUTUBE_QUALITY,
} from './media';
import type { SearchResult } from '../shared/contracts';

describe('parseMediaUrl', () => {
  it.each([
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://youtu.be/dQw4w9WgXcQ?t=10',
    'https://www.youtube.com/shorts/dQw4w9WgXcQ',
  ])('extracts a YouTube video ID from %s', (url) => {
    expect(parseMediaUrl(url)).toMatchObject({
      provider: 'youtube',
      providerMediaId: 'dQw4w9WgXcQ',
    });
  });

  it('accepts a direct SoundCloud track-shaped URL for server resolution', () => {
    expect(parseMediaUrl('https://soundcloud.com/artist/track')).toMatchObject({
      provider: 'soundcloud',
      providerMediaId: null,
    });
  });

  it('rejects unsupported sites', () => {
    expect(() => parseMediaUrl('https://example.com/song')).toThrow('Only YouTube and SoundCloud');
  });
});

describe('parsePlaylistUrl', () => {
  it.each([
    ['https://www.youtube.com/playlist?list=PL123', 'PL123'],
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL456', 'PL456'],
  ])('takes the list id out of %s', (url, id) => {
    expect(parsePlaylistUrl(url)).toEqual({ provider: 'youtube', id });
  });

  it('keeps a SoundCloud set as its own URL', () => {
    expect(parsePlaylistUrl('https://soundcloud.com/artist/sets/a-set#play')).toEqual({
      provider: 'soundcloud',
      id: 'https://soundcloud.com/artist/sets/a-set',
    });
  });

  it('rejects a track link that carries no playlist', () => {
    expect(() => parsePlaylistUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toThrow(
      'no playlist',
    );
    expect(() => parsePlaylistUrl('https://soundcloud.com/artist/a-track')).toThrow(
      'Link to a SoundCloud set',
    );
  });
});

describe('isYouTubeAvailableInTargetCountry', () => {
  it('allows a video without regional restrictions', () => {
    expect(isYouTubeAvailableInTargetCountry(null, 'AE')).toBe(true);
  });

  it('rejects a video blocked in the UAE', () => {
    expect(isYouTubeAvailableInTargetCountry({ blocked: ['AE', 'DE'] }, 'AE')).toBe(false);
  });

  it('rejects a video whose allow-list omits the UAE', () => {
    expect(isYouTubeAvailableInTargetCountry({ allowed: ['US', 'CA'] }, 'AE')).toBe(false);
  });

  it('allows a video whose allow-list contains the UAE', () => {
    expect(isYouTubeAvailableInTargetCountry({ allowed: ['US', 'ae'] }, 'AE')).toBe(true);
  });
});

describe('YouTube search', () => {
  const video = (overrides: Record<string, unknown> = {}) => ({
    type: 'video',
    id: 'dQw4w9WgXcQ',
    name: 'Never Gonna Give You Up',
    url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    thumbnail: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
    thumbnails: [],
    isUpcoming: false,
    upcoming: null,
    isLive: false,
    badges: [],
    views: 1,
    duration: '3:32',
    author: {
      name: 'Rick Astley',
      channelID: 'UCuAXFkgsw1L7xaCfnd5JJOw',
      url: 'https://www.youtube.com/channel/UCuAXFkgsw1L7xaCfnd5JJOw',
      bestAvatar: { url: null, width: 0, height: 0 },
      avatars: [],
      ownerBadges: [],
      verified: true,
    },
    ...overrides,
  });

  beforeEach(() => {
    youtubeSearch.mockReset();
    searchTracks.mockReset();
  });

  it('loads the installed search package as a callable function', async () => {
    const actual = await vi.importActual<typeof import('@distube/ytsr')>('@distube/ytsr');
    expect(typeof (actual as unknown as { default: unknown }).default).toBe('function');
  });

  it('maps videos and drops live, upcoming, and durationless results', async () => {
    youtubeSearch.mockResolvedValue({
      query: 'rick astley',
      results: 4,
      items: [
        video(),
        video({ id: 'liveVideo01', isLive: true }),
        video({ id: 'upcoming001', isUpcoming: true }),
        video({ id: 'noDuration1', duration: '' }),
      ],
    });

    await expect(searchYouTube('rick astley', 5)).resolves.toEqual([
      {
        provider: 'youtube',
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        title: 'Never Gonna Give You Up',
        artist: 'Rick Astley',
        durationSeconds: 212,
        thumbnailUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
        quality: null,
      },
    ]);
    expect(youtubeSearch).toHaveBeenCalledWith(
      'rick astley',
      expect.objectContaining({ type: 'video', limit: 5 }),
    );
  });

  it('interleaves providers and keeps SoundCloud results when YouTube search fails', async () => {
    const soundCloudTrack = {
      kind: 'track',
      id: 123,
      title: 'A SoundCloud Track',
      duration: 90_000,
      permalink_url: 'https://soundcloud.com/artist/a-track',
      artwork_url: null,
      user: { id: 456, username: 'Artist' },
    };
    youtubeSearch.mockResolvedValue({ query: 'track', results: 1, items: [video()] });
    searchTracks.mockResolvedValue({ collection: [soundCloudTrack] });

    await expect(searchMedia('track', 15)).resolves.toMatchObject({
      results: [{ provider: 'youtube' }, { provider: 'soundcloud' }],
      youtube: 'ok',
    });

    youtubeSearch.mockRejectedValueOnce(new Error('YouTube changed its response'));
    await expect(searchMedia('track', 15)).resolves.toEqual({
      results: [
        {
          provider: 'soundcloud',
          url: soundCloudTrack.permalink_url,
          title: soundCloudTrack.title,
          artist: soundCloudTrack.user.username,
          durationSeconds: 90,
          thumbnailUrl: null,
          quality: null,
        },
      ],
      youtube: 'failed',
    });
  });

  it('asks only the chosen provider for a full page of its own results', async () => {
    const soundCloudTrack = {
      kind: 'track',
      id: 123,
      title: 'A SoundCloud Track',
      duration: 90_000,
      permalink_url: 'https://soundcloud.com/artist/a-track',
      artwork_url: null,
      user: { id: 456, username: 'Artist' },
    };
    youtubeSearch.mockClear();
    searchTracks.mockClear();
    youtubeSearch.mockResolvedValue({ query: 'track', results: 15, items: Array.from({ length: 15 }, () => video()) });
    searchTracks.mockResolvedValue({ collection: Array.from({ length: 15 }, () => soundCloudTrack) });

    const youtubeOnly = await searchMedia('track', 15, 'youtube');
    expect(youtubeOnly.results).toHaveLength(15);
    expect(youtubeOnly.results.every((result) => result.provider === 'youtube')).toBe(true);
    expect(youtubeOnly.youtube).toBe('ok');
    expect(searchTracks).not.toHaveBeenCalled();

    const soundCloudOnly = await searchMedia('track', 15, 'soundcloud');
    expect(soundCloudOnly.results).toHaveLength(15);
    expect(soundCloudOnly.results.every((result) => result.provider === 'soundcloud')).toBe(true);
    expect(youtubeSearch).toHaveBeenCalledOnce();

    // YouTube on its own still says when it failed.
    youtubeSearch.mockRejectedValueOnce(new Error('down'));
    await expect(searchMedia('track', 15, 'youtube')).resolves.toEqual({ results: [], youtube: 'failed' });
    searchTracks.mockRejectedValueOnce(new Error('down'));
    await expect(searchMedia('track', 15, 'soundcloud')).rejects.toMatchObject({ code: 'SEARCH_FAILED' });
  });

  it('says when YouTube answered with no videos, as it does behind its age check', async () => {
    youtubeSearch.mockResolvedValue({ query: 'explicit words', results: 0, items: [] });
    searchTracks.mockResolvedValue({ collection: [] });
    await expect(searchMedia('explicit words', 15)).resolves.toEqual({ results: [], youtube: 'empty' });
  });
});

describe('lookupMedia against SoundCloud', () => {
  const credentials = { youtubeApiKey: 'unused' };
  const trackUrl = 'https://soundcloud.com/artist/a-track';

  const resolved = {
    kind: 'track',
    id: 2343609734,
    title: 'A Track',
    duration: 210_400,
    permalink_url: trackUrl,
    artwork_url: 'https://i1.sndcdn.com/artwork.png',
    streamable: true,
    policy: 'MONETIZE',
    user: { id: 987654, username: 'Artist' },
  };

  const run = () => lookupMedia(trackUrl, credentials, 'AE');

  beforeEach(() => {
    resolveTrack.mockReset();
    forceNewClientId.mockReset();
  });

  // The package sets both `export default` and `module.exports.default`, so a
  // default import lands on a wrapper object rather than the class. Mocked tests
  // cannot see that; this checks the real module.
  it('exports a constructor that is actually usable', async () => {
    const actual = await vi.importActual<typeof import('soundcloud.ts')>('soundcloud.ts');
    const client = new actual.Soundcloud();
    expect(typeof client.resolve.get).toBe('function');
    expect(typeof client.api.getClientId).toBe('function');
  });

  it('maps a resolved track onto the station media shape', async () => {
    resolveTrack.mockResolvedValue(resolved);

    await expect(run()).resolves.toEqual({
      provider: 'soundcloud',
      providerMediaId: '2343609734',
      providerArtistId: '987654',
      canonicalUrl: trackUrl,
      title: 'A Track',
      artist: 'Artist',
      durationSeconds: 211,
      thumbnailUrl: 'https://i1.sndcdn.com/artwork.png',
    });
    expect(resolveTrack).toHaveBeenCalledWith(trackUrl, true);
  });

  it('forces a new client id and retries once when the cached one is stale', async () => {
    resolveTrack.mockRejectedValueOnce(new Error('Status code 401')).mockResolvedValueOnce(resolved);

    await expect(run()).resolves.toMatchObject({ providerMediaId: '2343609734' });
    expect(forceNewClientId).toHaveBeenCalledWith(true);
    expect(resolveTrack).toHaveBeenCalledTimes(2);
  });

  it('gives up if the track is still unreachable after a new client id', async () => {
    resolveTrack.mockRejectedValue(new Error('Status code 401'));

    await expect(run()).rejects.toMatchObject({ code: 'SOUNDCLOUD_LOOKUP_FAILED', status: 502 });
    expect(forceNewClientId).toHaveBeenCalledTimes(1);
  });

  it('reports an unavailable track on a 404', async () => {
    resolveTrack.mockRejectedValue(new Error('Status code 404'));
    await expect(run()).rejects.toMatchObject({ code: 'SOUNDCLOUD_NOT_FOUND' });
    expect(forceNewClientId).not.toHaveBeenCalled();
  });

  it('rejects a URL that resolves to something other than a track', async () => {
    resolveTrack.mockResolvedValue({ ...resolved, kind: 'playlist' });
    await expect(run()).rejects.toMatchObject({ code: 'SOUNDCLOUD_TRACK_REQUIRED' });
  });

  it.each([
    ['not streamable', { streamable: false }],
    ['blocked by policy', { policy: 'BLOCK' }],
  ])('rejects a track that is %s', async (_label, override) => {
    resolveTrack.mockResolvedValue({ ...resolved, ...override });
    await expect(run()).rejects.toMatchObject({ code: 'SOUNDCLOUD_NOT_STREAMABLE' });
  });

  // The personal library keeps a track the station cannot play, so the same answer
  // has to arrive as a description rather than a failure.
  it('still describes an unplayable track when only inspecting it', async () => {
    resolveTrack.mockResolvedValue({ ...resolved, streamable: false });

    const inspected = await inspectMedia(trackUrl, credentials);

    expect(inspected.metadata.title).toBe('A Track');
    expect(inspected.playbackIssue).toMatchObject({ code: 'SOUNDCLOUD_NOT_STREAMABLE' });
  });
});

describe('inspectYouTubeVideos', () => {
  const credentials = { youtubeApiKey: 'test-key' };

  const item = (id: string, overrides: Record<string, unknown> = {}) => ({
    id,
    snippet: {
      title: `Track ${id}`,
      channelId: `channel-${id}`,
      channelTitle: 'A Channel',
      thumbnails: { high: { url: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` } },
      liveBroadcastContent: 'none',
    },
    contentDetails: { duration: 'PT3M32S' },
    status: { embeddable: true },
    ...overrides,
  });

  const fetcherFor = (items: unknown[]) => {
    const calls: URL[] = [];
    const fetcher = (async (input: URL) => {
      calls.push(input);
      const asked = new Set((input.searchParams.get('id') ?? '').split(','));
      return {
        ok: true,
        json: async () => ({
          items: items.filter((entry) => asked.has((entry as { id: string }).id)),
        }),
      } as Response;
    }) as unknown as typeof fetch;
    return { fetcher, calls };
  };

  it('asks about fifty videos in one call, which is what one unit of quota buys', async () => {
    const ids = Array.from({ length: 50 }, (_, index) => `video${index.toString().padStart(6, '0')}`);
    const { fetcher, calls } = fetcherFor(ids.map((id) => item(id)));

    const answers = await inspectYouTubeVideos(ids, credentials, fetcher);

    expect(calls).toHaveLength(1);
    expect(answers.size).toBe(50);
    expect(answers.get(ids[0]!)).toMatchObject({
      metadata: { providerMediaId: ids[0], durationSeconds: 212, artist: 'A Channel' },
    });
  });

  it('splits past fifty rather than asking for more than YouTube answers', async () => {
    const ids = Array.from({ length: 51 }, (_, index) => `video${index.toString().padStart(6, '0')}`);
    const { fetcher, calls } = fetcherFor(ids.map((id) => item(id)));

    await inspectYouTubeVideos(ids, credentials, fetcher);

    expect(calls).toHaveLength(2);
    expect(calls[1]!.searchParams.get('id')).toBe(ids[50]);
  });

  it('answers per id, so one missing video does not lose the rest', async () => {
    const { fetcher } = fetcherFor([item('goodVideo01')]);

    const answers = await inspectYouTubeVideos(['goodVideo01', 'goneVideo01'], credentials, fetcher);

    expect(answers.get('goodVideo01')).toMatchObject({ metadata: { providerMediaId: 'goodVideo01' } });
    expect(answers.get('goneVideo01')).toMatchObject({ code: 'YOUTUBE_NOT_FOUND' });
  });

  it('keeps a video the station cannot play, with the reason it cannot', async () => {
    const { fetcher } = fetcherFor([item('blockedVid1', { status: { embeddable: false } })]);

    const answers = await inspectYouTubeVideos(['blockedVid1'], credentials, fetcher);

    expect(answers.get('blockedVid1')).toMatchObject({
      metadata: { providerMediaId: 'blockedVid1' },
      playbackIssue: { code: 'YOUTUBE_NOT_EMBEDDABLE' },
    });
  });
});

describe('search result quality', () => {
  const result = (id: string, quality: SearchResult['quality'] = null): SearchResult => ({
    provider: 'youtube',
    url: `https://www.youtube.com/watch?v=${id}`,
    title: `Video ${id}`,
    artist: 'Made-up Channel',
    durationSeconds: 200,
    thumbnailUrl: null,
    quality,
  });
  const soundCloud: SearchResult = { ...result('x'), provider: 'soundcloud', url: 'https://soundcloud.com/a/b' };
  const answer = (items: { id: string; definition: 'hd' | 'sd' }[]) =>
    vi.fn(async (_url: URL | RequestInfo) =>
      Response.json({ items: items.map(({ id, definition }) => ({ id, contentDetails: { definition } })) }),
    );

  it('marks 4K and 8K from the search page itself', async () => {
    youtubeSearch.mockResolvedValue({
      items: [
        { type: 'video', id: 'aaaaaaaaaaa', name: 'A', thumbnail: '', thumbnails: [], isLive: false, isUpcoming: false, badges: ['4K'], duration: '3:00' },
        { type: 'video', id: 'bbbbbbbbbbb', name: 'B', thumbnail: '', thumbnails: [], isLive: false, isUpcoming: false, badges: ['8K', 'CC'], duration: '3:00' },
        { type: 'video', id: 'ccccccccccc', name: 'C', thumbnail: '', thumbnails: [], isLive: false, isUpcoming: false, badges: [], duration: '3:00' },
      ],
    });
    const found = await searchYouTube('q', 5);
    expect(found.map((entry) => entry.quality?.label ?? null)).toEqual(['4K', '8K', null]);
  });

  it('asks videos.list once for every unmarked YouTube result, for one unit', async () => {
    const fetcher = answer([
      { id: 'aaaaaaaaaaa', definition: 'sd' },
      { id: 'bbbbbbbbbbb', definition: 'hd' },
    ]);
    const { results, youtubeUnits } = await withYouTubeDefinitions(
      [result('aaaaaaaaaaa'), soundCloud, result('bbbbbbbbbbb'), result('ccccccccccc', YOUTUBE_QUALITY.uhd4), result('ddddddddddd')],
      'key',
      fetcher as unknown as typeof fetch,
    );

    expect(fetcher).toHaveBeenCalledOnce();
    const asked = new URL(String(fetcher.mock.calls[0]![0]));
    expect(asked.searchParams.get('part')).toBe('contentDetails');
    expect(asked.searchParams.get('id')).toBe('aaaaaaaaaaa,bbbbbbbbbbb,ddddddddddd');
    expect(youtubeUnits).toBe(1);
    expect(results.map((entry) => entry.quality?.label ?? null)).toEqual(['SD', null, 'HD', '4K', null]);
  });

  it('spends nothing when there is nothing to ask, and leaves results alone when YouTube fails', async () => {
    const fetcher = vi.fn();
    expect(await withYouTubeDefinitions([soundCloud, result('a', YOUTUBE_QUALITY.uhd8)], 'key', fetcher)).toEqual({
      results: [soundCloud, result('a', YOUTUBE_QUALITY.uhd8)],
      youtubeUnits: 0,
    });
    expect(fetcher).not.toHaveBeenCalled();

    const refused = vi.fn(async () => new Response('quota', { status: 403 }));
    const after = await withYouTubeDefinitions([result('aaaaaaaaaaa')], 'key', refused as unknown as typeof fetch);
    expect(after.results[0]!.quality).toBeNull();
    const down = vi.fn(async () => {
      throw new Error('offline');
    });
    expect((await withYouTubeDefinitions([result('aaaaaaaaaaa')], 'key', down as unknown as typeof fetch)).youtubeUnits).toBe(0);
  });

  it("reads SoundCloud's best stream from its presets", () => {
    expect(
      soundCloudQuality([
        { preset: 'aac_160k', quality: 'sq' },
        { preset: 'aac_96k', quality: 'lq' },
        { preset: 'abr_sq', quality: 'sq' },
      ]),
    ).toEqual({ label: '160k', detail: 'Streams at up to 160 kbps' });
    expect(soundCloudQuality([{ preset: 'aac_96k', quality: 'lq' }, { preset: 'abr_sq', quality: 'sq' }])?.label).toBe('96k');
    expect(soundCloudQuality([{ preset: 'aac_256k', quality: 'hq' }])?.label).toBe('HQ');
    expect(soundCloudQuality([{ preset: 'abr_sq' }])).toBeNull();
  });
});
