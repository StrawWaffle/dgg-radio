import { Innertube, YTNodes } from 'youtubei.js';
import { Soundcloud } from 'soundcloud.ts';
import { parse as parseDuration } from 'tinyduration';
import { z } from 'zod';
import type {
  MediaProvider,
  SearchProvider,
  SearchQuality,
  SearchResponse,
  SearchResult,
  YouTubeSearchStatus,
} from '../shared/contracts';
import { availableInCountry, type RegionRestriction } from '../shared/regions';

const youtubeIdPattern = /^[A-Za-z0-9_-]{11}$/;
const youtubeHosts = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com']);
const soundCloudHosts = new Set(['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com']);

export interface ParsedMediaUrl {
  provider: MediaProvider;
  providerMediaId: string | null;
  url: URL;
}

export interface MediaMetadata {
  provider: MediaProvider;
  providerMediaId: string;
  /** Channel on YouTube, uploader on SoundCloud. Rules block artists by this. */
  providerArtistId: string;
  canonicalUrl: string;
  title: string;
  artist: string;
  durationSeconds: number;
  thumbnailUrl: string | null;
}

/**
 * What a provider says about one track, split into what it is and whether this
 * station can play it. `playbackIssue` is station policy the personal library
 * ignores: saving a track keeps it regardless, and the same issue is raised
 * again when someone asks for it in the queue.
 */
export interface MediaInspection {
  metadata: MediaMetadata;
  /**
   * Why the station cannot play it, region aside. This part is the same wherever
   * the station plays from, so it can be stored and reused as it stands.
   */
  playbackIssue: MediaLookupError | null;
  /**
   * The countries YouTube allowed or blocked, or null when it named none and
   * for SoundCloud, which has no such notion. Stored so the region question can
   * be answered again for a different playback region without a second lookup.
   */
  regionRestriction: RegionRestriction;
}

export interface ParsedPlaylistUrl {
  provider: MediaProvider;
  /** A YouTube playlist id, or the SoundCloud set's own URL. */
  id: string;
}

export interface MediaLookupCredentials {
  youtubeApiKey: string;
}

export class MediaLookupError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400,
  ) {
    super(message);
    this.name = 'MediaLookupError';
  }
}

export function parseMediaUrl(value: string): ParsedMediaUrl {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new MediaLookupError('INVALID_URL', 'Enter a valid YouTube or SoundCloud URL.');
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new MediaLookupError('INVALID_URL', 'Only HTTP and HTTPS links are accepted.');
  }

  const hostname = url.hostname.toLowerCase();
  if (hostname === 'youtu.be') {
    return {
      provider: 'youtube',
      providerMediaId: validateYouTubeId(url.pathname.split('/').filter(Boolean)[0]),
      url,
    };
  }

  if (youtubeHosts.has(hostname)) {
    const segments = url.pathname.split('/').filter(Boolean);
    const candidate =
      url.pathname === '/watch'
        ? url.searchParams.get('v')
        : ['shorts', 'embed', 'live'].includes(segments[0] ?? '')
          ? segments[1]
          : null;

    return {
      provider: 'youtube',
      providerMediaId: validateYouTubeId(candidate),
      url,
    };
  }

  if (soundCloudHosts.has(hostname)) {
    if (url.pathname.split('/').filter(Boolean).length < 2) {
      throw new MediaLookupError('INVALID_SOUNDCLOUD_URL', 'Link directly to a SoundCloud track.');
    }
    url.hash = '';
    return { provider: 'soundcloud', providerMediaId: null, url };
  }

  throw new MediaLookupError('UNSUPPORTED_PROVIDER', 'Only YouTube and SoundCloud links are accepted.');
}

/**
 * A playlist link, which is a different shape from a track link on both
 * providers: YouTube carries the id in `list`, SoundCloud puts `/sets/` in the
 * path.
 */
export function parsePlaylistUrl(value: string): ParsedPlaylistUrl {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new MediaLookupError('INVALID_URL', 'Enter a valid YouTube or SoundCloud playlist link.');
  }

  const hostname = url.hostname.toLowerCase();
  if (youtubeHosts.has(hostname)) {
    const list = url.searchParams.get('list');
    if (!list) {
      throw new MediaLookupError('INVALID_PLAYLIST_URL', 'That YouTube link has no playlist in it.');
    }
    return { provider: 'youtube', id: list };
  }

  if (soundCloudHosts.has(hostname)) {
    if (!url.pathname.toLowerCase().includes('/sets/')) {
      throw new MediaLookupError('INVALID_PLAYLIST_URL', 'Link to a SoundCloud set.');
    }
    url.hash = '';
    return { provider: 'soundcloud', id: url.toString() };
  }

  throw new MediaLookupError('UNSUPPORTED_PROVIDER', 'Only YouTube and SoundCloud playlists work.');
}

function validateYouTubeId(value: string | null | undefined): string {
  if (!value || !youtubeIdPattern.test(value)) {
    throw new MediaLookupError('INVALID_YOUTUBE_URL', 'Link directly to a YouTube video.');
  }
  return value;
}

const youtubeResponseSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      snippet: z.object({
        title: z.string(),
        channelId: z.string(),
        channelTitle: z.string(),
        thumbnails: z
          .record(
            z.string(),
            z.object({
              url: z.string(),
            }),
          )
          .optional(),
        liveBroadcastContent: z.string().optional(),
      }),
      contentDetails: z.object({
        duration: z.string(),
        definition: z.enum(['hd', 'sd']).optional(),
        regionRestriction: z
          .object({
            allowed: z.array(z.string()).optional(),
            blocked: z.array(z.string()).optional(),
          })
          .optional(),
        contentRating: z.looseObject({ ytRating: z.string().optional() }).optional(),
      }),
      status: z.object({
        embeddable: z.boolean(),
        uploadStatus: z.string().optional(),
        privacyStatus: z.string().optional(),
      }),
    }),
  ),
});

type YouTubeVideo = z.infer<typeof youtubeResponseSchema>['items'][number];


function isoDurationToSeconds(value: string): number {
  const duration = parseDuration(value);
  if (duration.years || duration.months) {
    throw new MediaLookupError('INVALID_DURATION', 'This video has an unsupported duration.');
  }
  return Math.ceil(
    (duration.weeks ?? 0) * 604_800 +
      (duration.days ?? 0) * 86_400 +
      (duration.hours ?? 0) * 3_600 +
      (duration.minutes ?? 0) * 60 +
      (duration.seconds ?? 0),
  );
}

function bestYouTubeThumbnail(
  thumbnails: Record<string, { url: string }> | undefined,
): string | null {
  return thumbnails?.maxres?.url ?? thumbnails?.high?.url ?? thumbnails?.medium?.url ?? null;
}

/**
 * YouTube bills one unit per `videos.list` call whatever it asks about, and it
 * takes up to fifty ids at once. So the ids are the argument here rather than
 * one URL: a fifty-track import costs the same one unit as a single request,
 * and the callers that only have one video pass a list of one.
 */
export const YOUTUBE_BATCH_LIMIT = 50;

async function fetchYouTubeVideos(
  ids: string[],
  apiKey: string,
  fetcher: typeof fetch,
): Promise<Map<string, YouTubeVideo>> {
  if (ids.length === 0) return new Map();
  if (ids.length > YOUTUBE_BATCH_LIMIT) {
    throw new Error(`YouTube takes at most ${YOUTUBE_BATCH_LIMIT} ids per lookup.`);
  }

  const endpoint = new URL('https://www.googleapis.com/youtube/v3/videos');
  endpoint.searchParams.set('part', 'snippet,contentDetails,status');
  endpoint.searchParams.set('id', ids.join(','));
  endpoint.searchParams.set('key', apiKey);

  const response = await fetcher(endpoint, { signal: AbortSignal.timeout(8_000) });
  if (!response.ok) {
    throw new MediaLookupError(
      'YOUTUBE_LOOKUP_FAILED',
      'YouTube could not verify this video. Try again in a moment.',
      502,
    );
  }

  const result = youtubeResponseSchema.safeParse(await response.json());
  if (!result.success) {
    throw new MediaLookupError('YOUTUBE_LOOKUP_FAILED', 'YouTube returned an unexpected response.', 502);
  }
  // YouTube answers only for the ids it recognises, so a missing one is a
  // video that is gone rather than an error about the request.
  return new Map(result.data.items.map((video) => [video.id, video]));
}

/**
 * Reads one video's answer. Separate from fetching so a batch and a single
 * lookup describe a video the same way, including which of them the station
 * refuses to play.
 */
export function describeYouTubeVideo(id: string, video: YouTubeVideo | undefined): MediaInspection {
  if (!video) {
    throw new MediaLookupError('YOUTUBE_NOT_FOUND', 'That YouTube video is unavailable.');
  }
  if (video.snippet.liveBroadcastContent && video.snippet.liveBroadcastContent !== 'none') {
    throw new MediaLookupError('YOUTUBE_LIVE_VIDEO', 'Live streams and upcoming premieres cannot join the queue.');
  }

  const durationSeconds = isoDurationToSeconds(video.contentDetails.duration);
  if (durationSeconds < 1) {
    throw new MediaLookupError('INVALID_DURATION', 'YouTube did not report a playable duration.');
  }

  return {
    metadata: {
      provider: 'youtube',
      providerMediaId: id,
      providerArtistId: video.snippet.channelId,
      canonicalUrl: `https://www.youtube.com/watch?v=${id}`,
      title: video.snippet.title,
      artist: video.snippet.channelTitle,
      durationSeconds,
      thumbnailUrl: bestYouTubeThumbnail(video.snippet.thumbnails),
    },
    playbackIssue: youTubePlaybackIssue(video),
    regionRestriction: video.contentDetails.regionRestriction ?? null,
  };
}

async function lookupYouTube(
  parsed: ParsedMediaUrl,
  apiKey: string,
  fetcher: typeof fetch,
): Promise<MediaInspection> {
  const id = parsed.providerMediaId;
  if (!id) {
    throw new MediaLookupError('INVALID_YOUTUBE_URL', 'Link directly to a YouTube video.');
  }
  const videos = await fetchYouTubeVideos([id], apiKey, fetcher);
  return describeYouTubeVideo(id, videos.get(id));
}

/**
 * Inspects up to fifty videos for one unit of quota. Each id gets its own
 * answer, an unreadable one included, so a caller importing a playlist can
 * report the tracks it could not take alongside the ones it did.
 */
export async function inspectYouTubeVideos(
  ids: string[],
  credentials: MediaLookupCredentials,
  fetcher: typeof fetch = fetch,
): Promise<Map<string, MediaInspection | MediaLookupError>> {
  const answers = new Map<string, MediaInspection | MediaLookupError>();
  for (let start = 0; start < ids.length; start += YOUTUBE_BATCH_LIMIT) {
    const chunk = ids.slice(start, start + YOUTUBE_BATCH_LIMIT);
    const videos = await fetchYouTubeVideos(chunk, credentials.youtubeApiKey, fetcher);
    for (const id of chunk) {
      try {
        answers.set(id, describeYouTubeVideo(id, videos.get(id)));
      } catch (error) {
        if (!(error instanceof MediaLookupError)) throw error;
        answers.set(id, error);
      }
    }
  }
  return answers;
}

/**
 * Whether the radio's own player can carry this video. These conditions belong
 * to the station rather than to the track, so a personal library keeps the track
 * anyway and hears about the problem when it is queued. The region is decided
 * separately, by `regionPlaybackIssue`, because it alone depends on a setting.
 */
function youTubePlaybackIssue(video: YouTubeVideo): MediaLookupError | null {
  if (!video.status.embeddable) {
    return new MediaLookupError('YOUTUBE_NOT_EMBEDDABLE', 'That video cannot play in the radio player.');
  }
  if (video.contentDetails.contentRating?.ytRating === 'ytAgeRestricted') {
    return new MediaLookupError(
      'YOUTUBE_AGE_RESTRICTED',
      'Age-restricted videos cannot play in the radio player.',
    );
  }
  return null;
}

/**
 * The region half of the same question, kept separate because it is the only
 * part that depends on where the station plays from. YouTube names the countries
 * once, so a stored answer settles it for every region without asking again.
 */
export function regionPlaybackIssue(
  restriction: RegionRestriction,
  targetCountry: string,
): MediaLookupError | null {
  if (availableInCountry(restriction, targetCountry)) return null;
  return new MediaLookupError(
    'YOUTUBE_REGION_BLOCKED',
    `That video is not available to the playback host in ${targetCountry.toUpperCase()}.`,
  );
}

/**
 * SoundCloud's documented API now needs a paid subscription. soundcloud.ts talks
 * to the same api-v2 endpoints the website uses, and finds the public web client
 * id itself, so the radio holds no SoundCloud credentials at all.
 */
const soundCloudTrackSchema = z.object({
  kind: z.literal('track'),
  id: z.union([z.string(), z.number()]).transform(String),
  title: z.string().min(1),
  duration: z.number().int().positive(),
  permalink_url: z.url(),
  artwork_url: z.url().nullable().optional(),
  streamable: z.boolean().optional(),
  policy: z.string().optional(),
  /** The streams on offer; the presets name their bitrate, such as aac_160k. */
  media: z
    .object({ transcodings: z.array(z.object({ preset: z.string(), quality: z.string().optional() })) })
    .optional(),
  user: z.object({
    id: z.union([z.string(), z.number()]).transform(String),
    username: z.string().min(1),
  }),
});

let soundCloudClient: Soundcloud | undefined;

function statusOf(error: unknown): number | null {
  const matched = /Status code (\d{3})/.exec(error instanceof Error ? error.message : '');
  return matched ? Number(matched[1]) : null;
}

/**
 * The web client id rotates, and the library only discovers one when it has
 * none. A 401 means the cached id went stale, so force a new one and retry once.
 */
async function resolveSoundCloudTrack(url: string): Promise<unknown> {
  soundCloudClient ??= new Soundcloud();
  try {
    return await soundCloudClient.resolve.get(url, true);
  } catch (error) {
    if (statusOf(error) !== 401) throw error;
    await soundCloudClient.api.getClientId(true);
    return soundCloudClient.resolve.get(url, true);
  }
}

/**
 * The permalink for a track known only by its numeric id, which is how QueUp
 * recorded every SoundCloud track it played. Nothing in the station can act on a
 * bare id — the parser, the cache and `media` all key off the permalink — so an
 * import turns ids back into links here before going anywhere near them.
 */
export async function soundCloudPermalink(trackId: string): Promise<string> {
  soundCloudClient ??= new Soundcloud();
  const numeric = Number(trackId);
  if (!Number.isInteger(numeric) || numeric <= 0) {
    throw new MediaLookupError('SOUNDCLOUD_TRACK_REQUIRED', 'That is not a SoundCloud track id.');
  }

  let resolved: unknown;
  try {
    resolved = await soundCloudClient.tracks.get(numeric);
  } catch (error) {
    if (statusOf(error) === 401) {
      await soundCloudClient.api.getClientId(true);
      resolved = await soundCloudClient.tracks.get(numeric);
    } else if (statusOf(error) === 404) {
      throw new MediaLookupError('SOUNDCLOUD_NOT_FOUND', 'That SoundCloud track is unavailable.');
    } else {
      throw new MediaLookupError(
        'SOUNDCLOUD_LOOKUP_FAILED',
        'SoundCloud could not be reached. Try again in a moment.',
        502,
      );
    }
  }

  const result = soundCloudTrackSchema.safeParse(resolved);
  if (!result.success) {
    throw new MediaLookupError('SOUNDCLOUD_NOT_FOUND', 'That SoundCloud track is unavailable.');
  }
  return result.data.permalink_url;
}

async function lookupSoundCloud(parsed: ParsedMediaUrl): Promise<MediaInspection> {
  let resolved: unknown;
  try {
    resolved = await resolveSoundCloudTrack(parsed.url.toString());
  } catch (error) {
    const status = statusOf(error);
    if (status === null) throw error;
    if (status === 404) {
      throw new MediaLookupError('SOUNDCLOUD_NOT_FOUND', 'That SoundCloud track is unavailable.');
    }
    throw new MediaLookupError(
      'SOUNDCLOUD_LOOKUP_FAILED',
      'SoundCloud could not be reached. Try again in a moment.',
      502,
    );
  }

  const result = soundCloudTrackSchema.safeParse(resolved);
  if (!result.success) {
    throw new MediaLookupError('SOUNDCLOUD_TRACK_REQUIRED', 'Link directly to one SoundCloud track.');
  }
  const track = result.data;
  // SNIP is SoundCloud's paywalled track: anyone signed out gets a 30-second preview.
  const playbackIssue =
    track.streamable === false || track.policy === 'BLOCK'
      ? new MediaLookupError('SOUNDCLOUD_NOT_STREAMABLE', 'That SoundCloud track is not streamable.')
      : track.policy === 'SNIP'
        ? new MediaLookupError('SOUNDCLOUD_PREVIEW_ONLY', 'That SoundCloud track only plays a 30-second preview here.')
        : null;

  return {
    playbackIssue,
    regionRestriction: null,
    metadata: {
      provider: 'soundcloud',
      providerMediaId: track.id,
      providerArtistId: track.user.id,
      canonicalUrl: track.permalink_url,
      title: track.title,
      artist: track.user.username,
      durationSeconds: Math.ceil(track.duration / 1_000),
      thumbnailUrl: track.artwork_url ?? null,
    },
  };
}

const youtubePlaylistSchema = z.object({
  items: z.array(z.object({ contentDetails: z.object({ videoId: z.string() }) })),
  nextPageToken: z.string().optional(),
});

/**
 * The track links inside a playlist, ready to go through the normal request
 * path so each one still faces the duration, region and rule checks.
 */
export async function listPlaylistTrackUrls(
  parsed: ParsedPlaylistUrl,
  credentials: MediaLookupCredentials,
  limit: number,
  fetcher: typeof fetch = fetch,
): Promise<string[]> {
  if (parsed.provider === 'soundcloud') {
    let playlist: { tracks?: { permalink_url?: string }[] };
    try {
      soundCloudClient ??= new Soundcloud();
      playlist = await soundCloudClient.playlists.get(parsed.id);
    } catch (error) {
      if (statusOf(error) === 404) {
        throw new MediaLookupError('PLAYLIST_NOT_FOUND', 'That SoundCloud set is unavailable.');
      }
      throw new MediaLookupError('PLAYLIST_LOOKUP_FAILED', 'SoundCloud could not be reached.', 502);
    }
    return (playlist.tracks ?? [])
      .map((track) => track.permalink_url)
      .filter((url): url is string => Boolean(url))
      .slice(0, limit);
  }

  // playlistItems costs one quota unit per page, unlike search which costs 100.
  const urls: string[] = [];
  let pageToken: string | undefined;
  do {
    const endpoint = new URL('https://www.googleapis.com/youtube/v3/playlistItems');
    endpoint.searchParams.set('part', 'contentDetails');
    endpoint.searchParams.set('playlistId', parsed.id);
    endpoint.searchParams.set('maxResults', '50');
    endpoint.searchParams.set('key', credentials.youtubeApiKey);
    if (pageToken) endpoint.searchParams.set('pageToken', pageToken);

    const response = await fetcher(endpoint, { signal: AbortSignal.timeout(8_000) });
    if (!response.ok) {
      throw new MediaLookupError(
        'PLAYLIST_NOT_FOUND',
        'That YouTube playlist is unavailable. Private playlists cannot be read.',
      );
    }
    const page = youtubePlaylistSchema.safeParse(await response.json());
    if (!page.success) {
      throw new MediaLookupError('PLAYLIST_LOOKUP_FAILED', 'YouTube returned an unexpected playlist.', 502);
    }
    for (const item of page.data.items) {
      urls.push(`https://www.youtube.com/watch?v=${item.contentDetails.videoId}`);
    }
    pageToken = page.data.nextPageToken;
  } while (pageToken && urls.length < limit);

  return urls.slice(0, limit);
}

/**
 * How good a search result's picture is, as a stand-in for its sound: an
 * upload that tops out below 720p is usually an old rip. YouTube's search page
 * marks 4K and 8K itself; `videos.list` says only hd (720p or more) or sd, not
 * the largest size, which would take the player's own format list per video.
 */
export const YOUTUBE_QUALITY = {
  sd: { label: 'SD', detail: 'Standard definition: the largest size on YouTube is under 720p' },
  hd: { label: 'HD', detail: 'High definition: available at 720p or more' },
  uhd4: { label: '4K', detail: 'Available in 4K' },
  uhd8: { label: '8K', detail: 'Available in 8K' },
} as const satisfies Record<string, SearchQuality>;

/**
 * The best stream SoundCloud lists for a track without a Go+ account, read from
 * its presets (aac_160k, mp3_128k and so on). Its "HD" mark for a lossless
 * upload is not in what it tells a signed-out search, so this cannot show it.
 */
export function soundCloudQuality(transcodings: { preset: string; quality?: string }[]): SearchQuality | null {
  if (transcodings.some((entry) => entry.quality === 'hq')) {
    return { label: 'HQ', detail: 'SoundCloud lists a high-quality stream' };
  }
  const rates = transcodings.flatMap((entry) => {
    const matched = /_(\d+)k$/.exec(entry.preset);
    return matched ? [Number(matched[1])] : [];
  });
  if (rates.length === 0) return null;
  const best = Math.max(...rates);
  return { label: `${best}k`, detail: `Streams at up to ${best} kbps` };
}

const youtubeDetailsSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      contentDetails: z.object({
        definition: z.enum(['hd', 'sd']).optional(),
        regionRestriction: z
          .object({ allowed: z.array(z.string()).optional(), blocked: z.array(z.string()).optional() })
          .optional(),
      }),
    }),
  ),
});

/**
 * Fills in HD or SD and the countries each YouTube result plays in, with one
 * `videos.list` call for all of them: one quota unit, whatever the number.
 * Answers the results and the units spent. A failed call leaves the results as
 * they were, since both are hints and the search is not.
 */
export async function withYouTubeDetails(
  results: SearchResult[],
  apiKey: string,
  fetcher: typeof fetch = fetch,
): Promise<{ results: SearchResult[]; youtubeUnits: number }> {
  const unread = (result: SearchResult) =>
    result.provider === 'youtube' && (result.quality === null || result.regions === null);
  const ids = results.flatMap((result) => (unread(result) ? [new URL(result.url).searchParams.get('v')!] : []));
  if (ids.length === 0) return { results, youtubeUnits: 0 };

  const endpoint = new URL('https://www.googleapis.com/youtube/v3/videos');
  endpoint.searchParams.set('part', 'contentDetails');
  endpoint.searchParams.set('id', ids.slice(0, YOUTUBE_BATCH_LIMIT).join(','));
  endpoint.searchParams.set('key', apiKey);
  let details: Map<string, z.infer<typeof youtubeDetailsSchema>['items'][number]['contentDetails']>;
  try {
    const response = await fetcher(endpoint, { signal: AbortSignal.timeout(5_000) });
    if (!response.ok) return { results, youtubeUnits: 1 };
    const parsed = youtubeDetailsSchema.safeParse(await response.json());
    if (!parsed.success) return { results, youtubeUnits: 1 };
    details = new Map(parsed.data.items.map((item) => [item.id, item.contentDetails]));
  } catch {
    // Unreachable or too slow: nothing was billed that we can know of, and nothing changes.
    return { results, youtubeUnits: 0 };
  }

  return {
    results: results.map((result) => {
      if (!unread(result)) return result;
      const found = details.get(new URL(result.url).searchParams.get('v')!);
      if (!found) return result;
      return {
        ...result,
        quality: result.quality ?? (found.definition ? YOUTUBE_QUALITY[found.definition] : null),
        regions: found.regionRestriction ?? {},
      };
    }),
    youtubeUnits: 1,
  };
}

/**
 * SoundCloud's half of a search, through the same api-v2 the website uses. A
 * track it will not stream still shows; queueing it says why it cannot play.
 */
export async function searchSoundCloud(query: string, limit: number): Promise<SearchResult[]> {
  soundCloudClient ??= new Soundcloud();
  let found: { collection?: unknown[] };
  try {
    found = await soundCloudClient.tracks.search({ q: query, limit });
  } catch (error) {
    if (statusOf(error) === 401) {
      await soundCloudClient.api.getClientId(true);
      found = await soundCloudClient.tracks.search({ q: query, limit });
    } else {
      throw new MediaLookupError('SEARCH_FAILED', 'SoundCloud could not be reached.', 502);
    }
  }

  return (found.collection ?? [])
    .map((entry) => soundCloudTrackSchema.safeParse(entry))
    .filter((parsed) => parsed.success)
    .map(({ data: track }) => ({
      provider: 'soundcloud' as const,
      url: track.permalink_url,
      title: track.title,
      artist: track.user.username,
      durationSeconds: Math.ceil(track.duration / 1_000),
      thumbnailUrl: track.artwork_url ?? null,
      quality: soundCloudQuality(track.media?.transcodings ?? []),
      regions: null,
    }));
}

/** Which way the server searches YouTube, set by `YOUTUBE_SEARCH`. */
export type YouTubeSearchMode = 'innertube' | 'data-api';

export interface YouTubeSearchSettings {
  mode: YouTubeSearchMode;
  apiKey: string;
}

/** A YouTube search's results and the Data API units it spent. */
export interface YouTubeSearchAnswer {
  results: SearchResult[];
  youtubeUnits: number;
}

const YOUTUBE_SEARCH_TIMEOUT_MS = 8_000;
/** How long one signed-out InnerTube session serves before a fresh one is made. */
const INNERTUBE_SESSION_MS = 12 * 60 * 60 * 1_000;

let innertube: { client: Promise<Innertube>; createdAt: number } | undefined;

/**
 * One signed-out session, made on the first search and shared after that. No
 * JS player is fetched: search needs none, only playback deciphering does.
 * A failed search or an old session drops it, so the next search starts over.
 */
function innertubeClient(): Promise<Innertube> {
  if (!innertube || Date.now() - innertube.createdAt > INNERTUBE_SESSION_MS) {
    const client = Innertube.create({
      lang: 'en',
      retrieve_player: false,
      retrieve_innertube_config: false,
      fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(YOUTUBE_SEARCH_TIMEOUT_MS) }),
    });
    innertube = { client, createdAt: Date.now() };
  }
  return innertube.client;
}

/**
 * Search through YouTube's own web API (InnerTube) with youtubei.js. It costs
 * no Data API quota; queueing a result still runs the normal videos.list
 * validation before anything is stored.
 */
async function searchYouTubeInnertube(query: string, limit: number): Promise<SearchResult[]> {
  let videos: YTNodes.Video[];
  try {
    const found = await (await innertubeClient()).search(query, { type: 'video' });
    videos = found.results.filterType(YTNodes.Video);
  } catch {
    innertube = undefined;
    throw new MediaLookupError('SEARCH_FAILED', 'YouTube search could not be reached.', 502);
  }

  return videos
    .flatMap((video) => {
      // A length youtubei.js cannot read comes back as NaN seconds.
      const durationSeconds = video.duration.seconds;
      if (!youtubeIdPattern.test(video.video_id) || video.is_live || video.is_upcoming || !(durationSeconds > 0)) {
        return [];
      }
      const labels = video.badges.map((badge) => badge.label);
      return [{
        provider: 'youtube' as const,
        url: `https://www.youtube.com/watch?v=${video.video_id}`,
        title: video.title.toString(),
        // youtubei.js names a missing channel 'N/A'.
        artist: video.author.name && video.author.name !== 'N/A' ? video.author.name : 'Unknown channel',
        durationSeconds,
        thumbnailUrl: video.best_thumbnail?.url ?? null,
        // The search page marks 4K and 8K uploads itself; anything less waits for videos.list.
        quality: labels.includes('8K') ? YOUTUBE_QUALITY.uhd8 : labels.includes('4K') ? YOUTUBE_QUALITY.uhd4 : null,
        // The search page doesn't say; videos.list does.
        regions: null,
      }];
    })
    .slice(0, limit);
}

const youtubeSearchListSchema = z.object({
  items: z.array(z.object({ id: z.object({ videoId: z.string() }) })),
});

/**
 * The Data API's search.list, then one videos.list for the durations, live
 * state, HD or SD and countries: 100 + 1 quota units a search against a 10,000-unit day.
 * A switch for when InnerTube stops answering, not something tried after it.
 */
async function searchYouTubeDataApi(
  query: string,
  limit: number,
  apiKey: string,
  fetcher: typeof fetch,
): Promise<YouTubeSearchAnswer> {
  const endpoint = new URL('https://www.googleapis.com/youtube/v3/search');
  endpoint.searchParams.set('part', 'id');
  endpoint.searchParams.set('type', 'video');
  endpoint.searchParams.set('videoEmbeddable', 'true');
  endpoint.searchParams.set('maxResults', String(Math.min(limit, YOUTUBE_BATCH_LIMIT)));
  endpoint.searchParams.set('q', query);
  endpoint.searchParams.set('key', apiKey);

  let ids: string[];
  let videos: Awaited<ReturnType<typeof fetchYouTubeVideos>>;
  try {
    const response = await fetcher(endpoint, { signal: AbortSignal.timeout(YOUTUBE_SEARCH_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`search.list answered ${response.status}`);
    ids = youtubeSearchListSchema.parse(await response.json()).items.map((item) => item.id.videoId);
    if (ids.length === 0) return { results: [], youtubeUnits: 100 };
    videos = await fetchYouTubeVideos(ids, apiKey, fetcher);
  } catch {
    throw new MediaLookupError('SEARCH_FAILED', 'YouTube search could not be reached.', 502);
  }

  const results = ids.flatMap((id) => {
    const video = videos.get(id);
    let inspection: MediaInspection;
    try {
      // Live, upcoming and durationless videos throw here, as they do when queued.
      inspection = describeYouTubeVideo(id, video);
    } catch {
      return [];
    }
    const { metadata } = inspection;
    const definition = video?.contentDetails.definition;
    return [{
      provider: 'youtube' as const,
      url: metadata.canonicalUrl,
      title: metadata.title,
      artist: metadata.artist,
      durationSeconds: metadata.durationSeconds,
      thumbnailUrl: metadata.thumbnailUrl,
      quality: definition ? YOUTUBE_QUALITY[definition] : null,
      regions: video?.contentDetails.regionRestriction ?? {},
    }];
  });
  return { results, youtubeUnits: 101 };
}

export async function searchYouTube(
  query: string,
  limit: number,
  settings: YouTubeSearchSettings,
  fetcher: typeof fetch = fetch,
): Promise<YouTubeSearchAnswer> {
  if (settings.mode === 'data-api') return searchYouTubeDataApi(query, limit, settings.apiKey, fetcher);
  return { results: await searchYouTubeInnertube(query, limit), youtubeUnits: 0 };
}

/** The results the listener sees, and the Data API units the search spent. */
export async function searchMedia(
  query: string,
  limit: number,
  provider: SearchProvider,
  youtubeSettings: YouTubeSearchSettings,
  fetcher: typeof fetch = fetch,
): Promise<SearchResponse & { youtubeUnits: number }> {
  // A provider not asked is an empty answer that did not fail, and asks nothing.
  const [youtube, soundcloud] = await Promise.allSettled([
    provider === 'soundcloud' ? Promise.resolve(null) : searchYouTube(query, limit, youtubeSettings, fetcher),
    provider === 'youtube' ? Promise.resolve(null) : searchSoundCloud(query, limit),
  ]);
  const youtubeUnits = youtube.status === 'fulfilled' ? youtube.value?.youtubeUnits ?? 0 : 0;

  if (provider === 'youtube') {
    // YouTube's own failure is the note under the results, as it is for both.
    const results = youtube.status === 'fulfilled' ? youtube.value?.results ?? [] : [];
    return {
      results,
      youtube: youtube.status === 'rejected' ? 'failed' : results.length === 0 ? 'empty' : 'ok',
      youtubeUnits,
    };
  }
  if (provider === 'soundcloud') {
    if (soundcloud.status === 'rejected') {
      throw new MediaLookupError('SEARCH_FAILED', 'SoundCloud could not be reached.', 502);
    }
    return { results: soundcloud.value ?? [], youtube: 'ok', youtubeUnits };
  }

  if (youtube.status === 'rejected' && soundcloud.status === 'rejected') {
    throw new MediaLookupError('SEARCH_FAILED', 'YouTube and SoundCloud could not be reached.', 502);
  }

  const youtubeResults = youtube.status === 'fulfilled' ? youtube.value?.results ?? [] : [];
  const youtubeStatus: YouTubeSearchStatus =
    youtube.status === 'rejected' ? 'failed' : youtubeResults.length === 0 ? 'empty' : 'ok';
  const soundCloudResults = soundcloud.status === 'fulfilled' ? soundcloud.value ?? [] : [];
  const results: SearchResult[] = [];
  const resultCount = Math.max(youtubeResults.length, soundCloudResults.length);
  for (let index = 0; index < resultCount && results.length < limit; index += 1) {
    if (youtubeResults[index]) results.push(youtubeResults[index]);
    if (soundCloudResults[index] && results.length < limit) results.push(soundCloudResults[index]);
  }
  return { results, youtube: youtubeStatus, youtubeUnits };
}

/**
 * Reads a link and separates the questions the providers answer together: what
 * the track is, whether this station's player can carry it, and which countries
 * it is restricted to. It asks nothing about the station, so one answer serves
 * every playback region. A link that cannot be read at all still throws,
 * because there is nothing to describe.
 */
export async function inspectMedia(
  value: string,
  credentials: MediaLookupCredentials,
  fetcher: typeof fetch = fetch,
): Promise<MediaInspection> {
  const parsed = parseMediaUrl(value);
  return parsed.provider === 'youtube'
    ? lookupYouTube(parsed, credentials.youtubeApiKey, fetcher)
    : lookupSoundCloud(parsed);
}

/** The admission view: a track the station cannot play is a failed lookup. */
export async function lookupMedia(
  value: string,
  credentials: MediaLookupCredentials,
  targetCountry = 'AE',
  fetcher: typeof fetch = fetch,
): Promise<MediaMetadata> {
  const inspected = await inspectMedia(value, credentials, fetcher);
  const issue =
    inspected.playbackIssue ?? regionPlaybackIssue(inspected.regionRestriction, targetCountry);
  if (issue) throw issue;
  return inspected.metadata;
}
