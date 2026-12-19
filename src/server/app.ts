import { zValidator } from '@hono/zod-validator';
import { routePath } from 'hono/route';
import { cors } from 'hono/cors';
import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { z } from 'zod';
import {
  blockByUrlSchema,
  blockMediaSchema,
  hidePlaySchema,
  clearQueueSchema,
  playlistSchema,
  personalPlaylistSchema,
  playlistListQuerySchema,
  playlistMoveSchema,
  playlistQueueSchema,
  playlistTracksSchema,
  playlistPageSchema,
  playlistImportSchema,
  reorderSchema,
  moveMyTracksSchema,
  withdrawTracksSchema,
  searchSchema,
  removeQueueItemSchema,
  ruleSchema,
  ruleUpdateSchema,
  stationSettingsSchema,
  streamWatchSchema,
  submitRequestSchema,
  queuePlacementSchema,
  queueJobQuerySchema,
  stationCreatorSchema,
  createStationSchema,
  ruleEditorGrantSchema,
  stationModeratorSchema,
  stationOwnerSchema,
  userRoleSchema,
  voteSchema,
  watcherEmbedSchema,
  type ApiErrorBody,
  type ApiErrorDetail,
  type ProcessSnapshot,
  type StationListeners,
} from '../shared/contracts';
import {
  AuthenticationError,
  clearSession,
  completeAuthorization,
  createAuthorizationUrl,
  createEmbedToken,
  embedSiteOrigin,
  getSessionUser,
  listEmbedSites,
  revokeEmbedSite,
  setLoginCookie,
  setSessionCookie,
  takeLoginCookie,
  type AuthenticatedUser,
} from './auth';
import {
  captureServerEvent,
  captureServerException,
  captureSlowRequest,
  SLOW_REQUEST_MS,
} from './analytics';
import {
  canEditRule,
  copyRule,
  createRule,
  deleteRule,
  followRule,
  grantRuleEditor,
  listRuleChanges,
  listRuleEditors,
  listRuleEntries,
  listRules,
  listSharedRules,
  removeRuleEntry,
  reorderRules,
  revertRuleChange,
  revokeRuleEditor,
  RuleError,
  ruleOfChange,
  ruleOfEditor,
  ruleOfEntry,
  stationOfRule,
  unfollowRule,
  updateRule,
} from './rules';
import { ChatLookupError, requestChatCheck } from './chat';
import { listPlaybackRegions, RegionLookupError } from './regions';
import { AdminError, listAdmins, listUsers, setStationCreator, setUserRole } from './admins';
import { CatalogueError, getArtistDetail, getTrackDetail } from './catalogue';
import {
  CommunityError,
  getCommunityStats,
  getUserProfile,
  listHistory,
} from './community';
import { getEmbedBlockedSites, getEnv } from './env';
import { enqueueLegacyPlay, getArchiveStats, listLegacyHistory } from './legacy';
import { MediaLookupError, searchMedia, withYouTubeDetails } from './media';
import {
  blockMediaByUrl,
  blockQueueItemMedia,
  clearUserQueue,
  enqueueMedia,
  dismissQueueNotice,
  moveMyTracks,
  shuffleMyQueue,
  reorderStationQueue,
  getStationSnapshot,
  isInQueue,
  joinQueue,
  kickFromQueue,
  leaveQueue,
  moveQueue,
  planQueueMove,
  recordActivity,
  setOnAir,
  removeQueuedTrack,
  stationOfQueueItem,
  StationError,
  blockRulesFor,
  skipCurrentTrack,
  skipOwnTrack,
  toStationUser,
  tuneIn,
  updateStationSettings,
  voteOnCurrentTrack,
  withdrawQueuedTracks,
} from './station';
import {
  canEditStation,
  canManageStation,
  canModerateStation,
  createStation,
  findStationBySlug,
  findStationIdBySlug,
  stationRevisionBySlug,
  listStationModerators,
  listStationStaff,
  listStations,
  deleteStation,
  StationAccessError,
  stationAccessOf,
  stationRoleOf,
  setStationModerator,
  setStationOwner,
  tunedStationOf,
} from './stations';
import { dismissQueueJob, providerPlaylistSource, startQueueJob } from './queue-jobs';
import { lookupQuotaReport, recordLookupUsage } from './lookup-usage';
import {
  addLegacyPlayToPlaylist,
  addPlaylistTrack,
  addPlaylistTrackByUrl,
  createPlaylist,
  deletePlaylist,
  getPlaylist,
  importPlaylists,
  listPlaylists,
  PlaylistError,
  playlistQueueSource,
  queuePlaylistTrack,
  removePlaylistTrack,
  removePlaylistTracks,
  renamePlaylist,
  movePlaylistTracks,
} from './playlists';
import {
  getModerationLog,
  hideArchivePlay,
  hidePlay,
  stationOfModerationEntry,
  unhidePlays,
} from './moderation';
import { limitPerAddress, limitPerUser } from './rate-limit';
import { listenersView } from './presence';
import { APP_NAMES, appSite } from '../shared/apps';
import { exportCsv, exportFilename, EXPORTS } from './export';
import { getStorageSnapshot } from './storage';
import {
  updateStreamWatchSettings,
  watchTracker,
} from './watchers';
import {
  findWatcherEmbedSettings,
  getOrCreateWatcherEmbedSettings,
  updateWatcherEmbedSettings,
} from './watcher-embeds';

interface AppDependencies {
  /** People in one station, or across the site when no station is named. */
  listenerCount: (stationId?: string) => number;
  /** The signed-in people playing a station who let it show, sorted and capped. In memory only. */
  listenerNames: (stationId: string) => string[];
  /** Chatters watching the stream the station follows on destiny.gg, by nick. */
  streamWatcherNames: (stationId: string) => string[];
  /** The signed-in people with the station page or a listen embed open, by name. In memory only. */
  siteNames: (stationId: string) => string[];
  eligibleVoterCount: (stationId: string) => number;
  /**
   * An app without the station socket says the person is listening (for the
   * next 90 s) or has stopped. In memory only. Says whether who is with the
   * station changed.
   */
  setAppPresence: (stationId: string, user: { id: string; username: string }, listening: boolean) => boolean;
  operationsSnapshot: () => ProcessSnapshot;
  /** Tells one station's sockets it changed, or every station's when none is named. */
  onStationChanged: (stationId?: string) => void;
  /** Closes the sockets on a station that no longer exists. */
  onStationDeleted: (stationId: string) => void;
}

type Variables = {
  user: AuthenticatedUser;
  /** Set by `inStation` or `requireStationRole`: the station the request acts in. */
  stationId: string;
};

const callbackSchema = z.object({
  code: z.string().min(1),
  state: z.string().length(64),
});

const embedSiteSchema = z.object({ site: z.string().min(1).max(300) });
const appTokenSchema = z.object({ app: z.enum(APP_NAMES) });
const presenceSchema = z.object({ listening: z.boolean() });

/**
 * What an embed token may do: what DGG Radio's player card does on another
 * site, and nothing else. Reading the station, voting, saving the track on air
 * to a playlist, searching, and the listener's own queue (add, take back,
 * reorder, join or leave the rotation, "Keep my spot?", dismiss its notices),
 * and saying it is listening (an app's presence, which has no socket).
 * Every other route answers a bearer token with EMBED_NOT_ALLOWED, so a token
 * a site holds can never reach account settings, moderation, station settings
 * or admin, nor make another token.
 */
const EMBED_ROUTES: [method: string, path: RegExp][] = [
  ['GET', /^\/api\/me$/],
  ['POST', /^\/api\/auth\/logout$/],
  ['GET', /^\/api\/stations$/],
  ['GET', /^\/api\/stations\/[^/]+$/],
  ['GET', /^\/api\/stations\/[^/]+\/(?:revision|listeners)$/],
  ['GET', /^\/api\/search$/],
  ['GET', /^\/api\/playlists$/],
  ['POST', /^\/api\/playlists$/],
  ['PUT', /^\/api\/playlists\/[^/]+\/tracks\/[^/]+$/],
  ['DELETE', /^\/api\/playlists\/[^/]+\/tracks\/[^/]+$/],
  ['POST', /^\/api\/queue\/[^/]+\/vote$/],
  ['POST', /^\/api\/stations\/[^/]+\/queue$/],
  ['POST', /^\/api\/queue\/withdraw$/],
  ['PATCH', /^\/api\/queue\/order$/],
  ['PUT', /^\/api\/stations\/[^/]+\/queue\/seat$/],
  ['DELETE', /^\/api\/stations\/[^/]+\/queue\/seat$/],
  ['POST', /^\/api\/stations\/[^/]+\/queue\/still-here$/],
  ['DELETE', /^\/api\/queue\/[^/]+\/notice$/],
  ['POST', /^\/api\/stations\/[^/]+\/presence$/],
];

export function embedRouteAllowed(method: string, path: string): boolean {
  return EMBED_ROUTES.some(([m, pattern]) => m === method && pattern.test(path));
}

const idParamSchema = z.object({ id: z.uuid() });
const onAirSchema = z.object({ onAir: z.boolean() });
const ruleFollowParamSchema = z.object({ slug: z.string().min(1).max(32), id: z.uuid() });
const stationMemberParamSchema = z.object({
  slug: z.string().min(1).max(32),
  username: z.string().trim().min(1).max(64),
});
const playlistTrackParamSchema = z.object({ id: z.uuid(), mediaId: z.uuid() });
/** QueUp's own id for a play, which is what the archive is keyed by. */
const legacySourceId = z.string().trim().min(1).max(64);
const legacyTrackParamSchema = z.object({ id: z.uuid(), sourceId: legacySourceId });
const legacySourceParamSchema = z.object({ sourceId: legacySourceId });
const usernameParamSchema = z.object({ username: z.string().trim().min(1).max(64) });

/** A provider id, as the provider spells it rather than as a UUID. */
const providerId = z.string().trim().min(1).max(120);
const trackParamSchema = z.object({
  provider: z.enum(['youtube', 'soundcloud']),
  providerMediaId: providerId,
});
const artistParamSchema = z.object({
  provider: z.enum(['youtube', 'soundcloud']),
  providerArtistId: providerId,
});

/** A month on its own means nothing, and is ignored rather than guessed at. */
/** One station's numbers, by its slug; absent means every station together. */
const stationFilter = z.string().trim().min(1).max(32).optional();

const archiveStatsQuerySchema = z.object({
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  month: z.coerce.number().int().min(1).max(12).optional(),
});
const statsQuerySchema = archiveStatsQuerySchema.extend({ station: stationFilter });

const exportParamSchema = z.object({
  dataset: z.enum([
    'history',
    'archive',
    'tracks',
    'lookups',
    'stats-tracks',
    'stats-jammers',
    'stats-genres',
  ]),
});
/**
 * Both histories are read the same way: one numbered page at a time, newest
 * first, optionally narrowed by a search. Numbered rather than walked by a
 * cursor so that the page somebody is reading survives being shared as a link.
 */
const historyQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  q: z.string().trim().min(1).max(80).optional(),
  /** One genre or style, spelled the way the tag a reader clicked spells it. */
  genre: z.string().trim().min(1).max(60).optional(),
  station: stationFilter,
});

/**
 * A userscript manager's own origin. The Glorp userscript calls the API from
 * destiny.gg through `GM.xmlHttpRequest`, which the extension sends from its
 * own context, so the request carries the extension's origin (or none).
 */
const EXTENSION_ORIGIN = /^(?:chrome-extension|moz-extension|safari-web-extension):\/\/[A-Za-z0-9-]+$/;

/**
 * Whether a write may come from this origin. This is the API's CSRF guard:
 * the session cookie is `SameSite=None`, so a browser attaches it to a write
 * from any site, and the origin is what tells the site's own requests apart.
 *
 * Letting extensions and a missing origin through keeps that guard. A web page
 * cannot choose its `Origin`: the browser writes it, and it is always a web
 * origin or `null`, never an extension scheme. Nor can a page leave it out:
 * browsers add `Origin` to every cross-site request that is not a GET or HEAD,
 * fetch, XHR and plain form posts alike. Privacy cases (sandboxed frames,
 * opaque redirects, `Referrer-Policy: no-referrer`) send `null`, which is
 * refused. A request without one therefore comes from outside a browser page,
 * such as an extension or a script holding the cookie itself, and either of
 * those could already act as the person.
 */
function isTrustedOrigin(origin: string | undefined, appOrigin: string): boolean {
  return origin === undefined || origin === appOrigin || EXTENSION_ORIGIN.test(origin);
}

function errorBody(code: string, message: string, detail?: ApiErrorDetail): ApiErrorBody {
  return { error: detail ? { code, message, detail } : { code, message } };
}

export function createApp(dependencies: AppDependencies) {
  const env = getEnv();
  // Who is with a station: read from memory, no query.
  const audience = (stationId: string) => ({
    site: dependencies.listenerCount(stationId),
    onSite: dependencies.siteNames(stationId),
    nicks: dependencies.listenerNames(stationId),
    watchers: dependencies.streamWatcherNames(stationId),
  });
  const listeners = (stationId: string): StationListeners => {
    const { tag: _tag, ...view } = listenersView(audience(stationId));
    return view;
  };
  const app = new Hono<{ Variables: Variables }>();

  app.use('*', secureHeaders());
  // Only the tail is recorded: a request slower than SLOW_REQUEST_MS. A healthy
  // server writes nothing at all, which is what makes this safe to put in front
  // of /api/station, polled every fifteen seconds by every open station.
  app.use('/api/*', async (context, next) => {
    const startedAt = performance.now();
    // If the handler throws, the error handler below decides the real status;
    // what is recorded here is only that the request failed slowly.
    let status = 500;
    try {
      await next();
      status = context.res.status;
    } finally {
      const durationMs = performance.now() - startedAt;
      if (durationMs >= SLOW_REQUEST_MS) {
        captureSlowRequest({
          // The registered path rather than the requested one, so a thousand
          // track ids do not become a thousand different routes.
          route: routePath(context, -1),
          method: context.req.method,
          status,
          durationMs,
          userId: context.get('user')?.id,
        });
      }
    }
  });
  app.use(
    '/api/*',
    cors({
      origin: env.APP_ORIGIN,
      credentials: true,
      allowHeaders: ['Content-Type', 'Authorization'],
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    }),
  );
  // An embed token (Authorization) reaches only what the player card does.
  app.use('/api/*', async (context, next) => {
    if (
      context.req.method !== 'OPTIONS' &&
      context.req.header('Authorization') !== undefined &&
      !embedRouteAllowed(context.req.method, context.req.path)
    ) {
      return context.json(errorBody('EMBED_NOT_ALLOWED', "A site's DGG Radio connection can't do that."), 403);
    }
    await next();
  });
  app.use('/api/*', async (context, next) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(context.req.method)) {
      if (!isTrustedOrigin(context.req.header('Origin'), env.APP_ORIGIN)) {
        return context.json(errorBody('INVALID_ORIGIN', 'The request origin was rejected.'), 403);
      }
    }
    await next();
  });

  const requireUser = async (context: any, next: () => Promise<void>) => {
    const user = await getSessionUser(context);
    if (!user) return context.json(errorBody('AUTH_REQUIRED', 'Sign in with Destiny to do that.'), 401);
    context.set('user', user);
    await next();
  };

  /**
   * Counts a request that went through as the caller's activity
   * (`recordActivity`), which is what the DJ rotation's "Keep my spot?" check
   * reads. Only on routes that change something for the caller: votes, saves,
   * requests, queue and playlist edits, answering the check. Reads, sockets
   * and anything that stays in the browser never count.
   */
  const countsAsActivity = async (context: any, next: () => Promise<void>) => {
    await next();
    const user: AuthenticatedUser | undefined = context.get('user');
    if (!user || context.res.status >= 400) return;
    const answered = await recordActivity(user.id);
    if (answered) dependencies.onStationChanged(answered);
  };

  const requireAdmin = async (context: any, next: () => Promise<void>) => {
    const user = await getSessionUser(context);
    if (!user) return context.json(errorBody('AUTH_REQUIRED', 'Sign in with Destiny to do that.'), 401);
    if (user.role !== 'admin') {
      return context.json(errorBody('ADMIN_REQUIRED', 'Only admins can do that.'), 403);
    }
    context.set('user', user);
    await next();
  };

  /**
   * A role in the station the request acts in: `mod` for moderating it, `owner`
   * for changing it. The station is resolved per route, so an action on a queue
   * item or a rule is judged by the station that item or rule belongs to, never
   * by the station the caller happens to moderate.
   */
  const requireStationRole =
    (level: 'mod' | 'coowner' | 'owner', resolveStation: (context: any) => Promise<string>) =>
    async (context: any, next: () => Promise<void>) => {
      // A route whose station comes from its params signs the caller in first,
      // so a stranger is told to sign in before being told the id is wrong.
      const user = context.get('user') ?? (await getSessionUser(context));
      if (!user) {
        return context.json(errorBody('AUTH_REQUIRED', 'Sign in with Destiny to do that.'), 401);
      }
      const stationId = await resolveStation(context);
      const role = await stationRoleOf(user, stationId);
      const allowed =
        level === 'owner' ? canManageStation(role) : level === 'coowner' ? canEditStation(role) : canModerateStation(role);
      if (!allowed) {
        return level === 'owner'
          ? context.json(errorBody('STATION_OWNER_REQUIRED', 'Only the station owner can do that.'), 403)
          : level === 'coowner'
            ? context.json(errorBody('STATION_COOWNER_REQUIRED', "Only this station's owner and co-owners can do that."), 403)
            : context.json(errorBody('MODERATOR_REQUIRED', "Only this station's mods can do that."), 403);
      }
      context.set('user', user);
      context.set('stationId', stationId);
      await next();
    };

  const itemStation = (context: any) => stationOfQueueItem(context.req.valid('param').id);
  const ruleStation = (context: any) => stationOfRule(context.req.valid('param').id);
  const changeStation = async (context: any) =>
    stationOfRule(await ruleOfChange(context.req.valid('param').id));
  const editorStation = async (context: any) =>
    stationOfRule(await ruleOfEditor(context.req.valid('param').id));

  /**
   * Edit access on one rule's list. That is wider than moderating its home
   * station: a rule can be granted to a person or to another station, so it is
   * asked of the rule rather than of a station role. Sets the home station.
   */
  const requireRuleEditor =
    (resolveRule: (context: any) => Promise<string>) =>
    async (context: any, next: () => Promise<void>) => {
      const ruleId = await resolveRule(context);
      if (!(await canEditRule(context.get('user'), ruleId))) {
        return context.json(errorBody('RULE_EDIT_REQUIRED', 'You cannot edit that rule\'s list.'), 403);
      }
      context.set('stationId', await stationOfRule(ruleId));
      await next();
    };
  const ruleParam = async (context: any) => context.req.valid('param').id as string;
  const entryRule = (context: any) => ruleOfEntry(context.req.valid('param').id);
  /** The station a public read is narrowed to, or null for the whole site. */
  const stationScope = async (slug: string | undefined) => {
    if (slug === undefined) return null;
    const station = await findStationBySlug(slug);
    if (!station) throw new StationAccessError('STATION_NOT_FOUND', 'That station does not exist.', 404);
    return station;
  };
  const slugStation = async (context: any) => {
    const stationId = await findStationIdBySlug(context.req.param('slug'));
    if (!stationId) throw new StationAccessError('STATION_NOT_FOUND', 'That station does not exist.', 404);
    return stationId;
  };
  /** For a route under `/api/stations/:slug` that anyone, or any signed-in listener, may use. */
  const inStation = async (context: any, next: () => Promise<void>) => {
    context.set('stationId', await slugStation(context));
    await next();
  };
  const requireStationModerator = requireStationRole('mod', slugStation);
  const requireStationOwner = requireStationRole('owner', slugStation);
  const requireStationCoowner = requireStationRole('coowner', slugStation);

  app.onError((error, context) => {
    if (
      error instanceof StationError ||
      error instanceof MediaLookupError ||
      error instanceof RuleError ||
      error instanceof AdminError ||
      error instanceof CatalogueError ||
      error instanceof CommunityError ||
      error instanceof RegionLookupError ||
      error instanceof ChatLookupError ||
      error instanceof PlaylistError ||
      error instanceof StationAccessError
    ) {
      if (error.status >= 500) {
        captureServerException(error, context.get('user')?.id, {
          error_code: error.code,
          method: context.req.method,
          path: new URL(context.req.url).pathname,
        });
      }
      const detail = error instanceof StationError ? error.detail : undefined;
      return context.json(errorBody(error.code, error.message, detail), error.status as 400);
    }
    if (error instanceof AuthenticationError) {
      return context.json(errorBody('LOGIN_FAILED', error.message), 400);
    }
    captureServerException(error, context.get('user')?.id, {
      method: context.req.method,
      path: new URL(context.req.url).pathname,
    });
    console.error('Unhandled API error', error);
    return context.json(errorBody('INTERNAL_ERROR', 'The server could not complete that request.'), 500);
  });

  const routes = app
    /**
     * `ok` answers the container healthcheck: can this process serve? It stays
     * true when the live socket is down, deliberately. The socket failed once
     * because the host could not resolve a name, and restarting the container
     * would have done nothing about that except take the station down too.
     *
     * `liveSocket` is here for something outside the host to poll, because the
     * push path cannot be trusted for this: the same DNS failure that killed
     * the socket also killed PostHog, so every event about it was dropped. The
     * tunnel kept serving throughout, which is why an inbound check is the one
     * that would have caught it.
     */
    .get('/health', (context) => context.json({ ok: true, liveSocket: watchTracker.liveSocket() }))
    .get('/api/auth/login', async (context) => {
      const { url, state } = await createAuthorizationUrl();
      setLoginCookie(context, state);
      return context.redirect(url);
    })
    .post('/api/auth/callback', zValidator('json', callbackSchema), async (context) => {
      const { code, state } = context.req.valid('json');
      if (!takeLoginCookie(context, state)) {
        throw new AuthenticationError('This sign-in was started in another browser, or took too long. Start again from the station.');
      }
      const session = await completeAuthorization(code, state);
      setSessionCookie(context, session.sessionToken, session.expiresAt);
      captureServerEvent(session.userId, 'user_signed_in');
      return context.json({ ok: true });
    })
    .post('/api/auth/logout', async (context) => {
      await clearSession(context);
      return context.json({ ok: true });
    })
    // A site embedding the player card asks DGG Radio's connect page, opened on
    // the listener's click, for a token of its own. Only the listener's own
    // sign-in (the cookie, on DGG Radio's page) makes one: a bearer token never
    // reaches here (EMBED_ROUTES).
    .post('/api/auth/embed-token', requireUser, zValidator('json', embedSiteSchema), async (context) => {
      const site = embedSiteOrigin(context.req.valid('json').site);
      if (!site) return context.json(errorBody('INVALID_SITE', 'That is not a site that can connect.'), 400);
      if (getEmbedBlockedSites(env).has(site)) {
        return context.json(errorBody('SITE_BLOCKED', 'DGG Radio has blocked this site from connecting.'), 403);
      }
      const user: AuthenticatedUser = context.get('user');
      const { token, expiresAt } = await createEmbedToken(user.id, site);
      captureServerEvent(user.id, 'embed_site_connected', { site });
      return context.json({ token, expiresAt: expiresAt.toISOString(), site, me: toStationUser(user) });
    })
    // An app (Glorp) asks the same way, from DGG Radio's own page
    // embed/connect-app, which hands the token back in its address. Its
    // sessions are kept as `app:<name>`, and reach what an embed token does.
    .post('/api/auth/app-token', requireUser, zValidator('json', appTokenSchema), async (context) => {
      const { app } = context.req.valid('json');
      const site = appSite(app);
      if (getEmbedBlockedSites(env).has(site)) {
        return context.json(errorBody('SITE_BLOCKED', 'DGG Radio has blocked this app from connecting.'), 403);
      }
      const user: AuthenticatedUser = context.get('user');
      const { token, expiresAt } = await createEmbedToken(user.id, site);
      captureServerEvent(user.id, 'embed_site_connected', { site });
      return context.json({ token, expiresAt: expiresAt.toISOString(), app, me: toStationUser(user) });
    })
    .get('/api/auth/connections', requireUser, async (context) => {
      const user: AuthenticatedUser = context.get('user');
      const sites = await listEmbedSites(user.id);
      return context.json({
        sites: sites.map((s) => ({ site: s.site, connectedAt: s.connectedAt.toISOString(), expiresAt: s.expiresAt.toISOString() })),
      });
    })
    .delete('/api/auth/connections', requireUser, zValidator('json', embedSiteSchema), async (context) => {
      const user: AuthenticatedUser = context.get('user');
      await revokeEmbedSite(user.id, context.req.valid('json').site);
      return context.json({ ok: true });
    })
    .get('/api/stations/:slug', inStation, async (context) => {
      const user = await getSessionUser(context);
      const stationId = context.get('stationId');
      return context.json(await getStationSnapshot(stationId, user, listeners(stationId)));
    })
    // What a client without the socket polls instead of the snapshot: the
    // number moves whenever the snapshot would change, and asking costs one
    // read with no session lookup. Public, since a revision says nothing.
    .get('/api/stations/:slug/revision', async (context) => {
      context.header('Cache-Control', 'no-store');
      const found = await stationRevisionBySlug(context.req.param('slug'));
      if (found === null) {
        return context.json(errorBody('STATION_NOT_FOUND', 'That station does not exist.'), 404);
      }
      // Who is listening, as a count and a tag that moves when the names do,
      // so the Glorp card fetches the names only when they change. Read from
      // memory: no query.
      const { count, tag } = listenersView(audience(found.stationId));
      return context.json({ revision: found.revision, listeners: { count, tag } });
    })
    // Signed-in listeners who are playing this station and let it show (the
    // station page's "Show me as listening"), by name. Public, like a chat's
    // user list; kept in memory with their sockets, never stored or logged.
    .get('/api/stations/:slug/listeners', limitPerAddress('listeners', 60), inStation, (context) => {
      context.header('Cache-Control', 'public, max-age=10');
      const stationId = context.get('stationId');
      return context.json(listeners(stationId));
    })
    // Listening without the station socket (the Glorp app): counted like a
    // station page that is playing, for 90 s after each `true`; `false` ends it.
    // Kept in memory only, never stored or logged.
    .post(
      '/api/stations/:slug/presence',
      requireUser,
      limitPerUser('presence', 6),
      inStation,
      zValidator('json', presenceSchema),
      (context) => {
        const user: AuthenticatedUser = context.get('user');
        const stationId = context.get('stationId');
        const { listening } = context.req.valid('json');
        if (dependencies.setAppPresence(stationId, user, listening)) dependencies.onStationChanged(stationId);
        return context.json({ ok: true });
      },
    )
    // Public, but a signed-in viewer is looked up anyway so the page can tell
    // whether it is showing someone their own profile.
    .get(
      '/api/profiles/:username',
      limitPerAddress('profiles', 60),
      zValidator('param', usernameParamSchema),
      async (context) => {
        const viewer = await getSessionUser(context);
        const username = context.req.valid('param').username;
        return context.json(await getUserProfile(username, viewer?.id ?? null));
      },
    )
    // Public: an OBS browser source carries no session, and everything in the
    // snapshot is already public in Destiny chat.
    .get('/api/stations/:slug/watchers', inStation, (context) =>
      context.json(watchTracker.snapshot(context.get('stationId'))),
    )
    // The UUID is the stable public source key. The row contains display
    // choices only, and both ends disable caching so a running OBS source sees
    // an admin's save without a reload.
    .get(
      '/api/watcher-embeds/:id',
      zValidator('param', idParamSchema),
      async (context) => {
        context.header('Cache-Control', 'no-store, max-age=0');
        const settings = await findWatcherEmbedSettings(context.req.valid('param').id);
        if (!settings) {
          return context.json(errorBody('WATCHER_EMBED_NOT_FOUND', 'That watcher source does not exist.'), 404);
        }
        return context.json(settings);
      },
    )
    .get('/api/me', async (context) => {
      const user = await getSessionUser(context);
      return context.json({
        me: toStationUser(user),
        listenerCount: dependencies.listenerCount(),
        stations: user ? await stationAccessOf(user) : { owned: [], canCreate: false, moderated: [] },
        tunedStation: user ? await tunedStationOf(user) : null,
        inQueue: user ? await isInQueue(user.id) : false,
      });
    })
    .get('/api/stations', async (context) => {
      const stations = await listStations();
      return context.json({
        stations: stations.map(({ id, ...station }) => {
          const { count, site, stream } = listenersView(audience(id));
          return { ...station, listenerCount: count, site, stream };
        }),
      });
    })
    .post('/api/stations', requireUser, zValidator('json', createStationSchema), async (context) => {
      const station = await createStation(context.req.valid('json'), context.get('user'));
      captureServerEvent(context.get('user').id, 'station_created', { slug: station.slug });
      return context.json(station, 201);
    })
    .delete('/api/stations/:slug', requireStationOwner, async (context) => {
      const stationId = context.get('stationId');
      await deleteStation(stationId);
      dependencies.onStationDeleted(stationId);
      captureServerEvent(context.get('user').id, 'station_deleted', { slug: context.req.param('slug') });
      return context.json({ ok: true });
    })
    .get(
      '/api/history',
      limitPerAddress('history', 60),
      zValidator('query', historyQuerySchema),
      async (context) => {
        const { limit, page, q, genre, station } = context.req.valid('query');
        const scope = await stationScope(station);
        return context.json(
          await listHistory({ limit, page, search: q, genre, stationId: scope?.id ?? null }),
        );
      },
    )
    // The archive from QueUp. Public like the station's own history, and paged the
    // same way, because it holds every play the station made before this one
    // existed.
    .get(
      '/api/history/legacy',
      limitPerAddress('history', 60),
      zValidator('query', historyQuerySchema),
      async (context) => {
        const { limit, page, q, genre } = context.req.valid('query');
        return context.json(await listLegacyHistory({ limit, page, search: q, genre }));
      },
    )
    // The archive's own stats, apart from the stations': its names and votes are QueUp's.
    .get(
      '/api/archive/stats',
      limitPerAddress('stats', 60),
      zValidator('query', archiveStatsQuerySchema),
      async (context) => {
        const { year, month } = context.req.valid('query');
        return context.json(await getArchiveStats({ year: year ?? null, month: month ?? null }));
      },
    )
    // One track, and whoever published it. Public, like the history they are
    // reached from, and keyed by the provider's own id so that a track only the
    // QueUp archive remembers has a page too.
    .get(
      '/api/tracks/:provider/:providerMediaId',
      limitPerAddress('catalogue', 60),
      zValidator('param', trackParamSchema),
      async (context) => {
        const { provider, providerMediaId } = context.req.valid('param');
        return context.json(await getTrackDetail(provider, providerMediaId));
      },
    )
    .get(
      '/api/artists/:provider/:providerArtistId',
      limitPerAddress('catalogue', 60),
      zValidator('param', artistParamSchema),
      async (context) => {
        const { provider, providerArtistId } = context.req.valid('param');
        return context.json(await getArtistDetail(provider, providerArtistId));
      },
    )
    .get(
      '/api/stats',
      limitPerAddress('stats', 60),
      zValidator('query', statsQuerySchema),
      async (context) => {
        const { year, month, station } = context.req.valid('query');
        return context.json(
          await getCommunityStats(
            undefined,
            { year: year ?? null, month: month ?? null },
            await stationScope(station),
          ),
        );
      },
    )
    .get(
      '/api/playlists',
      requireUser,
      zValidator('query', playlistListQuerySchema),
      async (context) =>
        context.json(
          await listPlaylists(
            context.get('user').id,
            context.req.valid('query').mediaIds,
          ),
        ),
    )
    .get(
      '/api/playlists/:id',
      requireUser,
      zValidator('param', idParamSchema),
      zValidator('query', playlistPageSchema),
      async (context) =>
        context.json(
          await getPlaylist(context.req.valid('param').id, context.get('user').id, undefined, context.req.valid('query')),
        ),
    )
    // A library moved over from QueUp or YouTube Music, exported by one of the
    // snippets under `public/` in the owner's own browser and sent by the
    // import page in parts. It costs provider lookups, so it is limited like
    // the other import routes; the page waits out a refusal and carries on.
    .post(
      '/api/playlists/import',
      requireUser, countsAsActivity,
      limitPerUser('playlist-import', 5),
      zValidator('json', playlistImportSchema),
      async (context) => {
        const request = context.req.valid('json');
        const imported = await importPlaylists(request, context.get('user').id);
        captureServerEvent(context.get('user').id, 'playlists_imported', {
          source: request.source,
          playlists: imported.playlists.length,
          saved: imported.playlists.reduce((total, entry) => total + entry.saved, 0),
          skipped: imported.playlists.reduce((total, entry) => total + entry.skipped.length, 0),
        });
        return context.json(imported);
      },
    )
    .post(
      '/api/playlists',
      requireUser, countsAsActivity,
      zValidator('json', personalPlaylistSchema),
      async (context) => {
        const id = await createPlaylist(
          context.req.valid('json').name,
          context.get('user').id,
        );
        captureServerEvent(context.get('user').id, 'personal_playlist_created');
        return context.json({ id }, 201);
      },
    )
    .patch(
      '/api/playlists/:id',
      requireUser, countsAsActivity,
      zValidator('param', idParamSchema),
      zValidator('json', personalPlaylistSchema),
      async (context) => {
        await renamePlaylist(
          context.req.valid('param').id,
          context.req.valid('json').name,
          context.get('user').id,
        );
        return context.json({ ok: true });
      },
    )
    .delete(
      '/api/playlists/:id',
      requireUser, countsAsActivity,
      zValidator('param', idParamSchema),
      async (context) => {
        await deletePlaylist(context.req.valid('param').id, context.get('user').id);
        return context.json({ ok: true });
      },
    )
    .post(
      '/api/playlists/:id/tracks',
      requireUser, countsAsActivity,
      limitPerUser('lookup', 20),
      zValidator('param', idParamSchema),
      zValidator('json', submitRequestSchema),
      async (context) => {
        const saved = await addPlaylistTrackByUrl(
          context.req.valid('param').id,
          context.req.valid('json').url,
          context.get('user').id,
        );
        captureServerEvent(context.get('user').id, 'track_saved_to_playlist');
        return context.json(saved, 201);
      },
    )
    .put(
      '/api/playlists/:id/tracks/:mediaId',
      requireUser, countsAsActivity,
      zValidator('param', playlistTrackParamSchema),
      async (context) => {
        const { id, mediaId } = context.req.valid('param');
        await addPlaylistTrack(id, mediaId, context.get('user').id);
        captureServerEvent(context.get('user').id, 'track_saved_to_playlist');
        return context.json({ ok: true });
      },
    )
    .delete(
      '/api/playlists/:id/tracks/:mediaId',
      requireUser, countsAsActivity,
      zValidator('param', playlistTrackParamSchema),
      async (context) => {
        const { id, mediaId } = context.req.valid('param');
        await removePlaylistTrack(id, mediaId, context.get('user').id);
        return context.json({ ok: true });
      },
    )
    // Saving a track out of the QueUp archive. Unlike the route above it may
    // have to ask a provider first, because the archive holds no media rows, so
    // it is limited like everything else that spends a lookup.
    .put(
      '/api/playlists/:id/legacy/:sourceId',
      requireUser, countsAsActivity,
      limitPerUser('legacy-save', 30),
      zValidator('param', legacyTrackParamSchema),
      async (context) => {
        const { id, sourceId } = context.req.valid('param');
        const saved = await addLegacyPlayToPlaylist(id, sourceId, context.get('user').id);
        captureServerEvent(context.get('user').id, 'track_saved_to_playlist', {
          source: 'queup_archive',
        });
        return context.json(saved);
      },
    )
    // Some of the caller's own tracks to a new place in their playlist: one
    // row's move buttons or a drag, or a selection to the top or bottom.
    .patch(
      '/api/playlists/:id/order',
      requireUser, countsAsActivity,
      zValidator('param', idParamSchema),
      zValidator('json', playlistMoveSchema),
      async (context) => {
        const { mediaIds, to } = context.req.valid('json');
        await movePlaylistTracks(context.req.valid('param').id, mediaIds, to, context.get('user').id);
        return context.json({ ok: true });
      },
    )
    // Tracks out of the caller's playlist at once, all or none.
    .post(
      '/api/playlists/:id/tracks/remove',
      requireUser, countsAsActivity,
      zValidator('param', idParamSchema),
      zValidator('json', playlistTracksSchema),
      async (context) => {
        const { mediaIds } = context.req.valid('json');
        await removePlaylistTracks(context.req.valid('param').id, mediaIds, context.get('user').id);
        return context.json({ ok: true });
      },
    )
    .post(
      '/api/stations/:slug/playlists/:id/tracks/:mediaId/queue',
      requireUser, countsAsActivity,
      inStation,
      zValidator('param', playlistTrackParamSchema.extend({ slug: z.string() })),
      zValidator('query', queuePlacementSchema),
      async (context) => {
        const { id, mediaId } = context.req.valid('param');
        const queued = await queuePlaylistTrack(
          context.get('stationId'),
          id,
          mediaId,
          context.get('user'),
          undefined,
          { next: context.req.valid('query').next === '1' },
        );
        captureServerEvent(context.get('user').id, 'saved_track_requested', {
          provider: queued.provider,
          duration_seconds: queued.durationSeconds,
        });
        dependencies.onStationChanged(context.get('stationId'));
        return context.json({ id: queued.id }, 201);
      },
    )
    .post(
      '/api/stations/:slug/playlists/:id/queue',
      requireUser, countsAsActivity,
      inStation,
      limitPerUser('playlist-import', 5),
      zValidator('param', idParamSchema.extend({ slug: z.string() })),
      zValidator('query', queueJobQuerySchema),
      zValidator('json', playlistQueueSchema),
      async (context) => {
        const source = await playlistQueueSource(
          context.req.valid('param').id,
          context.get('user'),
          undefined,
          context.req.valid('json').mediaIds,
        );
        const started = await startQueueJob(context.get('stationId'), context.get('user'), source, {
          confirmed: context.req.valid('query').confirm === '1',
          next: context.req.valid('query').next === '1',
          notify: dependencies.onStationChanged,
        });
        if (started.status === 'started') {
          captureServerEvent(context.get('user').id, 'personal_playlist_queued', {
            tracks: started.total,
            selected: context.req.valid('json').mediaIds !== undefined,
          });
        }
        return context.json(started);
      },
    )
    .post(
      '/api/stations/:slug/queue',
      requireUser, countsAsActivity,
      inStation,
      limitPerUser('lookup', 20),
      zValidator('json', submitRequestSchema),
      zValidator('query', queuePlacementSchema),
      async (context) => {
        const { url } = context.req.valid('json');
        const queued = await enqueueMedia(context.get('stationId'), url, context.get('user'), undefined, {
          next: context.req.valid('query').next === '1',
        });
        captureServerEvent(context.get('user').id, 'track_requested', {
          provider: queued.provider,
          duration_seconds: queued.durationSeconds,
        });
        dependencies.onStationChanged(context.get('stationId'));
        return context.json({ id: queued.id }, 201);
      },
    )
    // Requesting a track out of the QueUp archive. The archive holds a provider
    // id rather than a link, so this resolves one and then goes through the
    // station's ordinary request path, rules and cooldown included.
    .post(
      '/api/stations/:slug/queue/legacy/:sourceId',
      requireUser, countsAsActivity,
      inStation,
      limitPerUser('lookup', 20),
      zValidator('param', legacySourceParamSchema.extend({ slug: z.string() })),
      zValidator('query', queuePlacementSchema),
      async (context) => {
        const queued = await enqueueLegacyPlay(
          context.get('stationId'),
          context.req.valid('param').sourceId,
          context.get('user'),
          undefined,
          { next: context.req.valid('query').next === '1' },
        );
        captureServerEvent(context.get('user').id, 'track_requested', {
          provider: queued.provider,
          duration_seconds: queued.durationSeconds,
          source: 'queup_archive',
        });
        dependencies.onStationChanged(context.get('stationId'));
        return context.json({ id: queued.id }, 201);
      },
    )
    .post(
      '/api/queue/:id/vote',
      requireUser, countsAsActivity,
      zValidator('param', idParamSchema),
      zValidator('json', voteSchema),
      async (context) => {
        const { id } = context.req.valid('param');
        const { value } = context.req.valid('json');
        const stationId = await stationOfQueueItem(id);
        await voteOnCurrentTrack(
          id,
          value,
          context.get('user'),
          dependencies.eligibleVoterCount(stationId),
        );
        captureServerEvent(context.get('user').id, 'track_vote_changed', {
          vote: value === 1 ? 'up' : value === -1 ? 'down' : 'cleared',
        });
        dependencies.onStationChanged(stationId);
        return context.json({ ok: true });
      },
    )
    .get(
      '/api/search',
      requireUser,
      limitPerUser('search', 10),
      zValidator('query', searchSchema),
      async (context) => {
        const { q, provider } = context.req.valid('query');
        const env = getEnv();
        const { youtubeUnits: searchUnits, ...found } = await searchMedia(q, 15, provider, {
          mode: env.YOUTUBE_SEARCH,
          apiKey: env.YOUTUBE_API_KEY,
        });
        // HD or SD and the countries it plays in, for every YouTube result: one quota unit a search.
        const { results, youtubeUnits } = await withYouTubeDetails(found.results, env.YOUTUBE_API_KEY);
        await recordLookupUsage(context.get('user').id, { checks: 0, youtubeUnits: searchUnits + youtubeUnits });
        return context.json({ ...found, results });
      },
    )
    // Queueing here while queued in another station asks first: this says what
    // moving would bring and leave behind, and the POST does it.
    // Tuning in with nothing waiting. With tracks waiting elsewhere it is
    // refused, and the queue move below is how to bring them along.
    .put('/api/stations/:slug/tune-in', requireUser, countsAsActivity, inStation, async (context) => {
      await tuneIn(context.get('stationId'), context.get('user'));
      return context.json({ ok: true });
    })
    // Being in the rotation is its own choice, apart from listening and from
    // adding tracks: PUT takes a seat at the back, DELETE gives it up.
    .put('/api/stations/:slug/queue/seat', requireUser, countsAsActivity, inStation, async (context) => {
      await joinQueue(context.get('stationId'), context.get('user'));
      dependencies.onStationChanged(context.get('stationId'));
      return context.json({ ok: true });
    })
    .delete('/api/stations/:slug/queue/seat', requireUser, countsAsActivity, inStation, async (context) => {
      await leaveQueue(context.get('stationId'), context.get('user'));
      dependencies.onStationChanged(context.get('stationId'));
      return context.json({ ok: true });
    })
    // Answering "Keep my spot?": counting as activity is all it does, which
    // closes the question and puts them back in turn.
    .post('/api/stations/:slug/queue/still-here', requireUser, countsAsActivity, inStation, async (context) => {
      dependencies.onStationChanged(context.get('stationId'));
      return context.json({ ok: true });
    })
    .get('/api/stations/:slug/queue/move', requireUser, inStation, async (context) =>
      context.json(await planQueueMove(context.get('stationId'), context.get('user'))),
    )
    .post('/api/stations/:slug/queue/move', requireUser, countsAsActivity, inStation, async (context) => {
      const plan = await moveQueue(context.get('stationId'), context.get('user'));
      captureServerEvent(context.get('user').id, 'queue_moved', {
        moved: plan.tracks.filter((track) => track.refused === null).length,
        left: plan.tracks.filter((track) => track.refused !== null).length,
      });
      dependencies.onStationChanged(context.get('stationId'));
      const left = plan.from ? await findStationIdBySlug(plan.from.slug) : null;
      if (left) dependencies.onStationChanged(left);
      return context.json(plan);
    })
    .post(
      '/api/stations/:slug/queue/playlist',
      requireUser, countsAsActivity,
      inStation,
      limitPerUser('playlist-import', 5),
      zValidator('json', playlistSchema),
      zValidator('query', queueJobQuerySchema),
      async (context) => {
        const source = await providerPlaylistSource(context.req.valid('json').url);
        const started = await startQueueJob(context.get('stationId'), context.get('user'), source, {
          confirmed: context.req.valid('query').confirm === '1',
          next: context.req.valid('query').next === '1',
          notify: dependencies.onStationChanged,
        });
        if (started.status === 'started') {
          captureServerEvent(context.get('user').id, 'playlist_imported', { tracks: started.total });
        }
        return context.json(started);
      },
    )
    // Taking back one's own waiting tracks, one or a selection: all of them or
    // none, and one broadcast either way.
    .post('/api/queue/withdraw', requireUser, countsAsActivity, zValidator('json', withdrawTracksSchema), async (context) => {
      const { ids } = context.req.valid('json');
      const stationId = await withdrawQueuedTracks(ids, context.get('user'));
      captureServerEvent(context.get('user').id, 'queue_track_withdrawn', { tracks: ids.length });
      dependencies.onStationChanged(stationId);
      return context.json({ ok: true });
    })
    // The requester's own skip. Anyone signed in may ask; the station checks
    // that the track is theirs and still playing.
    .post(
      '/api/queue/:id/skip',
      requireUser, countsAsActivity,
      zValidator('param', idParamSchema),
      async (context) => {
        const stationId = await skipOwnTrack(context.req.valid('param').id, context.get('user'));
        captureServerEvent(context.get('user').id, 'own_track_skipped');
        dependencies.onStationChanged(stationId);
        return context.json({ ok: true });
      },
    )
    // A notice belongs to one person, so reading it changes nothing anyone
    // else is looking at and no station broadcast is worth waking for it.
    .delete(
      '/api/queue/:id/notice',
      requireUser,
      zValidator('param', idParamSchema),
      async (context) => {
        await dismissQueueNotice(context.req.valid('param').id, context.get('user'));
        return context.json({ ok: true });
      },
    )
    // Like a notice, a finished playlist job is one listener's own news.
    .delete(
      '/api/queue/job/:id',
      requireUser,
      zValidator('param', idParamSchema),
      (context) => {
        dismissQueueJob(context.get('user').id, context.req.valid('param').id);
        return context.json({ ok: true });
      },
    )
    // Some of the listener's own tracks, as one block, to a new place in their
    // queue: one row's move buttons, or a drag of a selection.
    .patch('/api/queue/order', requireUser, countsAsActivity, zValidator('json', moveMyTracksSchema), async (context) => {
      const { ids, to } = context.req.valid('json');
      dependencies.onStationChanged(await moveMyTracks(ids, to, context.get('user')));
      return context.json({ ok: true });
    })
    // The listener's own queue in a random order; only theirs, only what waits.
    .post('/api/queue/shuffle', requireUser, countsAsActivity, async (context) => {
      const stationId = await shuffleMyQueue(context.get('user'));
      if (stationId) dependencies.onStationChanged(stationId);
      return context.json({ ok: true });
    })
    .patch(
      '/api/stations/:slug/queue/station-order',
      requireStationModerator, countsAsActivity,
      zValidator('json', reorderSchema),
      async (context) => {
        await reorderStationQueue(
          context.get('stationId'),
          context.req.valid('json').orderedIds,
          context.get('user'),
        );
        captureServerEvent(context.get('user').id, 'station_queue_reordered');
        dependencies.onStationChanged(context.get('stationId'));
        return context.json({ ok: true });
      },
    )
    .post(
      '/api/users/:id/clear-queue',
      requireAdmin,
      zValidator('param', idParamSchema),
      zValidator('json', clearQueueSchema),
      async (context) => {
        const removed = await clearUserQueue(
          context.req.valid('param').id,
          context.req.valid('json').reason,
          context.get('user'),
        );
        captureServerEvent(context.get('user').id, 'user_queue_cleared', { removed });
        dependencies.onStationChanged();
        return context.json({ removed });
      },
    )
    .post(
      '/api/queue/:id/remove',
      requireUser,
      zValidator('param', idParamSchema),
      requireStationRole('coowner', itemStation),
      zValidator('json', removeQueueItemSchema),
      async (context) => {
        const { id } = context.req.valid('param');
        const { reason } = context.req.valid('json');
        await removeQueuedTrack(id, reason, context.get('user'));
        captureServerEvent(context.get('user').id, 'queue_item_removed');
        dependencies.onStationChanged(context.get('stationId'));
        return context.json({ ok: true });
      },
    )
    // Taking someone out of the rotation, not a track out of the queue: their
    // own queue stays, and they can join again.
    .post(
      '/api/queue/:id/kick',
      requireUser,
      zValidator('param', idParamSchema),
      requireStationRole('mod', itemStation),
      zValidator('json', removeQueueItemSchema),
      async (context) => {
        const { id } = context.req.valid('param');
        await kickFromQueue(id, context.req.valid('json').reason, context.get('user'));
        captureServerEvent(context.get('user').id, 'listener_kicked_from_queue');
        dependencies.onStationChanged(context.get('stationId'));
        return context.json({ ok: true });
      },
    )
    // A finished play taken out of the history after the fact, by the mods of
    // the station it played on. Undone from the mod log.
    .post(
      '/api/queue/:id/hide',
      requireUser,
      zValidator('param', idParamSchema),
      requireStationRole('mod', itemStation),
      zValidator('json', hidePlaySchema),
      async (context) => {
        await hidePlay(context.req.valid('param').id, context.req.valid('json').reason, context.get('user'));
        captureServerEvent(context.get('user').id, 'play_hidden');
        dependencies.onStationChanged(context.get('stationId'));
        return context.json({ ok: true });
      },
    )
    .post(
      '/api/history/legacy/:sourceId/hide',
      requireAdmin,
      zValidator('param', legacySourceParamSchema),
      zValidator('json', hidePlaySchema),
      async (context) => {
        await hideArchivePlay(context.req.valid('param').sourceId, context.req.valid('json').reason, context.get('user'));
        captureServerEvent(context.get('user').id, 'archive_play_hidden');
        return context.json({ ok: true });
      },
    )
    .post(
      '/api/queue/:id/block',
      requireUser,
      zValidator('param', idParamSchema),
      requireStationRole('mod', itemStation),
      zValidator('json', blockMediaSchema),
      async (context) => {
        const { id } = context.req.valid('param');
        await blockQueueItemMedia(id, context.req.valid('json'), context.get('user'));
        captureServerEvent(context.get('user').id, 'media_blocked');
        dependencies.onStationChanged(context.get('stationId'));
        return context.json({ ok: true });
      },
    )
    // Off air and back. The station's owner and mods can, since it is the
    // thing they do at the end of a session rather than a setting.
    .put(
      '/api/stations/:slug/on-air',
      requireStationModerator,
      zValidator('json', onAirSchema),
      async (context) => {
        const { onAir } = context.req.valid('json');
        await setOnAir(context.get('stationId'), onAir, context.get('user'));
        captureServerEvent(context.get('user').id, onAir ? 'station_on_air' : 'station_off_air');
        dependencies.onStationChanged(context.get('stationId'));
        return context.json({ onAir });
      },
    )
    .post(
      '/api/stations/:slug/current/skip',
      requireStationModerator,
      zValidator('json', removeQueueItemSchema),
      async (context) => {
        const { reason } = context.req.valid('json');
        await skipCurrentTrack(context.get('stationId'), reason, context.get('user'));
        captureServerEvent(context.get('user').id, 'track_skipped');
        dependencies.onStationChanged(context.get('stationId'));
        return context.json({ ok: true });
      },
    )
    .patch(
      '/api/stations/:slug/settings',
      requireStationCoowner,
      zValidator('json', stationSettingsSchema),
      async (context) => {
        const patch = context.req.valid('json');
        await updateStationSettings(context.get('stationId'), patch, context.get('user'));
        captureServerEvent(context.get('user').id, 'station_settings_changed', {
          fields: Object.keys(patch).join(','),
        });
        dependencies.onStationChanged(context.get('stationId'));
        return context.json({ ok: true });
      },
    )
    .get('/api/stations/:slug/rules', inStation, async (context) =>
      context.json({ rules: await listRules(context.get('stationId')) }),
    )
    .get(
      '/api/rules/:id/entries',
      requireUser,
      zValidator('param', idParamSchema),
      requireRuleEditor(ruleParam),
      async (context) =>
        context.json({ entries: await listRuleEntries(context.req.valid('param').id) }),
    )
    // Blocking something before anyone requests it. It costs a provider lookup,
    // so it is limited like every other route that spends one.
    .post(
      '/api/rules/:id/entries',
      requireUser,
      zValidator('param', idParamSchema),
      requireRuleEditor(ruleParam),
      limitPerUser('lookup', 20),
      zValidator('json', blockByUrlSchema),
      async (context) => {
        const { id } = context.req.valid('param');
        const { url, entryType, note } = context.req.valid('json');
        const blocked = await blockMediaByUrl(
          context.get('stationId'),
          url,
          { ruleIds: [id], entryType, note },
          context.get('user'),
        );
        captureServerEvent(context.get('user').id, 'media_blocked', {
          entry_type: entryType,
          source: 'link',
        });
        // Every station enforcing the rule may have lost a queued track.
        dependencies.onStationChanged();
        return context.json(blocked, 201);
      },
    )
    .post(
      '/api/stations/:slug/rules',
      requireStationCoowner,
      zValidator('json', ruleSchema),
      async (context) => {
        const id = await createRule(
          context.get('stationId'),
          context.req.valid('json'),
          context.get('user'),
        );
        captureServerEvent(context.get('user').id, 'rule_created');
        dependencies.onStationChanged(context.get('stationId'));
        return context.json({ id });
      },
    )
    .patch(
      '/api/stations/:slug/rules/order',
      requireStationCoowner,
      zValidator('json', reorderSchema),
      async (context) => {
        await reorderRules(context.get('stationId'), context.req.valid('json').orderedIds);
        dependencies.onStationChanged(context.get('stationId'));
        return context.json({ ok: true });
      },
    )
    .patch(
      '/api/rules/:id',
      requireUser,
      zValidator('param', idParamSchema),
      requireStationRole('coowner', ruleStation),
      zValidator('json', ruleUpdateSchema),
      async (context) => {
        await updateRule(context.req.valid('param').id, context.req.valid('json'));
        // Followers show the rule too.
        dependencies.onStationChanged();
        return context.json({ ok: true });
      },
    )
    .delete(
      '/api/rules/:id',
      requireUser,
      zValidator('param', idParamSchema),
      requireStationRole('coowner', ruleStation),
      async (context) => {
        await deleteRule(context.req.valid('param').id);
        dependencies.onStationChanged();
        return context.json({ ok: true });
      },
    )
    .delete(
      '/api/rules/entries/:id',
      requireUser,
      zValidator('param', idParamSchema),
      requireRuleEditor(entryRule),
      async (context) => {
        await removeRuleEntry(context.req.valid('param').id, context.get('user'));
        dependencies.onStationChanged();
        return context.json({ ok: true });
      },
    )
    // The log of a rule's list. Anyone who may edit the list may read it; only
    // the home station's owner may undo an entry in it.
    .get(
      '/api/rules/:id/changes',
      requireUser,
      zValidator('param', idParamSchema),
      requireRuleEditor(ruleParam),
      async (context) =>
        context.json({ changes: await listRuleChanges(context.req.valid('param').id) }),
    )
    .post(
      '/api/rules/changes/:id/revert',
      requireUser,
      zValidator('param', idParamSchema),
      requireStationRole('coowner', changeStation),
      async (context) => {
        await revertRuleChange(context.req.valid('param').id, context.get('user'));
        captureServerEvent(context.get('user').id, 'rule_change_reverted');
        dependencies.onStationChanged();
        return context.json({ ok: true });
      },
    )
    .get(
      '/api/rules/:id/editors',
      requireUser,
      zValidator('param', idParamSchema),
      requireStationRole('owner', ruleStation),
      async (context) =>
        context.json({ editors: await listRuleEditors(context.req.valid('param').id) }),
    )
    .post(
      '/api/rules/:id/editors',
      requireUser,
      zValidator('param', idParamSchema),
      requireStationRole('owner', ruleStation),
      zValidator('json', ruleEditorGrantSchema),
      async (context) => {
        await grantRuleEditor(
          context.req.valid('param').id,
          context.req.valid('json'),
          context.get('user'),
        );
        captureServerEvent(context.get('user').id, 'rule_editor_granted');
        return context.json({ ok: true }, 201);
      },
    )
    .delete(
      '/api/rules/editors/:id',
      requireUser,
      zValidator('param', idParamSchema),
      requireStationRole('owner', editorStation),
      async (context) => {
        await revokeRuleEditor(context.req.valid('param').id);
        return context.json({ ok: true });
      },
    )
    // Other stations' rules, for this one to follow or copy.
    .get('/api/stations/:slug/rules/shared', requireStationOwner, async (context) =>
      context.json({ rules: await listSharedRules(context.get('stationId')) }),
    )
    .put(
      '/api/stations/:slug/rules/follows/:id',
      requireUser,
      zValidator('param', ruleFollowParamSchema),
      requireStationOwner,
      async (context) => {
        await followRule(context.get('stationId'), context.req.valid('param').id);
        captureServerEvent(context.get('user').id, 'rule_followed');
        dependencies.onStationChanged(context.get('stationId'));
        return context.json({ ok: true });
      },
    )
    .delete(
      '/api/stations/:slug/rules/follows/:id',
      requireUser,
      zValidator('param', ruleFollowParamSchema),
      requireStationOwner,
      async (context) => {
        await unfollowRule(context.get('stationId'), context.req.valid('param').id);
        dependencies.onStationChanged(context.get('stationId'));
        return context.json({ ok: true });
      },
    )
    .post(
      '/api/stations/:slug/rules/copies/:id',
      requireUser,
      zValidator('param', ruleFollowParamSchema),
      requireStationOwner,
      async (context) => {
        const id = await copyRule(
          context.get('stationId'),
          context.req.valid('param').id,
          context.get('user'),
        );
        captureServerEvent(context.get('user').id, 'rule_copied');
        dependencies.onStationChanged(context.get('stationId'));
        return context.json({ id }, 201);
      },
    )
    .post('/api/me/chat-check', requireUser, limitPerUser('chat-check', 5), async (context) => {
      const user = context.get('user');
      const result = await requestChatCheck({ id: user.id, username: user.username });
      captureServerEvent(user.id, 'chat_check_requested');
      dependencies.onStationChanged();
      return context.json(result);
    })
    // Taking the station's data out of it. A browser downloads these by navigating
    // to them, so they are a plain GET with the session cookie rather than a
    // fetch, and the whole answer is one response.
    .get('/api/exports', requireAdmin, (context) => context.json({ exports: EXPORTS }))
    .get(
      '/api/exports/:dataset',
      requireAdmin,
      limitPerUser('export', 10),
      zValidator('param', exportParamSchema),
      async (context) => {
        const { dataset } = context.req.valid('param');
        const csv = await exportCsv(dataset);
        captureServerEvent(context.get('user').id, 'data_exported', {
          dataset,
          bytes: Buffer.byteLength(csv),
        });
        return new Response(csv, {
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="${exportFilename(dataset)}"`,
          },
        });
      },
    )
    .get('/api/moderation', requireAdmin, async (context) => context.json(await getModerationLog()))
    // Undoing a hide: one station's mods for that station's entries, admins for
    // the rest (the QueUp archive has no station).
    .post(
      '/api/moderation/:id/unhide',
      requireUser,
      zValidator('param', idParamSchema),
      async (context, next) => {
        const stationId = await stationOfModerationEntry(context.req.valid('param').id);
        if (stationId !== null) return requireStationRole('mod', async () => stationId)(context, next);
        if (context.get('user').role !== 'admin') {
          return context.json(errorBody('ADMIN_REQUIRED', 'Only admins can do that.'), 403);
        }
        await next();
      },
      async (context) => {
        const restored = await unhidePlays(context.req.valid('param').id, context.get('user'));
        captureServerEvent(context.get('user').id, 'plays_unhidden', { restored });
        const stationId: string | undefined = context.get('stationId');
        if (stationId) dependencies.onStationChanged(stationId);
        return context.json({ restored });
      },
    )
    // Provider lookups against YouTube's daily budget, for the admin page's quota monitor.
    .get('/api/quota', requireAdmin, async (context) => context.json(await lookupQuotaReport()))
    .get('/api/operations', requireAdmin, async (context) =>
      context.json({
        ...dependencies.operationsSnapshot(),
        storage: await getStorageSnapshot(),
      }),
    )
    .get('/api/stations/:slug/stream-watch', requireStationCoowner, async (context) =>
      context.json(await watchTracker.status(context.get('stationId'))),
    )
    // An owner's saved overlay look. It belongs to them rather than to the
    // station: the overlay's URL names the station, and the look travels with them.
    .get('/api/stations/:slug/watcher-embed', requireStationCoowner, async (context) => {
      context.header('Cache-Control', 'no-store, max-age=0');
      return context.json(await getOrCreateWatcherEmbedSettings(context.get('user').id));
    })
    .patch(
      '/api/stations/:slug/watcher-embed',
      requireStationCoowner,
      zValidator('json', watcherEmbedSchema),
      async (context) => {
        const patch = context.req.valid('json');
        const settings = await updateWatcherEmbedSettings(context.get('user').id, patch);
        captureServerEvent(context.get('user').id, 'watcher_embed_settings_changed', {
          fields: Object.keys(patch).join(','),
        });
        return context.json(settings);
      },
    )
    .patch(
      '/api/stations/:slug/stream-watch',
      requireStationCoowner,
      zValidator('json', streamWatchSchema),
      async (context) => {
        const settings = await updateStreamWatchSettings(
          context.get('stationId'),
          context.req.valid('json'),
          context.get('user').id,
        );
        await watchTracker.refresh();
        captureServerEvent(context.get('user').id, 'stream_watch_changed', {
          enabled: settings.enabled,
          platform: settings.platform,
        });
        return context.json(await watchTracker.status(context.get('stationId')));
      },
    )
    .get('/api/stations/:slug/regions', requireStationCoowner, async (context) =>
      context.json({ regions: await listPlaybackRegions() }),
    )
    .get('/api/admins', requireAdmin, async (context) => context.json({ admins: await listAdmins() }))
    .get('/api/users', requireAdmin, async (context) =>
      context.json({ users: await listUsers(context.req.query('search')?.trim() || undefined) }),
    )
    .patch(
      '/api/users/:id/role',
      requireAdmin,
      zValidator('param', idParamSchema),
      zValidator('json', userRoleSchema),
      async (context) => {
        await setUserRole(context.req.valid('param').id, context.req.valid('json').role);
        captureServerEvent(context.get('user').id, 'user_role_changed');
        return context.json({ ok: true });
      },
    )
    // The whitelist of who may create a station. Only a site admin keeps it.
    .patch(
      '/api/users/:id/station-creator',
      requireAdmin,
      zValidator('param', idParamSchema),
      zValidator('json', stationCreatorSchema),
      async (context) => {
        await setStationCreator(
          context.req.valid('param').id,
          context.req.valid('json').canCreateStations,
        );
        captureServerEvent(context.get('user').id, 'station_creator_changed');
        return context.json({ ok: true });
      },
    )
    // Public: who a listener can message about this station.
    .get('/api/stations/:slug/staff', inStation, async (context) =>
      context.json({ staff: await listStationStaff(context.get('stationId')) }),
    )
    // The station's part of the mod log, for its own mods.
    .get('/api/stations/:slug/moderation', requireStationModerator, async (context) =>
      context.json(await getModerationLog(100, undefined, context.get('stationId'))),
    )
    // The blocklists the caller can block under here, for blocking from the history.
    .get('/api/stations/:slug/block-rules', requireStationModerator, async (context) =>
      context.json({ rules: await blockRulesFor(context.get('user'), context.get('stationId')) }),
    )
    // Who owns a station is the site's call, not the station's.
    .put(
      '/api/stations/:slug/owners/:username',
      requireAdmin,
      zValidator('param', stationMemberParamSchema),
      zValidator('json', stationOwnerSchema),
      async (context) => {
        const stationId = await slugStation(context);
        await setStationOwner(
          stationId,
          context.req.valid('param').username,
          context.req.valid('json').owner,
          context.get('user'),
        );
        captureServerEvent(context.get('user').id, 'station_owner_changed');
        dependencies.onStationChanged(stationId);
        return context.json({ ok: true });
      },
    )
    .get('/api/stations/:slug/moderators', requireStationOwner, async (context) =>
      context.json({ moderators: await listStationModerators(context.get('stationId')) }),
    )
    .put(
      '/api/stations/:slug/moderators/:username',
      requireUser,
      zValidator('param', stationMemberParamSchema),
      requireStationOwner,
      zValidator('json', stationModeratorSchema),
      async (context) => {
        await setStationModerator(
          context.get('stationId'),
          context.req.valid('param').username,
          context.req.valid('json').role,
          context.get('user'),
        );
        captureServerEvent(context.get('user').id, 'station_moderator_changed');
        dependencies.onStationChanged(context.get('stationId'));
        return context.json({ ok: true });
      },
    );

  return routes;
}

export type AppType = ReturnType<typeof createApp>;
