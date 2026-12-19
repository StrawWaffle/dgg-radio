import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from './auth';

process.env.DATABASE_URL ??= 'postgresql://unused';
process.env.APP_ORIGIN ??= 'http://localhost:4321';
process.env.DGG_CLIENT_ID ??= 'test-client';
process.env.DGG_CLIENT_SECRET ??= 'test-secret';
process.env.DGG_REDIRECT_URI ??= 'http://localhost:4321/auth/callback';
process.env.YOUTUBE_API_KEY ??= 'test-youtube-key';

vi.mock('./auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./auth')>()),
  getSessionUser: vi.fn(),
  createAuthorizationUrl: vi.fn(),
  completeAuthorization: vi.fn(),
  createEmbedToken: vi.fn(async () => ({ token: 'embed-token-0123456789abcdef', expiresAt: new Date('2027-01-02T00:00:00.000Z') })),
  listEmbedSites: vi.fn(async () => []),
  revokeEmbedSite: vi.fn(async () => {}),
}));

vi.mock('./station', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./station')>()),
  stationOfQueueItem: vi.fn().mockResolvedValue('00000000-0000-4000-8000-000000000001'),
  blockQueueItemMedia: vi.fn(),
  isInQueue: vi.fn().mockResolvedValue(false),
  kickFromQueue: vi.fn(),
  removeQueuedTrack: vi.fn(),
  reorderStationQueue: vi.fn(),
  skipCurrentTrack: vi.fn(),
  skipOwnTrack: vi.fn(),
  updateStationSettings: vi.fn(),
  voteOnCurrentTrack: vi.fn(),
  withdrawQueuedTracks: vi.fn().mockResolvedValue('00000000-0000-4000-8000-000000000001'),
  moveMyTracks: vi.fn().mockResolvedValue('00000000-0000-4000-8000-000000000001'),
  recordActivity: vi.fn().mockResolvedValue(null),
  enqueueMedia: vi.fn().mockResolvedValue({ id: '00000000-0000-4000-8000-000000000002', provider: 'youtube', durationSeconds: 200 }),
  joinQueue: vi.fn(),
  leaveQueue: vi.fn(),
  tuneIn: vi.fn(),
  moveQueue: vi.fn().mockResolvedValue({ from: null, tracks: [] }),
  shuffleMyQueue: vi.fn().mockResolvedValue('00000000-0000-4000-8000-000000000001'),
  getStationSnapshot: vi.fn().mockResolvedValue({ revision: 1 }),
}));

vi.mock('./legacy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./legacy')>()),
  enqueueLegacyPlay: vi.fn().mockResolvedValue({ id: '00000000-0000-4000-8000-000000000002', provider: 'youtube', durationSeconds: 200 }),
}));

vi.mock('./rules', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./rules')>()),
  reorderRules: vi.fn(),
}));

vi.mock('./stations', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./stations')>()),
  stationRoleOf: vi.fn(),
  stationAccessOf: vi.fn().mockResolvedValue({ owned: [{ slug: 'late-night', name: 'Late Night' }], canCreate: false }),
  setStationModerator: vi.fn(),
  deleteStation: vi.fn(),
  tunedStationOf: vi.fn().mockResolvedValue({ slug: 'late-night', name: 'Late Night' }),
  findStationIdBySlug: vi.fn().mockResolvedValue('00000000-0000-4000-8000-000000000001'),
  stationRevisionBySlug: vi.fn(),
}));

vi.mock('./admins', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./admins')>()),
  listUsers: vi.fn().mockResolvedValue([]),
  setStationCreator: vi.fn(),
  setUserRole: vi.fn(),
}));

vi.mock('./media', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./media')>()),
  searchMedia: vi.fn().mockResolvedValue({ results: [], youtube: 'ok', youtubeUnits: 0 }),
}));

vi.mock('./queue-jobs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./queue-jobs')>()),
  dismissQueueJob: vi.fn(),
  startQueueJob: vi.fn(),
  providerPlaylistSource: vi.fn(),
}));

vi.mock('./storage', () => ({
  getStorageSnapshot: vi.fn(),
}));

vi.mock('./playlists', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./playlists')>()),
  addPlaylistTrackByUrl: vi.fn(),
  createPlaylist: vi.fn(),
  movePlaylistTracks: vi.fn(),
  playlistQueueSource: vi.fn(),
  queuePlaylistTrack: vi.fn(),
  removePlaylistTracks: vi.fn(),
  importPlaylists: vi.fn().mockResolvedValue({ playlists: [] }),
  renamePlaylist: vi.fn(),
  deletePlaylist: vi.fn(),
  addPlaylistTrack: vi.fn(),
  removePlaylistTrack: vi.fn(),
  addLegacyPlayToPlaylist: vi.fn().mockResolvedValue({}),
  listPlaylists: vi.fn().mockResolvedValue({ playlists: [] }),
}));

vi.mock('./watcher-embeds', () => ({
  findWatcherEmbedSettings: vi.fn(),
  getOrCreateWatcherEmbedSettings: vi.fn(),
  updateWatcherEmbedSettings: vi.fn(),
}));

const { completeAuthorization, createAuthorizationUrl, createEmbedToken, getSessionUser, revokeEmbedSite } = await import('./auth');
const { setUserRole } = await import('./admins');
const { reorderRules } = await import('./rules');
const { getStorageSnapshot } = await import('./storage');
const { dismissQueueJob } = await import('./queue-jobs');
const { resetRateLimits } = await import('./rate-limit');
const {
  addPlaylistTrackByUrl,
  createPlaylist,
  movePlaylistTracks,
  PlaylistError,
  playlistQueueSource,
  queuePlaylistTrack,
  removePlaylistTracks,
} = await import('./playlists');
const { startQueueJob } = await import('./queue-jobs');
const {
  findStationIdBySlug,
  MAIN_STATION_ID,
  stationRevisionBySlug,
  stationRoleOf,
  setStationModerator,
  deleteStation,
} = await import('./stations');
const { setStationCreator } = await import('./admins');
const {
  findWatcherEmbedSettings,
  getOrCreateWatcherEmbedSettings,
  updateWatcherEmbedSettings,
} = await import('./watcher-embeds');
const {
  blockQueueItemMedia,
  kickFromQueue,
  removeQueuedTrack,
  reorderStationQueue,
  skipCurrentTrack,
  skipOwnTrack,
  StationError,
  updateStationSettings,
  voteOnCurrentTrack,
  withdrawQueuedTracks,
  moveMyTracks,
  recordActivity,
} = await import('./station');
const { importPlaylists } = await import('./playlists');
const { createApp } = await import('./app');
const { listenersTag } = await import('./presence');

const USER_ID = '00000000-0000-4000-8000-000000000001';
const QUEUE_ID = '00000000-0000-4000-8000-000000000002';
const RULE_ID = '00000000-0000-4000-8000-000000000003';
const PLAYLIST_ID = '00000000-0000-4000-8000-000000000004';
const MEDIA_ID = '00000000-0000-4000-8000-000000000005';

const watcherEmbedSettings = {
  ownerId: USER_ID,
  show: 'speakers' as const,
  window: 10,
  max: 12,
  layout: 'float' as const,
  names: 'under' as const,
  enter: 'fade' as const,
  motion: 'drift' as const,
  color: 'flair' as const,
  speed: 100,
  size: 100,
  roam: 100,
  inset: 4,
  updatedAt: '2026-09-05T21:00:00.000Z',
};

function user(role: AuthenticatedUser['role']): AuthenticatedUser {
  return {
    id: USER_ID,
    dggUserId: 'dgg-user',
    username: 'radio_user',
    avatarUrl: null,
    role,
    team: null,
    flair: null,
    topEmote: null,
    dggRoles: [],
    dggFeatures: [],
  };
}

function request(path: string, method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', body: unknown) {
  return app.request(path, {
    method,
    headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:4321' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const storageSnapshot = {
  databaseBytes: 12_582_912,
  groups: [
    {
      name: 'Track catalogue and provider cache',
      tables: ['media', 'media_lookups', 'playback_regions'],
      rowCount: 412,
      tableBytes: 4_194_304,
      indexBytes: 1_048_576,
      totalBytes: 5_242_880,
      share: 5_242_880 / 12_582_912,
    },
  ],
};
vi.mocked(getStorageSnapshot).mockResolvedValue(storageSnapshot);

const onStationChanged = vi.fn();
const onStationDeleted = vi.fn();
const operationsSnapshot = vi.fn(() => ({
  capturedAt: '2026-08-30T03:01:00.000Z',
  processStartedAt: '2026-08-30T03:00:00.000Z',
  socketCount: 2,
  listenerCount: 1,
  eligibleVoterCount: 1,
  connections: [],
  clock: {
    checks: 60,
    advances: 1,
    lastCheckedAt: '2026-08-30T03:01:00.000Z',
    lastAdvancedAt: '2026-08-30T03:00:30.000Z',
  },
}));
const listenerNames = vi.fn((_stationId: string): string[] => []);
const streamWatcherNames = vi.fn((_stationId: string): string[] => []);
const siteNames = vi.fn((_stationId: string): string[] => []);
const setAppPresence = vi.fn((_stationId: string, _user: { id: string; username: string }, _listening: boolean) => true);
const app = createApp({
  setAppPresence,
  listenerCount: () => 1,
  listenerNames,
  streamWatcherNames,
  siteNames,
  eligibleVoterCount: () => 3,
  operationsSnapshot,
  onStationChanged,
  onStationDeleted,
});

describe('role authorization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // A site admin owns every station; anyone else holds whatever a test gives them.
    vi.mocked(stationRoleOf).mockImplementation(async (who) =>
      who?.role === 'admin' ? 'owner' : null,
    );
  });

  /** A listener who moderates the main station, which is a station role rather than a site one. */
  function asStationMod() {
    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
    vi.mocked(stationRoleOf).mockResolvedValue('mod');
  }

  it('allows a mod to block, skip, and reorder the station queue', async () => {
    asStationMod();

    expect(
      (await request(`/api/queue/${QUEUE_ID}/block`, 'POST', {
        ruleIds: [RULE_ID],
        entryType: 'track',
      })).status,
    ).toBe(200);
    expect(
      (await request('/api/stations/main/current/skip', 'POST', { reason: 'Wrong station for this track' })).status,
    ).toBe(200);
    expect(
      (await request('/api/stations/main/queue/station-order', 'PATCH', { orderedIds: [QUEUE_ID] })).status,
    ).toBe(200);

    expect(blockQueueItemMedia).toHaveBeenCalledOnce();
    expect(skipCurrentTrack).toHaveBeenCalledOnce();
    expect(reorderStationQueue).toHaveBeenCalledOnce();
  });

  it('lets a mod take someone out of the queue, and not a listener', async () => {
    asStationMod();
    expect(
      (await request(`/api/queue/${QUEUE_ID}/kick`, 'POST', { reason: 'Away from keyboard' })).status,
    ).toBe(200);
    expect(kickFromQueue).toHaveBeenCalledOnce();

    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
    vi.mocked(stationRoleOf).mockResolvedValue(null);
    expect(
      (await request(`/api/queue/${QUEUE_ID}/kick`, 'POST', { reason: 'Away from keyboard' })).status,
    ).toBe(403);
    expect(kickFromQueue).toHaveBeenCalledOnce();
  });

  it('does not let a mod remove tracks or use admin endpoints', async () => {
    asStationMod();

    expect(
      (await request(`/api/queue/${QUEUE_ID}/remove`, 'POST', { reason: 'Remove this track' })).status,
    ).toBe(403);
    expect((await app.request('/api/users')).status).toBe(403);
    expect((await request('/api/stations/main/rules/order', 'PATCH', { orderedIds: [RULE_ID] })).status).toBe(403);
    expect(removeQueuedTrack).not.toHaveBeenCalled();
    expect(reorderRules).not.toHaveBeenCalled();
  });

  it('rejects moderation actions from listeners', async () => {
    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));

    const response = await request('/api/stations/main/queue/station-order', 'PATCH', { orderedIds: [QUEUE_ID] });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: 'MODERATOR_REQUIRED' } });
    expect(reorderStationQueue).not.toHaveBeenCalled();
  });

  it('lets a signed-in listener take back a selection of their own tracks, with one broadcast', async () => {
    const listener = user('listener');
    vi.mocked(getSessionUser).mockResolvedValue(listener);
    const ids = [QUEUE_ID, RULE_ID, MEDIA_ID];

    const response = await request('/api/queue/withdraw', 'POST', { ids });

    expect(response.status).toBe(200);
    // Whose tracks they must be comes from the session; the station checks each one.
    expect(withdrawQueuedTracks).toHaveBeenCalledWith(ids, listener);
    expect(onStationChanged).toHaveBeenCalledTimes(1);
    expect(onStationChanged).toHaveBeenCalledWith(MAIN_STATION_ID);
  });

  it('refuses an import request holding more tracks than one may', async () => {
    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
    const tracks = Array.from({ length: 1001 }, (_, index) => ({
      provider: 'youtube',
      providerMediaId: `id${index}`,
    }));
    const response = await request('/api/playlists/import', 'POST', {
      source: 'youtube-music',
      playlists: [{ name: 'Too big', tracks }],
    });
    expect(response.status).toBe(400);
    expect(importPlaylists).not.toHaveBeenCalled();
  });

  it('refuses a withdrawal signed out, malformed, or turned down by the station, and broadcasts none', async () => {
    vi.mocked(getSessionUser).mockResolvedValue(null);
    expect((await request('/api/queue/withdraw', 'POST', { ids: [QUEUE_ID] })).status).toBe(401);

    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
    expect((await request('/api/queue/withdraw', 'POST', { ids: [] })).status).toBe(400);
    expect((await request('/api/queue/withdraw', 'POST', { ids: [QUEUE_ID, QUEUE_ID] })).status).toBe(400);
    expect(withdrawQueuedTracks).not.toHaveBeenCalled();

    vi.mocked(withdrawQueuedTracks).mockRejectedValueOnce(
      new StationError('NOT_YOUR_QUEUED_TRACK', 'Some of those tracks are not yours waiting to play any more.', 404),
    );
    const response = await request('/api/queue/withdraw', 'POST', { ids: [QUEUE_ID, RULE_ID] });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: 'NOT_YOUR_QUEUED_TRACK' } });
    expect(onStationChanged).not.toHaveBeenCalled();
  });

  it("moves some of the listener's own tracks as one block and tells the station once", async () => {
    const listener = user('listener');
    vi.mocked(getSessionUser).mockResolvedValue(listener);

    const response = await request('/api/queue/order', 'PATCH', { ids: [QUEUE_ID, RULE_ID], to: 3 });

    expect(response.status).toBe(200);
    expect(moveMyTracks).toHaveBeenCalledWith([QUEUE_ID, RULE_ID], 3, listener);
    expect(onStationChanged).toHaveBeenCalledOnce();
    expect(onStationChanged).toHaveBeenCalledWith(MAIN_STATION_ID);

    for (const body of [
      { ids: [QUEUE_ID], to: -1 },
      { ids: [], to: 0 },
      { ids: [QUEUE_ID, QUEUE_ID], to: 0 },
      { id: QUEUE_ID, to: 0 },
    ]) {
      expect((await request('/api/queue/order', 'PATCH', body)).status, JSON.stringify(body)).toBe(400);
    }
    vi.mocked(moveMyTracks).mockRejectedValueOnce(new StationError('NOT_YOUR_TRACK', 'That track is not in your queue.', 404));
    expect((await request('/api/queue/order', 'PATCH', { ids: [QUEUE_ID], to: 0 })).status).toBe(404);
    expect(onStationChanged).toHaveBeenCalledOnce();
  });

  it('lets a signed-in requester skip their own track and tells the station', async () => {
    const listener = user('listener');
    vi.mocked(getSessionUser).mockResolvedValue(listener);
    vi.mocked(skipOwnTrack).mockResolvedValue(MAIN_STATION_ID);

    const response = await request(`/api/queue/${QUEUE_ID}/skip`, 'POST', undefined);

    expect(response.status).toBe(200);
    // Who is asking comes from the session; the station decides whether it is theirs.
    expect(skipOwnTrack).toHaveBeenCalledWith(QUEUE_ID, listener);
    expect(onStationChanged).toHaveBeenCalledWith(MAIN_STATION_ID);
    expect(skipCurrentTrack).not.toHaveBeenCalled();
    expect(voteOnCurrentTrack).not.toHaveBeenCalled();
  });

  it("dismisses the listener's own playlist job, privately", async () => {
    const listener = user('listener');
    vi.mocked(getSessionUser).mockResolvedValue(listener);
    const response = await request(`/api/queue/job/${QUEUE_ID}`, 'DELETE', undefined);
    expect(response.status).toBe(200);
    // Whose job it is comes from the session, never from the request.
    expect(dismissQueueJob).toHaveBeenCalledWith(listener.id, QUEUE_ID);
    expect(onStationChanged).not.toHaveBeenCalled();

    vi.mocked(getSessionUser).mockResolvedValue(null);
    expect((await request(`/api/queue/job/${QUEUE_ID}`, 'DELETE', undefined)).status).toBe(401);
    expect(dismissQueueJob).toHaveBeenCalledOnce();
  });

  it('refuses a self-skip signed out, and passes on the station refusing it', async () => {
    vi.mocked(getSessionUser).mockResolvedValue(null);
    expect((await request(`/api/queue/${QUEUE_ID}/skip`, 'POST', undefined)).status).toBe(401);
    expect(skipOwnTrack).not.toHaveBeenCalled();

    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
    vi.mocked(skipOwnTrack).mockRejectedValueOnce(
      new StationError('NOT_YOUR_TRACK', 'Only the person who requested a track can skip it this way.', 403),
    );
    const response = await request(`/api/queue/${QUEUE_ID}/skip`, 'POST', undefined);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: 'NOT_YOUR_TRACK' } });
    expect(onStationChanged).not.toHaveBeenCalled();
  });

  it("lets a station's owner set its header link, checked on the server", async () => {
    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
    vi.mocked(stationRoleOf).mockResolvedValue('owner');
    const path = '/api/stations/main/settings';

    for (const url of ['javascript:alert(1)', 'data:text/html,hi', 'ftp://example.com/', 'example.com']) {
      expect((await request(path, 'PATCH', { headerLink: { label: 'Puzzle', url } })).status).toBe(400);
    }
    expect((await request(path, 'PATCH', { headerLink: { label: 'x'.repeat(41), url: 'https://example.com/' } })).status).toBe(400);
    expect(updateStationSettings).not.toHaveBeenCalled();

    expect(
      (await request(path, 'PATCH', { headerLink: { label: ' Puzzle ', url: 'https://Example.com' } })).status,
    ).toBe(200);
    expect(updateStationSettings).toHaveBeenLastCalledWith(
      MAIN_STATION_ID,
      { headerLink: { label: 'Puzzle', url: 'https://example.com/' } },
      user('listener'),
    );
    expect((await request(path, 'PATCH', { headerLink: null })).status).toBe(200);
    expect(updateStationSettings).toHaveBeenLastCalledWith(MAIN_STATION_ID, { headerLink: null }, user('listener'));
  });

  it("keeps a station's header link from its mods and listeners", async () => {
    const body = { headerLink: { label: 'Puzzle', url: 'https://example.com/' } };
    asStationMod();
    expect((await request('/api/stations/main/settings', 'PATCH', body)).status).toBe(403);
    vi.mocked(stationRoleOf).mockResolvedValue(null);
    expect((await request('/api/stations/main/settings', 'PATCH', body)).status).toBe(403);
    expect(updateStationSettings).not.toHaveBeenCalled();
  });

  it("lets a co-owner change the station's settings but not who runs it", async () => {
    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
    vi.mocked(stationRoleOf).mockResolvedValue('coowner');
    expect((await request('/api/stations/main/settings', 'PATCH', { skipDownvotes: 3 })).status).toBe(200);
    expect(updateStationSettings).toHaveBeenCalledOnce();

    const appoint = await request('/api/stations/main/moderators/someone', 'PUT', { role: 'mod' });
    expect(appoint.status).toBe(403);
    expect(await appoint.json()).toMatchObject({ error: { code: 'STATION_OWNER_REQUIRED' } });
    expect((await request('/api/stations/main', 'DELETE', undefined)).status).toBe(403);
    expect(setStationModerator).not.toHaveBeenCalled();
  });

  it('lets an owner make someone a co-owner', async () => {
    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
    vi.mocked(stationRoleOf).mockResolvedValue('owner');
    expect((await request('/api/stations/main/moderators/someone', 'PUT', { role: 'coowner' })).status).toBe(200);
    expect(setStationModerator).toHaveBeenLastCalledWith(MAIN_STATION_ID, 'someone', 'coowner', user('listener'));
    expect((await request('/api/stations/main/moderators/someone', 'PUT', { role: 'owner' })).status).toBe(400);
  });

  it('uses distinct signed-in station listeners as the skip-ratio denominator', async () => {
    const listener = user('listener');
    vi.mocked(getSessionUser).mockResolvedValue(listener);

    const response = await request(`/api/queue/${QUEUE_ID}/vote`, 'POST', { value: -1 });

    expect(response.status).toBe(200);
    expect(voteOnCurrentTrack).toHaveBeenCalledWith(QUEUE_ID, -1, listener, 3);
  });

  it('lets an admin assign the admin role', async () => {
    vi.mocked(getSessionUser).mockResolvedValue(user('admin'));

    const response = await request(`/api/users/${USER_ID}/role`, 'PATCH', { role: 'admin' });
    expect(response.status).toBe(200);
    expect(setUserRole).toHaveBeenCalledWith(USER_ID, 'admin');
  });

  it('no longer takes mod as a site role', async () => {
    vi.mocked(getSessionUser).mockResolvedValue(user('admin'));

    const response = await request(`/api/users/${USER_ID}/role`, 'PATCH', { role: 'mod' });
    expect(response.status).toBe(400);
    expect(setUserRole).not.toHaveBeenCalled();
  });

  it("lets a station's owner pick its moderators, and nobody below that", async () => {
    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
    vi.mocked(stationRoleOf).mockResolvedValue('owner');
    const path = '/api/stations/main/moderators/radio_user';

    expect((await request(path, 'PUT', { role: 'mod' })).status).toBe(200);
    expect(setStationModerator).toHaveBeenCalledWith(MAIN_STATION_ID, 'radio_user', 'mod', user('listener'));

    asStationMod();
    expect((await request(path, 'PUT', { role: 'mod' })).status).toBe(403);
    expect(setStationModerator).toHaveBeenCalledOnce();
  });

  it('lets only a station owner or a site admin delete a station', async () => {
    const path = '/api/stations/late-night';
    asStationMod();
    expect((await request(path, 'DELETE', undefined)).status).toBe(403);
    expect(deleteStation).not.toHaveBeenCalled();

    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
    vi.mocked(stationRoleOf).mockResolvedValue('owner');
    expect((await request(path, 'DELETE', undefined)).status).toBe(200);

    vi.mocked(getSessionUser).mockResolvedValue(user('admin'));
    expect((await request(path, 'DELETE', undefined)).status).toBe(200);
    expect(deleteStation).toHaveBeenCalledTimes(2);
    expect(onStationDeleted).toHaveBeenCalledTimes(2);
  });

  it('keeps the station creator whitelist to site admins', async () => {
    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
    vi.mocked(stationRoleOf).mockResolvedValue('owner');
    const path = `/api/users/${USER_ID}/station-creator`;

    expect((await request(path, 'PATCH', { canCreateStations: true })).status).toBe(403);
    expect(setStationCreator).not.toHaveBeenCalled();

    vi.mocked(getSessionUser).mockResolvedValue(user('admin'));
    expect((await request(path, 'PATCH', { canCreateStations: true })).status).toBe(200);
    expect(setStationCreator).toHaveBeenCalledWith(USER_ID, true);
  });

  it('routes an admin rule reorder past the /api/rules/:id handler', async () => {
    vi.mocked(getSessionUser).mockResolvedValue(user('admin'));

    const response = await request('/api/stations/main/rules/order', 'PATCH', { orderedIds: [RULE_ID] });
    expect(response.status).toBe(200);
    expect(reorderRules).toHaveBeenCalledWith(MAIN_STATION_ID, [RULE_ID]);
  });
});

describe('stations by name', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('answers 404 for a station that does not exist, before asking anything of it', async () => {
    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
    vi.mocked(findStationIdBySlug).mockResolvedValueOnce(null);

    const response = await request('/api/stations/nowhere/queue', 'POST', {
      url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa',
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: 'STATION_NOT_FOUND' } });
  });
});

describe('the origin a write may come from', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
  });

  /** A write that succeeds once past the guard, sent with the origin given (or none). */
  function moveTrack(origin: string | undefined) {
    return app.request('/api/queue/order', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...(origin === undefined ? {} : { Origin: origin }) },
      body: JSON.stringify({ ids: [QUEUE_ID], to: 1 }),
    });
  }

  it("takes the site's own origin", async () => {
    expect((await moveTrack('http://localhost:4321')).status).toBe(200);
  });

  it("takes a userscript manager's extension origin, in each browser", async () => {
    for (const origin of [
      'chrome-extension://dhdgffkkebhmkfjojejmpbldmpobfkfo',
      'moz-extension://3f4b3f0e-8f2a-4c43-9b0a-2b9a0f6f1c11',
      'safari-web-extension://6F2D2C8A-0E4B-4D3B-9C55-1B2A3C4D5E6F',
    ]) {
      expect((await moveTrack(origin)).status, origin).toBe(200);
    }
    expect(vi.mocked(moveMyTracks)).toHaveBeenCalledTimes(3);
  });

  it('takes a write with no origin at all, which no web page can send', async () => {
    expect((await moveTrack(undefined)).status).toBe(200);
  });

  it('refuses every other origin, and does nothing', async () => {
    for (const origin of [
      'https://evil.example',
      'https://www.destiny.gg',
      'null',
      'http://localhost:4321.evil.com',
      'https://strawwaffle.dev.evil.com',
      'http://localhost:4322',
      'https://localhost:4321',
      'chrome-extension://abc/evil',
      'chrome-extension://',
      '',
    ]) {
      const response = await moveTrack(origin);
      expect(response.status, origin).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: 'INVALID_ORIGIN' } });
    }
    expect(moveMyTracks).not.toHaveBeenCalled();
  });
});

describe("a site's embed token", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getSessionUser).mockResolvedValue(user('admin'));
  });

  const bearer = { Authorization: 'Bearer embed-token-0123456789abcdef', Origin: 'http://localhost:4321' };

  it('reaches what the player card does', async () => {
    const moved = await app.request('/api/queue/order', {
      method: 'PATCH',
      headers: { ...bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [QUEUE_ID], to: 1 }),
    });
    expect(moved.status).toBe(200);
    expect((await app.request('/api/me', { headers: bearer })).status).toBe(200);
  });

  it("reaches nothing else, even for an admin's token, and does nothing", async () => {
    for (const [method, path] of [
      ['GET', '/api/users'],
      ['GET', '/api/admins'],
      ['PUT', '/api/stations/main/settings'],
      ['POST', '/api/queue/x/skip'],
      ['POST', '/api/stations/main/current/skip'],
      ['POST', '/api/auth/embed-token'],
      ['GET', '/api/auth/connections'],
      ['DELETE', '/api/auth/connections'],
      ['POST', '/api/playlists/import'],
      ['DELETE', '/api/playlists/p1'],
      ['GET', '/api/exports/users'],
    ] as const) {
      const response = await app.request(path, { method, headers: { ...bearer, 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : '{}' });
      expect(response.status, `${method} ${path}`).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: 'EMBED_NOT_ALLOWED' } });
    }
    expect(getSessionUser).not.toHaveBeenCalled();
    expect(createEmbedToken).not.toHaveBeenCalled();
  });

  it('may be sent across origins (CORS allows the header)', async () => {
    const response = await app.request('/api/me', {
      method: 'OPTIONS',
      headers: { Origin: 'http://localhost:4321', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization' },
    });
    expect(response.headers.get('Access-Control-Allow-Headers')?.toLowerCase()).toContain('authorization');
  });

  it("is made for a site from the listener's own sign-in, for an origin only", async () => {
    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
    const made = await request('/api/auth/embed-token', 'POST', { site: 'http://localhost:4321' });
    expect(made.status).toBe(200);
    expect(await made.json()).toMatchObject({ token: 'embed-token-0123456789abcdef', site: 'http://localhost:4321', me: { username: 'radio_user' } });
    expect(createEmbedToken).toHaveBeenCalledWith(USER_ID, 'http://localhost:4321');
    for (const site of ['https://example.com/page', 'not a site', 'http://example.com']) {
      const refused = await request('/api/auth/embed-token', 'POST', { site });
      expect(refused.status, site).toBe(400);
    }
    vi.mocked(getSessionUser).mockResolvedValue(null);
    expect((await request('/api/auth/embed-token', 'POST', { site: 'http://localhost:4321' })).status).toBe(401);
    expect(createEmbedToken).toHaveBeenCalledTimes(1);
  });

  it("disconnects a site for the signed-in listener", async () => {
    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
    expect((await request('/api/auth/connections', 'DELETE', { site: 'https://play.dggtrivia.workers.dev' })).status).toBe(200);
    expect(revokeEmbedSite).toHaveBeenCalledWith(USER_ID, 'https://play.dggtrivia.workers.dev');
  });
});

describe('signing in with Destiny', () => {
  const STATE = 'a'.repeat(64);
  const OTHER_STATE = 'b'.repeat(64);

  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimits();
    vi.mocked(createAuthorizationUrl).mockResolvedValue({ url: 'https://www.destiny.gg/oauth/authorize?state=x', state: STATE });
    vi.mocked(completeAuthorization).mockResolvedValue({
      sessionToken: 'session-token',
      expiresAt: new Date('2027-01-02T00:00:00.000Z'),
      userId: USER_ID,
    });
  });

  function callback(state: string, cookie?: string) {
    return app.request('/api/auth/callback', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost:4321',
        ...(cookie === undefined ? {} : { Cookie: cookie }),
      },
      body: JSON.stringify({ code: 'the-code', state }),
    });
  }

  it("gives the browser that starts a login its state, in a cookie only the API's auth routes read", async () => {
    const response = await app.request('/api/auth/login');
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe('https://www.destiny.gg/oauth/authorize?state=x');
    const cookie = response.headers.get('Set-Cookie') ?? '';
    expect(cookie).toContain(`dgg_radio_login=${STATE}`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/api/auth');
    expect(cookie).toContain('Max-Age=300');
  });

  it('completes the login only in the browser that started it', async () => {
    const response = await callback(STATE, `dgg_radio_login=${STATE}`);
    expect(response.status).toBe(200);
    expect(completeAuthorization).toHaveBeenCalledWith('the-code', STATE);
    const cookies = response.headers.getSetCookie();
    expect(cookies.some((cookie) => cookie.startsWith('dgg_radio_login=;') && cookie.includes('Max-Age=0'))).toBe(true);
    expect(cookies.some((cookie) => cookie.startsWith('dgg_radio_session=session-token'))).toBe(true);
  });

  // Login CSRF: someone starts a login, stops at Destiny's redirect, and sends
  // the link on. Whoever opens it holds a valid one-use state, but not the cookie.
  it("refuses a state handed over from another browser's login", async () => {
    for (const cookie of [undefined, `dgg_radio_login=${OTHER_STATE}`, 'dgg_radio_login=short']) {
      const response = await callback(STATE, cookie);
      expect(response.status, String(cookie)).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: 'LOGIN_FAILED' } });
    }
    expect(completeAuthorization).not.toHaveBeenCalled();
  });
});

describe("an app's token", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimits();
    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
  });

  it("is made for Glorp from the listener's own sign-in, as the session site app:glorp", async () => {
    const made = await request('/api/auth/app-token', 'POST', { app: 'glorp' });
    expect(made.status).toBe(200);
    expect(await made.json()).toMatchObject({
      token: 'embed-token-0123456789abcdef',
      expiresAt: '2027-01-02T00:00:00.000Z',
      app: 'glorp',
      me: { username: 'radio_user' },
    });
    expect(createEmbedToken).toHaveBeenCalledWith(USER_ID, 'app:glorp');
  });

  it('is refused for any other app, signed out, from another origin, or with a token', async () => {
    for (const body of [{ app: 'other' }, {}, { app: 'app:glorp' }]) {
      expect((await request('/api/auth/app-token', 'POST', body)).status, JSON.stringify(body)).toBe(400);
    }
    const foreign = await app.request('/api/auth/app-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ app: 'glorp' }),
    });
    expect(foreign.status).toBe(403);
    const bearer = await app.request('/api/auth/app-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer embed-token-0123456789abcdef' },
      body: JSON.stringify({ app: 'glorp' }),
    });
    expect(bearer.status).toBe(403);
    expect(await bearer.json()).toMatchObject({ error: { code: 'EMBED_NOT_ALLOWED' } });
    vi.mocked(getSessionUser).mockResolvedValue(null);
    expect((await request('/api/auth/app-token', 'POST', { app: 'glorp' })).status).toBe(401);
    expect(createEmbedToken).not.toHaveBeenCalled();
  });

  it('is disconnected from the profile like a site', async () => {
    expect((await request('/api/auth/connections', 'DELETE', { site: 'app:glorp' })).status).toBe(200);
    expect(revokeEmbedSite).toHaveBeenCalledWith(USER_ID, 'app:glorp');
  });
});

describe('presence from an app', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimits();
    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
  });

  /** As the app sends it: a bearer token and no Origin. */
  function say(listening: unknown, slug = 'main') {
    return app.request(`/api/stations/${slug}/presence`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer embed-token-0123456789abcdef' },
      body: JSON.stringify({ listening }),
    });
  }

  it('takes a bearer token with no origin, and tells the station when its audience changed', async () => {
    const on = await say(true);
    expect(on.status).toBe(200);
    expect(await on.json()).toEqual({ ok: true });
    expect(setAppPresence).toHaveBeenCalledWith(MAIN_STATION_ID, expect.objectContaining({ id: USER_ID, username: 'radio_user' }), true);
    expect(onStationChanged).toHaveBeenCalledWith(MAIN_STATION_ID);

    setAppPresence.mockReturnValueOnce(false);
    expect((await say(false)).status).toBe(200);
    expect(setAppPresence).toHaveBeenLastCalledWith(MAIN_STATION_ID, expect.anything(), false);
    expect(onStationChanged).toHaveBeenCalledTimes(1);
  });

  it("takes the site's own cookie too", async () => {
    expect((await request('/api/stations/main/presence', 'POST', { listening: true })).status).toBe(200);
  });

  it('answers 401 signed out, 400 for anything but a boolean, 404 for a missing station', async () => {
    expect((await say('yes')).status).toBe(400);
    vi.mocked(findStationIdBySlug).mockResolvedValueOnce(null);
    expect((await say(true, 'nowhere')).status).toBe(404);
    vi.mocked(getSessionUser).mockResolvedValue(null);
    const signedOut = await say(true);
    expect(signedOut.status).toBe(401);
    expect(await signedOut.json()).toMatchObject({ error: { code: 'AUTH_REQUIRED' } });
    expect(setAppPresence).not.toHaveBeenCalled();
  });

  it('allows six a minute per person', async () => {
    for (let i = 0; i < 6; i += 1) expect((await say(true)).status).toBe(200);
    expect((await say(true)).status).toBe(429);
  });
});

describe('the station revision', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('answers the number and who listens, without a session lookup or a cache', async () => {
    vi.mocked(stationRevisionBySlug).mockResolvedValueOnce({ stationId: MAIN_STATION_ID, revision: 42 });
    listenerNames.mockReturnValueOnce(['MoonPie', 'Pinecone42']);

    const response = await app.request('/api/stations/main/revision');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      revision: 42,
      listeners: { count: 1, tag: listenersTag(['1', '', 'MoonPie', 'Pinecone42', '']) },
    });
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(stationRevisionBySlug).toHaveBeenCalledWith('main');
    expect(listenerNames).toHaveBeenCalledWith(MAIN_STATION_ID);
    expect(getSessionUser).not.toHaveBeenCalled();
  });

  it('answers 404 for a station that does not exist', async () => {
    vi.mocked(stationRevisionBySlug).mockResolvedValueOnce(null);

    const response = await app.request('/api/stations/nowhere/revision');

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: 'STATION_NOT_FOUND' } });
  });
});

describe('the station listeners', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('lists who listens, from memory, briefly cacheable and signed out', async () => {
    listenerNames.mockReturnValueOnce(['MoonPie', 'Pinecone42']);

    const response = await app.request('/api/stations/main/listeners');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ count: 1, site: 1, stream: 0, nicks: ['MoonPie', 'Pinecone42'], watching: [] });
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=10');
    expect(listenerNames).toHaveBeenCalledWith('00000000-0000-4000-8000-000000000001');
    expect(getSessionUser).not.toHaveBeenCalled();
  });

  it("adds the chatters watching the station's stream, once each", async () => {
    listenerNames.mockReturnValueOnce(['MoonPie']);
    streamWatcherNames.mockReturnValueOnce(['zebra', 'moonpie', 'Acorn', 'Acorn']);

    const response = await app.request('/api/stations/main/listeners');

    expect(await response.json()).toEqual({ count: 3, site: 1, stream: 2, nicks: ['MoonPie'], watching: ['Acorn', 'zebra'] });
    expect(streamWatcherNames).toHaveBeenCalledWith('00000000-0000-4000-8000-000000000001');
  });

  it('counts a watcher who also has the station open once, and still names them', async () => {
    listenerNames.mockReturnValueOnce(['MoonPie']);
    siteNames.mockReturnValueOnce(['MoonPie', 'Zebra']);
    streamWatcherNames.mockReturnValueOnce(['zebra', 'Acorn']);

    const response = await app.request('/api/stations/main/listeners');

    expect(await response.json()).toEqual({ count: 2, site: 1, stream: 1, nicks: ['MoonPie'], watching: ['Acorn', 'zebra'] });
  });

  it('answers 404 for a station that does not exist', async () => {
    vi.mocked(findStationIdBySlug).mockResolvedValueOnce(null);

    const response = await app.request('/api/stations/nowhere/listeners');

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: 'STATION_NOT_FOUND' } });
  });
});

describe('the header session endpoint', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('names the signed-in listener without the station snapshot behind it', async () => {
    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));

    const response = await app.request('/api/me');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      listenerCount: 1,
      me: {
        id: USER_ID,
        username: 'radio_user',
        avatarUrl: null,
        flair: null,
        topEmote: null,
        role: 'listener',
        team: null,
      },
      stations: { owned: [{ slug: 'late-night', name: 'Late Night' }], canCreate: false },
      tunedStation: { slug: 'late-night', name: 'Late Night' },
      inQueue: false,
    });
  });

  it('answers for an anonymous viewer rather than refusing', async () => {
    vi.mocked(getSessionUser).mockResolvedValue(null);

    const response = await app.request('/api/me');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      listenerCount: 1,
      me: null,
      stations: { owned: [], canCreate: false, moderated: [] },
      tunedStation: null,
      inQueue: false,
    });
  });
});

describe('the operations endpoint', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns the current server snapshot to an admin', async () => {
    vi.mocked(getSessionUser).mockResolvedValue(user('admin'));

    const response = await app.request('/api/operations');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ...operationsSnapshot(), storage: storageSnapshot });
  });

  it('does not expose connection details or storage to listeners', async () => {
    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));

    const response = await app.request('/api/operations');

    expect(response.status).toBe(403);
    expect(operationsSnapshot).not.toHaveBeenCalled();
    expect(getStorageSnapshot).not.toHaveBeenCalled();
  });

  it('keeps the YouTube quota monitor to admins', async () => {
    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
    expect((await app.request('/api/quota')).status).toBe(403);
  });
});

describe('personal watcher sources', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(stationRoleOf).mockImplementation(async (who) =>
      who?.role === 'admin' ? 'owner' : null,
    );
    vi.mocked(findWatcherEmbedSettings).mockResolvedValue(watcherEmbedSettings);
    vi.mocked(getOrCreateWatcherEmbedSettings).mockResolvedValue(watcherEmbedSettings);
    vi.mocked(updateWatcherEmbedSettings).mockResolvedValue(watcherEmbedSettings);
  });

  it('lets an OBS source read settings without a session or a cache', async () => {
    vi.mocked(getSessionUser).mockResolvedValue(null);

    const response = await app.request(`/api/watcher-embeds/${USER_ID}`);

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    expect(await response.json()).toEqual(watcherEmbedSettings);
    expect(findWatcherEmbedSettings).toHaveBeenCalledWith(USER_ID);
  });

  it('does not create a row for an invented public source id', async () => {
    vi.mocked(findWatcherEmbedSettings).mockResolvedValue(null);

    const response = await app.request(`/api/watcher-embeds/${USER_ID}`);

    expect(response.status).toBe(404);
    expect(getOrCreateWatcherEmbedSettings).not.toHaveBeenCalled();
  });

  it('creates and returns the signed-in admin source', async () => {
    vi.mocked(getSessionUser).mockResolvedValue(user('admin'));

    const response = await app.request('/api/stations/main/watcher-embed');

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    expect(getOrCreateWatcherEmbedSettings).toHaveBeenCalledWith(USER_ID);
  });

  it('saves only the signed-in admin source', async () => {
    vi.mocked(getSessionUser).mockResolvedValue(user('admin'));

    const response = await request('/api/stations/main/watcher-embed', 'PATCH', {
      layout: 'climb',
      max: 10,
    });

    expect(response.status).toBe(200);
    expect(updateWatcherEmbedSettings).toHaveBeenCalledWith(USER_ID, {
      layout: 'climb',
      max: 10,
    });
  });

  it('does not let a listener create or edit a source', async () => {
    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));

    expect((await app.request('/api/stations/main/watcher-embed')).status).toBe(403);
    expect((await request('/api/stations/main/watcher-embed', 'PATCH', { layout: 'safe' })).status).toBe(403);
    expect(getOrCreateWatcherEmbedSettings).not.toHaveBeenCalled();
    expect(updateWatcherEmbedSettings).not.toHaveBeenCalled();
  });
});

describe('activity, for the "Keep my spot?" check', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimits();
    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
    vi.mocked(stationRoleOf).mockResolvedValue('mod');
    vi.mocked(queuePlaylistTrack).mockResolvedValue({ id: QUEUE_ID, provider: 'youtube', durationSeconds: 200 } as never);
    vi.mocked(startQueueJob).mockResolvedValue({ status: 'confirm' } as never);
    vi.mocked(addPlaylistTrackByUrl).mockResolvedValue({} as never);
    vi.mocked(createPlaylist).mockResolvedValue(PLAYLIST_ID);
  });

  const link = { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' };
  // Every route that changes something for the caller, as the station page and Glorp send them.
  const writes: [string, 'POST' | 'PATCH' | 'PUT' | 'DELETE', unknown][] = [
    [`/api/queue/${QUEUE_ID}/vote`, 'POST', { value: 1 }],
    [`/api/queue/${QUEUE_ID}/vote`, 'POST', { value: -1 }],
    [`/api/playlists/${PLAYLIST_ID}/tracks/${MEDIA_ID}`, 'PUT', undefined],
    [`/api/playlists/${PLAYLIST_ID}/tracks`, 'POST', link],
    [`/api/playlists/${PLAYLIST_ID}/legacy/abc123`, 'PUT', undefined],
    [`/api/queue/${QUEUE_ID}/skip`, 'POST', undefined],
    ['/api/stations/main/queue', 'POST', link],
    ['/api/stations/main/queue/legacy/abc123', 'POST', undefined],
    [`/api/stations/main/playlists/${PLAYLIST_ID}/tracks/${MEDIA_ID}/queue`, 'POST', undefined],
    [`/api/stations/main/playlists/${PLAYLIST_ID}/queue`, 'POST', {}],
    ['/api/stations/main/queue/playlist', 'POST', { url: 'https://www.youtube.com/playlist?list=PL123' }],
    ['/api/queue/withdraw', 'POST', { ids: [QUEUE_ID] }],
    ['/api/queue/order', 'PATCH', { ids: [QUEUE_ID], to: 0 }],
    ['/api/queue/shuffle', 'POST', undefined],
    ['/api/stations/main/queue/station-order', 'PATCH', { orderedIds: [QUEUE_ID] }],
    ['/api/stations/main/queue/seat', 'PUT', undefined],
    ['/api/stations/main/queue/seat', 'DELETE', undefined],
    ['/api/stations/main/queue/move', 'POST', undefined],
    ['/api/stations/main/tune-in', 'PUT', undefined],
    ['/api/playlists', 'POST', { name: 'Late night' }],
    [`/api/playlists/${PLAYLIST_ID}`, 'PATCH', { name: 'Later night' }],
    [`/api/playlists/${PLAYLIST_ID}`, 'DELETE', undefined],
    [`/api/playlists/${PLAYLIST_ID}/tracks/${MEDIA_ID}`, 'DELETE', undefined],
    [`/api/playlists/${PLAYLIST_ID}/tracks/remove`, 'POST', { mediaIds: [MEDIA_ID] }],
    [`/api/playlists/${PLAYLIST_ID}/order`, 'PATCH', { mediaIds: [MEDIA_ID], to: 0 }],
    ['/api/playlists/import', 'POST', { source: 'youtube-music', playlists: [{ name: 'Old', tracks: [{ provider: 'youtube', providerMediaId: 'dQw4w9WgXcQ' }] }] }],
    ['/api/stations/main/queue/still-here', 'POST', undefined],
  ];

  it.each(writes)('%s %s counts as activity', async (path, method, body) => {
    const response = await request(path, method, body);
    expect(response.status).toBeLessThan(400);
    expect(recordActivity).toHaveBeenCalledExactlyOnceWith(USER_ID);
  });

  it('never counts a read', async () => {
    vi.mocked(stationRevisionBySlug).mockResolvedValue({ stationId: MAIN_STATION_ID, revision: 1 } as never);
    for (const path of ['/api/stations/main', '/api/stations/main/revision', '/api/me', '/api/playlists', '/api/stations/main/listeners']) {
      expect((await app.request(path)).status, path).toBeLessThan(400);
    }
    expect(recordActivity).not.toHaveBeenCalled();
  });

  it('does not count a request that failed', async () => {
    vi.mocked(voteOnCurrentTrack).mockRejectedValueOnce(new StationError('NOT_PLAYING', 'That track is not playing.'));
    expect((await request(`/api/queue/${QUEUE_ID}/vote`, 'POST', { value: 1 })).status).toBe(400);
    expect(recordActivity).not.toHaveBeenCalled();
  });

  it('tells the station when activity answers a "Keep my spot?"', async () => {
    expect((await request('/api/stations/main/queue/still-here', 'POST', undefined)).status).toBe(200);
    expect(onStationChanged).toHaveBeenCalledWith(MAIN_STATION_ID);

    onStationChanged.mockClear();
    vi.mocked(recordActivity).mockResolvedValueOnce('00000000-0000-4000-8000-0000000000aa');
    expect((await request(`/api/playlists/${PLAYLIST_ID}`, 'PATCH', { name: 'Renamed' })).status).toBe(200);
    expect(onStationChanged).toHaveBeenCalledWith('00000000-0000-4000-8000-0000000000aa');

    vi.mocked(getSessionUser).mockResolvedValue(null);
    expect((await request('/api/stations/main/queue/still-here', 'POST', undefined)).status).toBe(401);
  });
});

describe('rate limiting', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimits();
  });

  it('refuses a signed-in user who searches too fast, and says when to come back', async () => {
    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));

    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect((await app.request('/api/search?q=hello')).status).toBe(200);
    }

    const refused = await app.request('/api/search?q=hello');

    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(await refused.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
  });

  // One person spending their allowance must not spend anybody else's.
  it('counts each person separately', async () => {
    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
    for (let attempt = 0; attempt < 11; attempt += 1) {
      await app.request('/api/search?q=hello');
    }

    vi.mocked(getSessionUser).mockResolvedValue({
      ...user('listener'),
      id: '00000000-0000-4000-8000-0000000000ff',
    });

    expect((await app.request('/api/search?q=hello')).status).toBe(200);
  });

  // Searching hard should not cost somebody their ability to queue a track.
  it('keeps a separate allowance per kind of request', async () => {
    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
    for (let attempt = 0; attempt < 11; attempt += 1) {
      await app.request('/api/search?q=hello');
    }

    const queued = await request('/api/stations/main/queue', 'POST', {
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    });

    expect(queued.status).not.toBe(429);
  });
});

describe('personal playlist routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('creates a private playlist without notifying the station', async () => {
    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
    vi.mocked(createPlaylist).mockResolvedValue(PLAYLIST_ID);

    const response = await request('/api/playlists', 'POST', { name: 'Driving' });

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: PLAYLIST_ID });
    expect(createPlaylist).toHaveBeenCalledWith('Driving', USER_ID);
    expect(onStationChanged).not.toHaveBeenCalled();
  });

  it('saves a pasted link into a playlist without notifying the station', async () => {
    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
    vi.mocked(addPlaylistTrackByUrl).mockResolvedValue({ attempted: 1, saved: 1, duplicates: 0, skipped: [] });

    const response = await request(`/api/playlists/${PLAYLIST_ID}/tracks`, 'POST', {
      url: 'https://www.youtube.com/watch?v=ccccccccccc',
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ attempted: 1, saved: 1, duplicates: 0, skipped: [] });
    expect(addPlaylistTrackByUrl).toHaveBeenCalledWith(
      PLAYLIST_ID,
      'https://www.youtube.com/watch?v=ccccccccccc',
      USER_ID,
    );
    expect(onStationChanged).not.toHaveBeenCalled();
  });

  // The browser preflights a cross-origin PUT, so leaving it out of the allowed
  // methods silently blocked every save from the station and history pages.
  it('lets the browser preflight the PUT that saves a track', async () => {
    const response = await app.request(`/api/playlists/${PLAYLIST_ID}/tracks/${MEDIA_ID}`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:4321',
        'Access-Control-Request-Method': 'PUT',
      },
    });

    expect(response.headers.get('access-control-allow-methods')).toContain('PUT');
  });

  it('queues an owned playlist track and notifies the station', async () => {
    vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
    vi.mocked(queuePlaylistTrack).mockResolvedValue({
      id: QUEUE_ID,
      provider: 'youtube',
      durationSeconds: 120,
    });

    const response = await request(
      `/api/stations/main/playlists/${PLAYLIST_ID}/tracks/${MEDIA_ID}/queue`,
      'POST',
      {},
    );

    expect(response.status).toBe(201);
    expect(queuePlaylistTrack).toHaveBeenCalledWith(
      MAIN_STATION_ID,
      PLAYLIST_ID,
      MEDIA_ID,
      user('listener'),
      undefined,
      { next: false },
    );
    expect(onStationChanged).toHaveBeenCalledOnce();

    // Add next asks for the top of the listener's own queue.
    const next = await request(
      `/api/stations/main/playlists/${PLAYLIST_ID}/tracks/${MEDIA_ID}/queue?next=1`,
      'POST',
      {},
    );
    expect(next.status).toBe(201);
    expect(vi.mocked(queuePlaylistTrack).mock.lastCall?.[5]).toEqual({ next: true });
    const odd = await request(
      `/api/stations/main/playlists/${PLAYLIST_ID}/tracks/${MEDIA_ID}/queue?next=yes`,
      'POST',
      {},
    );
    expect(odd.status).toBe(400);
  });

  describe("a selection in one's own playlist", () => {
    const ids = [MEDIA_ID, '00000000-0000-4000-8000-0000000000aa'];

    it('removes the tracks named in one call, without notifying the station', async () => {
      vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
      vi.mocked(removePlaylistTracks).mockResolvedValue();

      const response = await request(`/api/playlists/${PLAYLIST_ID}/tracks/remove`, 'POST', { mediaIds: ids });

      expect(response.status).toBe(200);
      expect(removePlaylistTracks).toHaveBeenCalledWith(PLAYLIST_ID, ids, USER_ID);
      expect(onStationChanged).not.toHaveBeenCalled();
    });

    it('refuses a removal signed out, malformed, or of tracks not all there', async () => {
      vi.mocked(getSessionUser).mockResolvedValue(null);
      expect((await request(`/api/playlists/${PLAYLIST_ID}/tracks/remove`, 'POST', { mediaIds: ids })).status).toBe(401);

      vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
      expect((await request(`/api/playlists/${PLAYLIST_ID}/tracks/remove`, 'POST', { mediaIds: [] })).status).toBe(400);
      expect(
        (await request(`/api/playlists/${PLAYLIST_ID}/tracks/remove`, 'POST', { mediaIds: [MEDIA_ID, MEDIA_ID] })).status,
      ).toBe(400);
      expect(removePlaylistTracks).not.toHaveBeenCalled();

      vi.mocked(removePlaylistTracks).mockRejectedValueOnce(
        new PlaylistError('PLAYLIST_NOT_FOUND', 'That playlist does not exist.', 404),
      );
      const response = await request(`/api/playlists/${PLAYLIST_ID}/tracks/remove`, 'POST', { mediaIds: ids });
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: { code: 'PLAYLIST_NOT_FOUND' } });
    });

    it('moves tracks to a place counted from the top, and nothing else', async () => {
      vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
      vi.mocked(movePlaylistTracks).mockResolvedValue();

      const response = await request(`/api/playlists/${PLAYLIST_ID}/order`, 'PATCH', { mediaIds: ids, to: 3 });
      expect(response.status).toBe(200);
      expect(movePlaylistTracks).toHaveBeenCalledWith(PLAYLIST_ID, ids, 3, USER_ID);

      for (const to of [-1, 1.5, 'top']) {
        expect((await request(`/api/playlists/${PLAYLIST_ID}/order`, 'PATCH', { mediaIds: ids, to })).status).toBe(400);
      }
      expect(movePlaylistTracks).toHaveBeenCalledOnce();
      expect(onStationChanged).not.toHaveBeenCalled();
    });

    it('adds the selected tracks to the queue as one job, and the whole playlist when none are named', async () => {
      vi.mocked(getSessionUser).mockResolvedValue(user('listener'));
      const source = { label: 'Driving', urls: [], listingUnits: 0 };
      vi.mocked(playlistQueueSource).mockResolvedValue(source);
      vi.mocked(startQueueJob).mockResolvedValue({ status: 'started', total: 2 });

      const selected = await request(`/api/stations/main/playlists/${PLAYLIST_ID}/queue`, 'POST', { mediaIds: ids });
      expect(selected.status).toBe(200);
      expect(playlistQueueSource).toHaveBeenLastCalledWith(PLAYLIST_ID, user('listener'), undefined, ids);
      expect(vi.mocked(startQueueJob).mock.lastCall?.[2]).toBe(source);

      // The whole playlist sends no body at all, as it always has.
      const whole = await app.request(`/api/stations/main/playlists/${PLAYLIST_ID}/queue`, {
        method: 'POST',
        headers: { Origin: 'http://localhost:4321' },
      });
      expect(whole.status).toBe(200);
      expect(playlistQueueSource).toHaveBeenLastCalledWith(PLAYLIST_ID, user('listener'), undefined, undefined);

      expect(
        (await request(`/api/stations/main/playlists/${PLAYLIST_ID}/queue`, 'POST', { mediaIds: [] })).status,
      ).toBe(400);
      expect(playlistQueueSource).toHaveBeenCalledTimes(2);
    });
  });
});
