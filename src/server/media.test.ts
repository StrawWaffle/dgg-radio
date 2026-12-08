const { resolveTrack, forceNewClientId, searchTracks } = vi.hoisted(() => ({
  resolveTrack: vi.fn(),
  forceNewClientId: vi.fn(),
  searchTracks: vi.fn(),
}));

vi.mock('soundcloud.ts', () => {
  class Soundcloud {
    resolve = { get: resolveTrack };
    api = { getClientId: forceNewClientId };
    tracks = { search: searchTracks };
  }
  return { Soundcloud, default: Soundcloud };
});

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  inspectMedia,
  inspectYouTubeVideos,
  lookupMedia,
  parseMediaUrl,
  parsePlaylistUrl,
  searchMedia,
  searchYouTube,
  soundCloudQuality,
  withYouTubeDetails,
  YOUTUBE_QUALITY,
} from './media';
import type { SearchResult } from '../shared/contracts';
import { availableInCountry, restrictedAnywhere } from '../shared/regions';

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

describe('availableInCountry', () => {
  it('allows a video without regional restrictions', () => {
    expect(availableInCountry(null, 'AE')).toBe(true);
  });

  it('rejects a video blocked in the UAE', () => {
    expect(availableInCountry({ blocked: ['AE', 'DE'] }, 'AE')).toBe(false);
  });

  it('rejects a video whose allow-list omits the UAE', () => {
    expect(availableInCountry({ allowed: ['US', 'CA'] }, 'AE')).toBe(false);
  });

  it('allows a video whose allow-list contains the UAE', () => {
    expect(availableInCountry({ allowed: ['US', 'ae'] }, 'AE')).toBe(true);
  });

  it('tells a restricted video from one that plays everywhere', () => {
    expect(restrictedAnywhere(null)).toBe(false);
    expect(restrictedAnywhere({})).toBe(false);
    expect(restrictedAnywhere({ blocked: [] })).toBe(false);
    expect(restrictedAnywhere({ blocked: ['DE'] })).toBe(true);
    expect(restrictedAnywhere({ allowed: [] })).toBe(true);
  });
});

describe('YouTube search', () => {
  // YouTube's real InnerTube answer to "porter robinson" (type video), recorded
  // signed out on 1 Dec 2026 with the tracking and session fields taken out.
  const recorded = readFileSync(new URL('./fixtures/youtube-search-porter-robinson.json', import.meta.url), 'utf8');
  const innertube = { mode: 'innertube', apiKey: 'unused' } as const;
  const soundCloudTrack = {
    kind: 'track',
    id: 123,
    title: 'A SoundCloud Track',
    duration: 90_000,
    permalink_url: 'https://soundcloud.com/artist/a-track',
    artwork_url: null,
    user: { id: 456, username: 'Artist' },
  };

  /** Each videoRenderer in the recorded answer, to be changed in place. */
  const renderers = (response: unknown): Record<string, unknown>[] => {
    const found: Record<string, unknown>[] = [];
    const walk = (value: unknown) => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === 'object') {
        for (const [key, inner] of Object.entries(value)) {
          if (key === 'videoRenderer') found.push(inner as Record<string, unknown>);
          walk(inner);
        }
      }
    };
    walk(response);
    return found;
  };

  /**
   * Stands in for YouTube: the search answers `answer`, everything else 404s,
   * which leaves youtubei.js to build its signed-out session locally.
   */
  const stubYouTube = (answer: () => Promise<Response> | Response = () => new Response(recorded)) => {
    const asked: { url: string; body: string }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        const body = typeof init?.body === 'string' ? init.body : input instanceof Request ? await input.clone().text() : '';
        asked.push({ url, body });
        return url.includes('/youtubei/v1/search') ? answer() : new Response('', { status: 404 });
      }),
    );
    return asked;
  };

  beforeEach(() => {
    searchTracks.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('maps a recorded YouTube answer, collaborations and badges included', async () => {
    const asked = stubYouTube();

    const { results, youtubeUnits } = await searchYouTube('porter robinson', 15, innertube);

    expect(youtubeUnits).toBe(0);
    expect(results).toHaveLength(15);
    expect(results[0]).toEqual({
      provider: 'youtube',
      url: 'https://www.youtube.com/watch?v=zkT8FjfBjYI',
      title: 'Porter Robinson Live at EDC Las Vegas 2026 (Official Full Set)',
      // Two channels on one upload: the response that broke @distube/ytsr.
      artist: 'Insomniac and Porter Robinson',
      durationSeconds: 4122,
      thumbnailUrl: expect.stringMatching(/^https:\/\/i\.ytimg\.com\/vi\/zkT8FjfBjYI\//),
      quality: YOUTUBE_QUALITY.uhd4,
      regions: null,
    });
    expect(results[1]).toMatchObject({
      url: 'https://www.youtube.com/watch?v=fzQ6gRAEoy0',
      artist: 'Porter Robinson',
      durationSeconds: 367,
      quality: null,
    });
    const search = asked.find((entry) => entry.url.includes('/youtubei/v1/search'))!;
    expect(JSON.parse(search.body)).toMatchObject({ query: 'porter robinson' });
    // Search needs no JS player, so none is fetched.
    expect(asked.some((entry) => /player|iframe_api|\.js(\?|$)/.test(entry.url))).toBe(false);
  });

  it('drops live, upcoming and durationless videos', async () => {
    const response = JSON.parse(recorded);
    const [live, upcoming, untimed] = renderers(response);
    // A live video has no time overlay and a LIVE badge.
    delete live!.lengthText;
    live!.thumbnailOverlays = [];
    live!.badges = [{ metadataBadgeRenderer: { style: 'BADGE_STYLE_TYPE_LIVE_NOW', label: 'LIVE' } }];
    upcoming!.upcomingEventData = { startTime: String(Math.floor(Date.now() / 1_000) + 86_400) };
    delete untimed!.lengthText;
    untimed!.thumbnailOverlays = [{ thumbnailOverlayTimeStatusRenderer: { text: { simpleText: '' }, style: 'DEFAULT' } }];
    stubYouTube(() => Response.json(response));

    const { results } = await searchYouTube('porter robinson', 50, innertube);

    expect(results.map((result) => result.url)).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/zkT8FjfBjYI|fzQ6gRAEoy0|CzJbz9qSsd0/)]),
    );
    expect(results).toHaveLength(renderers(response).length - 3);
  });

  it('reports a failed search and starts a fresh session for the next one', async () => {
    stubYouTube(() => new Response('', { status: 503 }));
    await expect(searchYouTube('porter robinson', 15, innertube)).rejects.toMatchObject({
      code: 'SEARCH_FAILED',
      status: 502,
    });

    const again = stubYouTube();
    await expect(searchYouTube('porter robinson', 15, innertube)).resolves.toMatchObject({
      results: expect.arrayContaining([expect.objectContaining({ provider: 'youtube' })]),
    });
    expect(again.some((entry) => entry.url.includes('sw.js_data'))).toBe(true);
  });

  it('interleaves providers and keeps SoundCloud results when YouTube search fails', async () => {
    stubYouTube();
    searchTracks.mockResolvedValue({ collection: [soundCloudTrack] });

    const mixed = await searchMedia('track', 15, 'all', innertube);
    expect(mixed.results.slice(0, 3).map((result) => result.provider)).toEqual(['youtube', 'soundcloud', 'youtube']);
    expect(mixed).toMatchObject({ youtube: 'ok', youtubeUnits: 0 });

    stubYouTube(() => Promise.reject(new TypeError('fetch failed')));
    await expect(searchMedia('track', 15, 'all', innertube)).resolves.toEqual({
      results: [
        {
          provider: 'soundcloud',
          url: soundCloudTrack.permalink_url,
          title: soundCloudTrack.title,
          artist: soundCloudTrack.user.username,
          durationSeconds: 90,
          thumbnailUrl: null,
          quality: null,
          regions: null,
        },
      ],
      youtube: 'failed',
      youtubeUnits: 0,
    });
  });

  it('asks only the chosen provider for a full page of its own results', async () => {
    const asked = stubYouTube();
    searchTracks.mockResolvedValue({ collection: Array.from({ length: 15 }, () => soundCloudTrack) });

    const youtubeOnly = await searchMedia('track', 15, 'youtube', innertube);
    expect(youtubeOnly.results).toHaveLength(15);
    expect(youtubeOnly.results.every((result) => result.provider === 'youtube')).toBe(true);
    expect(youtubeOnly.youtube).toBe('ok');
    expect(searchTracks).not.toHaveBeenCalled();

    const searches = () => asked.filter((entry) => entry.url.includes('/youtubei/v1/search')).length;
    const before = searches();
    const soundCloudOnly = await searchMedia('track', 15, 'soundcloud', innertube);
    expect(soundCloudOnly.results).toHaveLength(15);
    expect(soundCloudOnly.results.every((result) => result.provider === 'soundcloud')).toBe(true);
    expect(searches()).toBe(before);

    // YouTube on its own still says when it failed.
    stubYouTube(() => new Response('', { status: 500 }));
    await expect(searchMedia('track', 15, 'youtube', innertube)).resolves.toEqual({
      results: [],
      youtube: 'failed',
      youtubeUnits: 0,
    });
    searchTracks.mockRejectedValueOnce(new Error('down'));
    await expect(searchMedia('track', 15, 'soundcloud', innertube)).rejects.toMatchObject({ code: 'SEARCH_FAILED' });
  });

  it('says when YouTube answered with no videos, as it does behind its age check', async () => {
    const response = JSON.parse(recorded);
    for (const renderer of renderers(response)) {
      for (const key of Object.keys(renderer)) delete renderer[key];
    }
    stubYouTube(() => Response.json(response));
    searchTracks.mockResolvedValue({ collection: [] });
    await expect(searchMedia('explicit words', 15, 'all', innertube)).resolves.toEqual({
      results: [],
      youtube: 'empty',
      youtubeUnits: 0,
    });
  });
});

describe('YouTube search through the Data API', () => {
  const dataApi = { mode: 'data-api', apiKey: 'test-key' } as const;
  const video = (id: string, overrides: Record<string, unknown> = {}) => ({
    id,
    snippet: {
      title: `Song ${id} & more`,
      channelId: `channel-${id}`,
      channelTitle: 'Made-up Channel',
      thumbnails: { high: { url: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` } },
      liveBroadcastContent: 'none',
    },
    contentDetails: { duration: 'PT4M1S', definition: 'hd' },
    status: { embeddable: true },
    ...overrides,
  });

  /** search.list answers `ids`; videos.list answers `videos`. */
  const fetcherFor = (ids: string[], videos: unknown[]) => {
    const calls: URL[] = [];
    const fetcher = vi.fn(async (input: URL) => {
      calls.push(input);
      return input.pathname.endsWith('/search')
        ? Response.json({ items: ids.map((videoId) => ({ id: { kind: 'youtube#video', videoId } })) })
        : Response.json({ items: videos });
    });
    return { fetcher: fetcher as unknown as typeof fetch, calls };
  };

  it('maps search.list and one videos.list onto the search shape, for 101 units', async () => {
    const { fetcher, calls } = fetcherFor(
      ['aaaaaaaaaaa', 'liveliveliv', 'bbbbbbbbbbb', 'goneeeeeeee'],
      [
        video('aaaaaaaaaaa'),
        video('liveliveliv', { snippet: { ...video('x').snippet, liveBroadcastContent: 'live' } }),
        video('bbbbbbbbbbb', { contentDetails: { duration: 'PT59S', definition: 'sd', regionRestriction: { blocked: ['DE'] } } }),
      ],
    );

    const { results, youtubeUnits } = await searchYouTube('porter robinson', 15, dataApi, fetcher);

    expect(youtubeUnits).toBe(101);
    expect(results).toEqual([
      {
        provider: 'youtube',
        url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa',
        title: 'Song aaaaaaaaaaa & more',
        artist: 'Made-up Channel',
        durationSeconds: 241,
        thumbnailUrl: 'https://i.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg',
        quality: YOUTUBE_QUALITY.hd,
        regions: {},
      },
      expect.objectContaining({
        url: 'https://www.youtube.com/watch?v=bbbbbbbbbbb',
        durationSeconds: 59,
        quality: YOUTUBE_QUALITY.sd,
        regions: { blocked: ['DE'] },
      }),
    ]);
    expect(calls).toHaveLength(2);
    expect(Object.fromEntries(calls[0]!.searchParams)).toEqual({
      part: 'id',
      type: 'video',
      videoEmbeddable: 'true',
      maxResults: '15',
      q: 'porter robinson',
      key: 'test-key',
    });
    expect(calls[1]!.searchParams.get('id')).toBe('aaaaaaaaaaa,liveliveliv,bbbbbbbbbbb,goneeeeeeee');
  });

  it('costs 100 units and asks nothing more when search.list finds nothing', async () => {
    const { fetcher, calls } = fetcherFor([], []);
    await expect(searchYouTube('nothing at all', 15, dataApi, fetcher)).resolves.toEqual({ results: [], youtubeUnits: 100 });
    expect(calls).toHaveLength(1);
  });

  it('reports a refused or unreachable search as SEARCH_FAILED', async () => {
    const refused = vi.fn(async () => new Response('{"error":{}}', { status: 403 })) as unknown as typeof fetch;
    await expect(searchYouTube('q', 15, dataApi, refused)).rejects.toMatchObject({ code: 'SEARCH_FAILED', status: 502 });

    const down = vi.fn(async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    await expect(searchYouTube('q', 15, dataApi, down)).rejects.toMatchObject({ code: 'SEARCH_FAILED' });
  });

  it('marks every result itself, so the quality pass asks nothing more', async () => {
    const { fetcher } = fetcherFor(['aaaaaaaaaaa'], [video('aaaaaaaaaaa')]);
    const { results } = await searchYouTube('q', 15, dataApi, fetcher);
    const definitions = vi.fn();
    await expect(withYouTubeDetails(results, 'key', definitions as unknown as typeof fetch)).resolves.toEqual({
      results,
      youtubeUnits: 0,
    });
    expect(definitions).not.toHaveBeenCalled();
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

  // SNIP is a paywalled track: signed out, SoundCloud streams only 30 seconds of it.
  it('rejects a track that only plays a preview', async () => {
    resolveTrack.mockResolvedValue({ ...resolved, policy: 'SNIP' });
    await expect(run()).rejects.toMatchObject({
      code: 'SOUNDCLOUD_PREVIEW_ONLY',
      message: 'That SoundCloud track only plays a 30-second preview here.',
    });

    const inspected = await inspectMedia(trackUrl, credentials);
    expect(inspected.metadata.title).toBe('A Track');
    expect(inspected.playbackIssue).toMatchObject({ code: 'SOUNDCLOUD_PREVIEW_ONLY' });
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

describe('search result quality and countries', () => {
  const result = (id: string, quality: SearchResult['quality'] = null, regions: SearchResult['regions'] = null): SearchResult => ({
    provider: 'youtube',
    url: `https://www.youtube.com/watch?v=${id}`,
    title: `Video ${id}`,
    artist: 'Made-up Channel',
    durationSeconds: 200,
    thumbnailUrl: null,
    quality,
    regions,
  });
  const soundCloud: SearchResult = { ...result('x'), provider: 'soundcloud', url: 'https://soundcloud.com/a/b' };
  type Item = { id: string; definition: 'hd' | 'sd'; regionRestriction?: { allowed?: string[]; blocked?: string[] } };
  const answer = (items: Item[]) =>
    vi.fn(async (_url: URL | RequestInfo) =>
      Response.json({
        items: items.map(({ id, definition, regionRestriction }) => ({ id, contentDetails: { definition, regionRestriction } })),
      }),
    );

  it('asks videos.list once for every YouTube result not yet read, for one unit', async () => {
    const fetcher = answer([
      { id: 'aaaaaaaaaaa', definition: 'sd' },
      { id: 'bbbbbbbbbbb', definition: 'hd', regionRestriction: { blocked: ['AU', 'NZ'] } },
      { id: 'ccccccccccc', definition: 'hd', regionRestriction: { allowed: ['US'] } },
    ]);
    const { results, youtubeUnits } = await withYouTubeDetails(
      [
        result('aaaaaaaaaaa'),
        soundCloud,
        result('bbbbbbbbbbb'),
        // 4K from the search page, so only its countries are missing.
        result('ccccccccccc', YOUTUBE_QUALITY.uhd4),
        result('ddddddddddd'),
        result('eeeeeeeeeee', YOUTUBE_QUALITY.hd, {}),
      ],
      'key',
      fetcher as unknown as typeof fetch,
    );

    expect(fetcher).toHaveBeenCalledOnce();
    const asked = new URL(String(fetcher.mock.calls[0]![0]));
    expect(asked.searchParams.get('part')).toBe('contentDetails');
    expect(asked.searchParams.get('id')).toBe('aaaaaaaaaaa,bbbbbbbbbbb,ccccccccccc,ddddddddddd');
    expect(youtubeUnits).toBe(1);
    expect(results.map((entry) => entry.quality?.label ?? null)).toEqual(['SD', null, 'HD', '4K', null, 'HD']);
    expect(results.map((entry) => entry.regions)).toEqual([
      {},
      null,
      { blocked: ['AU', 'NZ'] },
      { allowed: ['US'] },
      // Not in the answer (deleted since the search), so still unknown.
      null,
      {},
    ]);
  });

  it('spends nothing when there is nothing to ask, and leaves results alone when YouTube fails', async () => {
    const fetcher = vi.fn();
    const read = result('a', YOUTUBE_QUALITY.uhd8, {});
    expect(await withYouTubeDetails([soundCloud, read], 'key', fetcher)).toEqual({
      results: [soundCloud, read],
      youtubeUnits: 0,
    });
    expect(fetcher).not.toHaveBeenCalled();

    const refused = vi.fn(async () => new Response('quota', { status: 403 }));
    const after = await withYouTubeDetails([result('aaaaaaaaaaa')], 'key', refused as unknown as typeof fetch);
    expect(after.results[0]).toMatchObject({ quality: null, regions: null });
    const down = vi.fn(async () => {
      throw new Error('offline');
    });
    expect((await withYouTubeDetails([result('aaaaaaaaaaa')], 'key', down as unknown as typeof fetch)).youtubeUnits).toBe(0);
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
