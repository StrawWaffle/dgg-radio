import { listenersView } from './presence';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { eq, sql } from 'drizzle-orm';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from './auth';
import type { MediaMetadata } from './media';
import { stationSettingsSchema, type UserRole } from '../shared/contracts';
import { testConnectionString } from './test-support';

/** Nobody named: [n] people with the page open. */
const onSite = (n: number) => listenersView({ site: n, onSite: [], nicks: [], watchers: [] });

process.env.DATABASE_URL ??= 'postgresql://unused';
process.env.APP_ORIGIN ??= 'http://localhost:4321';
process.env.DGG_CLIENT_ID ??= 'test-client';
process.env.DGG_CLIENT_SECRET ??= 'test-secret';
process.env.DGG_REDIRECT_URI ??= 'http://localhost:8787/api/auth/callback';
process.env.YOUTUBE_API_KEY ??= 'test-youtube-key';

const { cachedLookup, playbackIssues } = vi.hoisted(() => ({
  cachedLookup: vi.fn(),
  /** URLs the station cannot play. Their metadata still resolves, as it does live. */
  playbackIssues: new Map<string, Error>(),
}));

const cachedUrls = vi.hoisted(() => new Set<string>());
vi.mock('./media-cache', async (importOriginal) => {
  const original = await importOriginal<typeof import('./media-cache')>();
  const inspect = async (url: string, country: string, db: unknown) => ({
    metadata: await cachedLookup(url, country, db),
    playbackIssue: playbackIssues.get(url) ?? null,
  });
  // The real batch resolves in parallel and keeps failures; this mirrors that
  // over whatever the single-lookup stub is doing.
  const many = async <T,>(urls: string[], resolve: (url: string) => Promise<T>) => {
    const resolved = new Map<string, T | Error>();
    for (const url of urls) {
      try {
        resolved.set(url, await resolve(url));
      } catch (error) {
        resolved.set(url, error as Error);
      }
    }
    return resolved;
  };
  const lookup = async (url: string, country: string, db: unknown) => {
    const inspected = await inspect(url, country, db);
    if (inspected.playbackIssue) throw inspected.playbackIssue;
    return inspected.metadata;
  };
  return {
    inspectMediaCached: vi.fn(inspect),
    inspectManyCached: vi.fn((urls: string[], country: string, db: unknown) =>
      many(urls, (url) => inspect(url, country, db)),
    ),
    lookupMediaCached: vi.fn(lookup),
    lookupManyCached: vi.fn((urls: string[], country: string, db: unknown) =>
      many(urls, (url) => lookup(url, country, db)),
    ),
    // Only a cost saving live: the per-track lookups below answer the same
    // either way, so the stub does nothing.
    warmYouTubeLookups: vi.fn(async () => {}),
    lookupKey: original.lookupKey,
    // Nothing is cached unless a test says so, so every check counts.
    cachedLinks: vi.fn(async (urls: string[]) => new Set(urls.filter((url) => cachedUrls.has(url)))),
  };
});

vi.mock('./media', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./media')>()),
  listPlaylistTrackUrls: vi.fn(),
}));

const { listPlaylistTrackUrls, MediaLookupError } = await import('./media');
const {
  advanceCurrentTrack,
  advanceIfExpired,
  awaySeatHolders,
  sweepAwaySeats,
  chatCountedSeatHolders,
  recordActivity,
  clearUserQueue,
  dismissQueueNotice,
  moveMyTracks,
  reorderStationQueue,
  blockMediaByUrl,
  blockQueueItemMedia,
  enqueueMedia,
  ensureStationExists,
  getStationSnapshot,
  joinQueue,
  kickFromQueue,
  leaveQueue,
  moveQueue,
  planQueueMove,
  setOnAir,
  shuffleMyQueue,
  shuffled,
  StationError,
  skipCurrentTrack,
  skipOwnTrack,
  tuneIn,
  updateStationSettings,
  voteOnCurrentTrack,
  withdrawQueuedTracks,
} = await import('./station');
const {
  canEditRule,
  copyRule,
  createRule,
  findBlockingRules,
  followRule,
  grantRuleEditor,
  listActiveRules,
  listRuleChanges,
  listRuleEntries,
  removeRuleEntry,
  revertRuleChange,
} = await import('./rules');
const schema = await import('./db/schema');
const { setSocketPresence } = await import('./presence');
const { noteChatMessage, setChatActivityNicks } = await import('./chat-activity');
const { clearQueueJobs, dismissQueueJob, needsConfirmation, providerPlaylistSource, settledQueueJob, startQueueJob } =
  await import('./queue-jobs');
const { jobs } = await import('./queue-job-registry');
const { recordLookupUsage } = await import('./lookup-usage');
const { MAIN_STATION_ID, tunedStationOf } = await import('./stations');
const { media, moderationActions, queueItems, stationSettings, stationState, users } = schema;

const connectionString = testConnectionString();

function track(id: string, durationSeconds = 120): MediaMetadata {
  return {
    provider: 'youtube',
    providerMediaId: id,
    providerArtistId: `channel-${id}`,
    canonicalUrl: `https://www.youtube.com/watch?v=${id}`,
    title: `Track ${id}`,
    artist: 'Test Artist',
    durationSeconds,
    thumbnailUrl: null,
  };
}

describe.skipIf(!connectionString)('station transitions against Postgres', () => {
  const pool = new Pool({ connectionString });
  const db = drizzle(pool, { schema });

  beforeAll(async () => {
    await migrate(db, { migrationsFolder: 'drizzle' });
  });

  afterAll(async () => {
    await pool.end();
  });

  afterEach(async () => {
    await db.execute(
      sql`truncate table ${moderationActions}, ${schema.votes}, ${schema.ruleEntries}, ${schema.rules}, ${stationState}, ${schema.stationSettings}, ${queueItems}, ${media}, ${schema.sessions}, ${schema.userChatCounts}, ${users} restart identity cascade`,
    );
    await db.delete(schema.stations).where(sql`${schema.stations.id} <> ${MAIN_STATION_ID}`);
    cachedLookup.mockReset();
    cachedUrls.clear();
    clearQueueJobs();
    playbackIssues.clear();
    setSocketPresence(() => new Set());
  });

  /** A station besides the main one, with its settings and state in place. */
  async function createStation(slug: string): Promise<string> {
    const [station] = await db
      .insert(schema.stations)
      .values({ slug, name: slug })
      .returning({ id: schema.stations.id });
    if (!station) throw new Error('Could not create the test station');
    await ensureStationExists(station.id, db);
    return station.id;
  }

  /** `mod` makes them one of the main station's moderators, which is a station role. */
  async function createUser(
    username: string,
    role: UserRole | 'mod' = 'listener',
  ): Promise<AuthenticatedUser> {
    const [row] = await db
      .insert(users)
      .values({
        dggUserId: `dgg-${username}`,
        username,
        role: role === 'mod' ? 'listener' : role,
        dggStatus: 'active',
      })
      .returning({
        id: users.id,
        username: users.username,
        role: users.role,
        avatarUrl: users.avatarUrl,
        team: users.team,
        flair: users.flair,
        topEmote: users.topEmote,
        dggUserId: users.dggUserId,
        dggRoles: users.dggRoles,
        dggFeatures: users.dggFeatures,
      });
    if (!row) throw new Error('Could not create the test user');
    if (role === 'mod') {
      await db
        .insert(schema.stationMembers)
        .values({ stationId: MAIN_STATION_ID, userId: row.id, role: 'mod' });
    }
    return row;
  }

  /**
   * A request from someone in the station's queue. Adding a track only puts it
   * in their own queue; joining is what lets it play, and changes nothing for
   * someone already in.
   */
  async function requestInQueue(stationId: string, url: string, user: AuthenticatedUser) {
    const queued = await enqueueMedia(stationId, url, user, db);
    await joinQueue(stationId, user, db);
    return queued;
  }

  function resolveTracks(...tracks: MediaMetadata[]): void {
    const byUrl = new Map(tracks.map((entry) => [entry.canonicalUrl, entry]));
    cachedLookup.mockImplementation(async (url: string) => {
      const found = byUrl.get(url);
      if (!found) throw new Error(`No stubbed metadata for ${url}`);
      return found;
    });
  }

  it('exposes a 90-minute track repeat cooldown by default', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);

    const snapshot = await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db);

    expect(snapshot.settings.repeatCooldownSeconds).toBe(5_400);
  });

  it('starts the first request immediately and queues the rest', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const first = track('aaaaaaaaaaa');
    const second = track('bbbbbbbbbbb');
    resolveTracks(first, second);

    const started = await requestInQueue(MAIN_STATION_ID, first.canonicalUrl, nathan);
    const queued = await requestInQueue(MAIN_STATION_ID, second.canonicalUrl, nathan);

    const snapshot = await getStationSnapshot(MAIN_STATION_ID, nathan, onSite(1), db);
    expect(snapshot.current?.id).toBe(started.id);
    expect(snapshot.current?.media.providerMediaId).toBe('aaaaaaaaaaa');
    expect(snapshot.queue.map((item) => item.id)).toEqual([queued.id]);
  });

  it('gives a waiting requester the next turn before a second request from the same user', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const swagy = await createUser('swagy_swagerson');
    const [playing, nathanSecond, swagyFirst] = [
      track('aaaaaaaaaaa'),
      track('bbbbbbbbbbb'),
      track('ccccccccccc'),
    ];
    resolveTracks(playing, nathanSecond, swagyFirst);

    await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, nathan);
    const nathanQueued = await requestInQueue(MAIN_STATION_ID, nathanSecond.canonicalUrl, nathan);
    const swagyQueued = await requestInQueue(MAIN_STATION_ID, swagyFirst.canonicalUrl, swagy);

    const snapshot = await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db);
    expect(snapshot.queue.map((item) => item.id)).toEqual([swagyQueued.id, nathanQueued.id]);
  });

  it('counts votes on the playing track and clears them on a zero vote', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const swagy = await createUser('swagy_swagerson');
    const admin = await createUser('mod', 'admin');
    const playing = track('aaaaaaaaaaa');
    resolveTracks(playing);

    const started = await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, nathan);
    await voteOnCurrentTrack(started.id, 1, swagy, 10, db);
    await voteOnCurrentTrack(started.id, -1, admin, 10, db);

    const withBothVotes = await getStationSnapshot(MAIN_STATION_ID, swagy, onSite(2), db);
    expect(withBothVotes.current).toMatchObject({ upvotes: 1, downvotes: 1, myVote: 1 });

    await voteOnCurrentTrack(started.id, 0, swagy, 10, db);
    const afterClearing = await getStationSnapshot(MAIN_STATION_ID, swagy, onSite(2), db);
    expect(afterClearing.current).toMatchObject({ upvotes: 0, downvotes: 1, myVote: 0 });
  });

  it('rejects a vote once the track is no longer playing', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const admin = await createUser('mod', 'admin');
    const playing = track('aaaaaaaaaaa');
    resolveTracks(playing);

    const started = await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, nathan);
    await skipCurrentTrack(MAIN_STATION_ID, 'Meme song', admin, db);

    await expect(voteOnCurrentTrack(started.id, 1, admin, 10, db)).rejects.toThrow(StationError);
  });

  it('skips the current track, records the action, and starts the next one', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const moderator = await createUser('mod', 'mod');
    const playing = track('aaaaaaaaaaa');
    const next = track('bbbbbbbbbbb');
    resolveTracks(playing, next);

    const skipped = await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, nathan);
    const promoted = await requestInQueue(MAIN_STATION_ID, next.canonicalUrl, nathan);
    await skipCurrentTrack(MAIN_STATION_ID, 'Rule 1: no memes', moderator, db);

    const snapshot = await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db);
    expect(snapshot.current?.id).toBe(promoted.id);
    expect(snapshot.queue).toEqual([]);

    const [skippedRow] = await db
      .select({ status: queueItems.status, reason: queueItems.moderationReason })
      .from(queueItems)
      .where(eq(queueItems.id, skipped.id));
    expect(skippedRow).toMatchObject({ status: 'skipped', reason: 'Rule 1: no memes' });

    const actions = await db.select({ action: moderationActions.action }).from(moderationActions);
    expect(actions.map(({ action }) => action)).toEqual(['skip']);
  });

  describe('how the last track ended, in the snapshot', () => {
    async function twoTracks() {
      await ensureStationExists(MAIN_STATION_ID, db);
      const nathan = await createUser('picklesnathan');
      const [playing, next] = [track('aaaaaaaaaaa'), track('bbbbbbbbbbb')];
      resolveTracks(playing, next);
      const started = await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, nathan);
      const promoted = await requestInQueue(MAIN_STATION_ID, next.canonicalUrl, nathan);
      return { nathan, started, promoted, title: playing.title };
    }
    async function previous() {
      return (await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).previous;
    }

    it('is null before anything has played, and "finished" for a track that played out', async () => {
      const { started, promoted, title } = await twoTracks();
      expect(await previous()).toBeNull();
      await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, started.id, db);
      const snapshot = await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db);
      expect(snapshot.current?.id).toBe(promoted.id);
      expect(snapshot.previous).toMatchObject({ id: started.id, title, endedBy: 'finished', skip: null });
      expect(Date.parse(snapshot.previous!.finishedAt)).not.toBeNaN();
    });

    it('names the moderator who skipped it', async () => {
      const { started } = await twoTracks();
      const moderator = await createUser('mod', 'mod');
      await skipCurrentTrack(MAIN_STATION_ID, 'Not now', moderator, db);
      expect(await previous()).toMatchObject({ id: started.id, endedBy: 'skipped', skip: { kind: 'moderator', by: 'mod' } });
    });

    it('says when the requester skipped their own track', async () => {
      const { nathan, started } = await twoTracks();
      await skipOwnTrack(started.id, nathan, db);
      expect(await previous()).toMatchObject({ id: started.id, endedBy: 'skipped', skip: { kind: 'requester', by: 'picklesnathan' } });
    });

    it('says when the station voted it off, naming nobody', async () => {
      const { started } = await twoTracks();
      await db.update(stationSettings).set({ skipDownvotes: 1 }).where(eq(stationSettings.stationId, MAIN_STATION_ID));
      await voteOnCurrentTrack(started.id, -1, await createUser('one'), 10, db);
      expect(await previous()).toMatchObject({ id: started.id, endedBy: 'skipped', skip: { kind: 'vote', by: null } });
      const [row] = await db
        .select({ skippedBy: queueItems.skippedBy, skippedByUserId: queueItems.skippedByUserId })
        .from(queueItems)
        .where(eq(queueItems.id, started.id));
      expect(row).toEqual({ skippedBy: 'vote', skippedByUserId: null });
    });

    it('names the moderator who blocked it under a rule while it played', async () => {
      const { started } = await twoTracks();
      const moderator = await createUser('mod', 'mod');
      const ruleId = await createRule(
        MAIN_STATION_ID,
        { name: 'Not here', description: '', enforcement: 'blocklist' },
        moderator,
        db,
      );
      await blockQueueItemMedia(started.id, { ruleIds: [ruleId], entryType: 'track' }, moderator, db);
      expect(await previous()).toMatchObject({ id: started.id, endedBy: 'skipped', skip: { kind: 'rule', by: 'mod' } });
    });
  });

  describe('a requester skipping their own track', () => {
    it('skips it the way a moderator would, without a vote or a moderation entry', async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const nathan = await createUser('picklesnathan');
      const swagy = await createUser('swagy_swagerson');
      const [mine, theirs] = [track('aaaaaaaaaaa'), track('bbbbbbbbbbb')];
      resolveTracks(mine, theirs);

      const playing = await requestInQueue(MAIN_STATION_ID, mine.canonicalUrl, nathan);
      const next = await requestInQueue(MAIN_STATION_ID, theirs.canonicalUrl, swagy);
      const before = (await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).revision;

      await expect(skipOwnTrack(playing.id, nathan, db)).resolves.toBe(MAIN_STATION_ID);

      const snapshot = await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db);
      expect(snapshot.current?.id).toBe(next.id);
      expect(snapshot.revision).toBeGreaterThan(before);
      const [row] = await db
        .select({ status: queueItems.status, finishedAt: queueItems.finishedAt })
        .from(queueItems)
        .where(eq(queueItems.id, playing.id));
      expect(row?.status).toBe('skipped');
      expect(row?.finishedAt).not.toBeNull();
      expect(await db.select().from(schema.votes)).toEqual([]);
      expect(await db.select().from(moderationActions)).toEqual([]);
    });

    it("refuses anybody else's track, a moderator's and an admin's included", async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const nathan = await createUser('picklesnathan');
      const swagy = await createUser('swagy_swagerson');
      const moderator = await createUser('mod', 'mod');
      const admin = await createUser('admin', 'admin');
      const playingTrack = track('aaaaaaaaaaa');
      resolveTracks(playingTrack);
      const playing = await requestInQueue(MAIN_STATION_ID, playingTrack.canonicalUrl, nathan);

      for (const who of [swagy, moderator, admin]) {
        await expect(skipOwnTrack(playing.id, who, db)).rejects.toMatchObject({
          code: 'NOT_YOUR_TRACK',
          status: 403,
        });
      }
      expect((await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).current?.id).toBe(playing.id);
    });

    it('refuses a track that does not exist, or is still waiting', async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const nathan = await createUser('picklesnathan');
      const [first, second] = [track('aaaaaaaaaaa'), track('bbbbbbbbbbb')];
      resolveTracks(first, second);
      const playing = await requestInQueue(MAIN_STATION_ID, first.canonicalUrl, nathan);
      const waiting = await requestInQueue(MAIN_STATION_ID, second.canonicalUrl, nathan);

      await expect(skipOwnTrack('00000000-0000-4000-8000-0000000000ff', nathan, db)).rejects.toMatchObject({
        code: 'QUEUE_ITEM_NOT_FOUND',
      });
      await expect(skipOwnTrack(waiting.id, nathan, db)).rejects.toMatchObject({ code: 'NOT_PLAYING', status: 409 });
      expect((await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).current?.id).toBe(playing.id);
    });

    it('does not take the next track with it once the station has moved on', async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const nathan = await createUser('picklesnathan');
      const moderator = await createUser('mod', 'mod');
      const [first, second] = [track('aaaaaaaaaaa'), track('bbbbbbbbbbb')];
      resolveTracks(first, second);
      // Both are Nathan's, so a stale skip of the first would be his to make on the second.
      const stale = await requestInQueue(MAIN_STATION_ID, first.canonicalUrl, nathan);
      const next = await requestInQueue(MAIN_STATION_ID, second.canonicalUrl, nathan);

      await skipCurrentTrack(MAIN_STATION_ID, 'Skipped first', moderator, db);
      expect((await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).current?.id).toBe(next.id);

      await expect(skipOwnTrack(stale.id, nathan, db)).rejects.toMatchObject({ code: 'NOT_PLAYING', status: 409 });
      expect((await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).current?.id).toBe(next.id);
    });

    it('skips once when the same skip arrives twice at the same moment', async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const nathan = await createUser('picklesnathan');
      const [first, second] = [track('aaaaaaaaaaa'), track('bbbbbbbbbbb')];
      resolveTracks(first, second);
      const playing = await requestInQueue(MAIN_STATION_ID, first.canonicalUrl, nathan);
      const next = await requestInQueue(MAIN_STATION_ID, second.canonicalUrl, nathan);

      const results = await Promise.allSettled([
        skipOwnTrack(playing.id, nathan, db),
        skipOwnTrack(playing.id, nathan, db),
      ]);

      expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
      expect(results.find((result) => result.status === 'rejected')).toMatchObject({
        reason: { code: 'NOT_PLAYING' },
      });
      expect((await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).current?.id).toBe(next.id);
    });
  });

  describe('the station header link', () => {
    it('is stored with the settings, shown in the snapshot, and taken down with null', async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const owner = await createUser('owner', 'admin');
      expect((await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).settings.headerLink).toBeNull();

      await updateStationSettings(
        MAIN_STATION_ID,
        { headerLink: { label: 'Community Puzzle', url: 'https://puzzle.example.dev/' } },
        owner,
        db,
      );
      expect((await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).settings.headerLink).toEqual({
        label: 'Community Puzzle',
        url: 'https://puzzle.example.dev/',
      });

      // Changing something else leaves the link alone.
      await updateStationSettings(MAIN_STATION_ID, { skipDownvotes: 4 }, owner, db);
      expect((await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).settings.headerLink).not.toBeNull();

      await updateStationSettings(MAIN_STATION_ID, { headerLink: null }, owner, db);
      expect((await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).settings.headerLink).toBeNull();
    });

    it('refuses another scheme even from a caller that skipped the route', async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const owner = await createUser('owner', 'admin');
      await expect(
        updateStationSettings(MAIN_STATION_ID, { headerLink: { label: 'x', url: 'javascript:alert(1)' } }, owner, db),
      ).rejects.toThrow();
      // And the table itself holds to http and https.
      await expect(
        db
          .update(stationSettings)
          .set({ headerLinkLabel: 'x', headerLinkUrl: 'javascript:alert(1)' })
          .where(eq(stationSettings.stationId, MAIN_STATION_ID)),
      ).rejects.toThrow();
      expect((await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).settings.headerLink).toBeNull();
    });
  });

  it('blocks a track so it drops out of the queue and cannot be requested again', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const swagy = await createUser('swagy_swagerson');
    const admin = await createUser('admin', 'admin');
    const moderator = await createUser('mod', 'mod');
    const playing = track('aaaaaaaaaaa');
    const banned = track('bbbbbbbbbbb');
    resolveTracks(playing, banned);

    await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, nathan);
    const queued = await requestInQueue(MAIN_STATION_ID, banned.canonicalUrl, swagy);
    const ruleId = await createRule(
      MAIN_STATION_ID,
      { name: 'No meme songs', description: '', enforcement: 'blocklist' },
      admin,
      db,
    );
    await blockQueueItemMedia(queued.id, { ruleIds: [ruleId], entryType: 'track' }, moderator, db);

    const snapshot = await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db);
    expect(snapshot.queue).toEqual([]);
    await expect(requestInQueue(MAIN_STATION_ID, banned.canonicalUrl, swagy)).rejects.toMatchObject({
      code: 'MEDIA_BLOCKED',
    });
  });

  it('blocks a link nobody has requested, and takes out what it already covers', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const swagy = await createUser('swagy_swagerson');
    const admin = await createUser('admin', 'admin');
    const playing = track('aaaaaaaaaaa');
    // Same channel as the track above, so blocking the artist covers both.
    const queued: MediaMetadata = { ...track('bbbbbbbbbbb'), providerArtistId: 'channel-aaaaaaaaaaa' };
    const never = track('ccccccccccc');
    resolveTracks(playing, queued, never);

    await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, swagy);
    await requestInQueue(MAIN_STATION_ID, queued.canonicalUrl, admin);
    const ruleId = await createRule(
      MAIN_STATION_ID,
      { name: 'No meme songs', description: '', enforcement: 'blocklist' },
      admin,
      db,
    );

    // A track the station has never seen, blocked before anyone asks for it.
    const blocked = await blockMediaByUrl(
      MAIN_STATION_ID,
      never.canonicalUrl,
      { ruleIds: [ruleId], entryType: 'track' },
      admin,
      db,
    );
    expect(blocked).toEqual({ label: 'Track ccccccccccc', removed: 0 });
    await expect(requestInQueue(MAIN_STATION_ID, never.canonicalUrl, swagy)).rejects.toMatchObject({
      code: 'MEDIA_BLOCKED',
    });

    // Blocking the channel takes the waiting request out with it.
    const channel = await blockMediaByUrl(
      MAIN_STATION_ID,
      playing.canonicalUrl,
      { ruleIds: [ruleId], entryType: 'artist' },
      admin,
      db,
    );
    expect(channel.label).toBe('Test Artist');
    expect(channel.removed).toBe(1);
    expect((await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).queue).toEqual([]);
  });

  it('takes a track someone else has waiting, but not one playing or already in your own queue', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const swagy = await createUser('swagy_swagerson');
    const playing = track('aaaaaaaaaaa');
    const waiting = track('bbbbbbbbbbb');
    const other = track('ccccccccccc');
    resolveTracks(playing, waiting, other);

    await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, nathan);
    await requestInQueue(MAIN_STATION_ID, waiting.canonicalUrl, nathan);
    await expect(requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, swagy)).rejects.toMatchObject({
      code: 'ALREADY_PLAYING',
    });
    // Nathan's copy waits too, but Swagy's turn may come first.
    await requestInQueue(MAIN_STATION_ID, waiting.canonicalUrl, swagy);

    // A second copy in one's own queue is refused, pointing at the first.
    const mine = await enqueueMedia(MAIN_STATION_ID, other.canonicalUrl, swagy, db);
    await expect(enqueueMedia(MAIN_STATION_ID, other.canonicalUrl, swagy, db)).rejects.toMatchObject({
      code: 'ALREADY_IN_YOUR_QUEUE',
      message: 'That track is already in your queue, at #2.',
      detail: { queueItemId: mine.id },
    });
  });

  it('gives the turn to the next track of whoever had a copy that just played', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const swagy = await createUser('swagy_swagerson');
    const bob = await createUser('bob');
    const opener = track('aaaaaaaaaaa');
    const shared = track('bbbbbbbbbbb');
    const swagyNext = track('ccccccccccc');
    const bobNext = track('ddddddddddd');
    resolveTracks(opener, shared, swagyNext, bobNext);

    const first = await requestInQueue(MAIN_STATION_ID, opener.canonicalUrl, nathan);
    const swagyShared = await requestInQueue(MAIN_STATION_ID, shared.canonicalUrl, swagy);
    await requestInQueue(MAIN_STATION_ID, swagyNext.canonicalUrl, swagy);
    await requestInQueue(MAIN_STATION_ID, shared.canonicalUrl, bob);
    const bobSecond = await requestInQueue(MAIN_STATION_ID, bobNext.canonicalUrl, bob);

    await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, first.id, db);
    expect((await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).current?.id).toBe(swagyShared.id);

    // Bob's copy comes up inside the repeat cooldown: it goes, and his next
    // track plays on his turn rather than Swagy's.
    await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, swagyShared.id, db);
    const after = await getStationSnapshot(MAIN_STATION_ID, bob, onSite(0), db);
    expect(after.current?.id).toBe(bobSecond.id);
    expect(after.myNotices).toEqual([
      expect.objectContaining({
        message: 'That track played less than a minute ago, so it came out of your queue. Your next track took its turn.',
      }),
    ]);
  });

  it('rejects a track that started inside the repeat cooldown', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const swagy = await createUser('swagy_swagerson');
    const moderator = await createUser('mod', 'mod');
    const recent = track('aaaaaaaaaaa');
    resolveTracks(recent);

    await requestInQueue(MAIN_STATION_ID, recent.canonicalUrl, nathan);
    await skipCurrentTrack(MAIN_STATION_ID, 'Testing the repeat cooldown', moderator, db);

    await expect(requestInQueue(MAIN_STATION_ID, recent.canonicalUrl, swagy)).rejects.toMatchObject({
      code: 'TRACK_RECENTLY_PLAYED',
      message: 'That track played less than a minute ago. Try again in 90 minutes.',
    });
  });

  it('tells the requester why a pending track was dropped at playback time', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const swagy = await createUser('swagy_swagerson');
    const moderator = await createUser('mod', 'mod');
    const repeated = track('aaaaaaaaaaa');
    const filler = track('bbbbbbbbbbb');
    resolveTracks(repeated, filler);

    // Under a short cooldown the second request is accepted, which is the only
    // way to have one waiting when an admin raises the setting over it.
    await db.update(stationSettings).set({ repeatCooldownSeconds: 300 }).where(eq(stationSettings.stationId, MAIN_STATION_ID));
    const first = await requestInQueue(MAIN_STATION_ID, repeated.canonicalUrl, nathan);
    await skipCurrentTrack(MAIN_STATION_ID, 'Making room for the filler', moderator, db);
    await db
      .update(queueItems)
      .set({ startedAt: new Date(Date.now() - 600_000) })
      .where(eq(queueItems.id, first.id));

    await requestInQueue(MAIN_STATION_ID, filler.canonicalUrl, nathan);
    const pending = await requestInQueue(MAIN_STATION_ID, repeated.canonicalUrl, swagy);
    await db
      .update(stationSettings)
      .set({ repeatCooldownSeconds: 5_400 })
      .where(eq(stationSettings.stationId, MAIN_STATION_ID));

    await skipCurrentTrack(MAIN_STATION_ID, 'Reaching the pending request', moderator, db);

    const dropped = await getStationSnapshot(MAIN_STATION_ID, swagy, onSite(1), db);
    expect(dropped.myQueue).toEqual([]);
    expect(dropped.myNotices).toMatchObject([
      {
        queueItemId: pending.id,
        title: repeated.title,
        artist: repeated.artist,
        message: 'That track played 10 minutes ago, so it came out of your queue.',
      },
    ]);

    // The internal log keeps its own wording, and nobody else is told.
    const [row] = await db
      .select({ reason: queueItems.moderationReason, status: queueItems.status })
      .from(queueItems)
      .where(eq(queueItems.id, pending.id));
    expect(row).toMatchObject({ status: 'removed' });
    expect(row?.reason).toContain('Automatic playback check:');
    expect((await getStationSnapshot(MAIN_STATION_ID, nathan, onSite(1), db)).myNotices).toEqual([]);

    await dismissQueueNotice(pending.id, swagy, db);
    expect((await getStationSnapshot(MAIN_STATION_ID, swagy, onSite(1), db)).myNotices).toEqual([]);
  });

  it('refuses to dismiss a notice that belongs to somebody else', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const swagy = await createUser('swagy_swagerson');
    const queued = track('aaaaaaaaaaa');
    resolveTracks(queued);

    const mine = await requestInQueue(MAIN_STATION_ID, queued.canonicalUrl, nathan);
    await db
      .update(queueItems)
      .set({ status: 'removed', listenerNotice: 'That track played moments ago.' })
      .where(eq(queueItems.id, mine.id));

    await expect(dismissQueueNotice(mine.id, swagy, db)).rejects.toMatchObject({
      code: 'NOTICE_NOT_FOUND',
    });
    expect((await getStationSnapshot(MAIN_STATION_ID, nathan, onSite(1), db)).myNotices).toHaveLength(1);
  });

  it('advances only after the playing track has run its duration', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const playing = track('aaaaaaaaaaa', 120);
    const next = track('bbbbbbbbbbb', 120);
    resolveTracks(playing, next);

    const started = await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, nathan);
    const promoted = await requestInQueue(MAIN_STATION_ID, next.canonicalUrl, nathan);

    expect(await advanceIfExpired(MAIN_STATION_ID, db)).toBe(false);

    await db
      .update(queueItems)
      .set({ startedAt: new Date(Date.now() - 121_000) })
      .where(eq(queueItems.id, started.id));

    expect(await advanceIfExpired(MAIN_STATION_ID, db)).toBe(true);
    const [state] = await db
      .select({ currentQueueItemId: stationState.currentQueueItemId })
      .from(stationState)
      .where(eq(stationState.stationId, MAIN_STATION_ID));
    expect(state?.currentQueueItemId).toBe(promoted.id);
  });

  it('alternates turns between two people who both have tracks waiting', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const swagy = await createUser('swagy_swagerson');
    const [a1, a2, b1] = [track('aaaaaaaaaaa'), track('bbbbbbbbbbb'), track('ccccccccccc')];
    resolveTracks(a1, a2, b1);

    const first = await requestInQueue(MAIN_STATION_ID, a1.canonicalUrl, nathan);
    const nathanSecond = await requestInQueue(MAIN_STATION_ID, a2.canonicalUrl, nathan);
    const swagyFirst = await requestInQueue(MAIN_STATION_ID, b1.canonicalUrl, swagy);

    // Nathan holds his seat while playing, so Swagy is genuinely next.
    expect((await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).queue.map((i) => i.id)).toEqual([
      swagyFirst.id,
      nathanSecond.id,
    ]);

    await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, first.id, db);
    const afterFirst = await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db);
    expect(afterFirst.current?.id).toBe(swagyFirst.id);
    expect(afterFirst.queue.map((i) => i.id)).toEqual([nathanSecond.id]);

    await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, swagyFirst.id, db);
    expect((await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).current?.id).toBe(nathanSecond.id);
  });

  it('drops someone out of the rotation when their queue empties', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const playing = track('aaaaaaaaaaa');
    resolveTracks(playing);

    const started = await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, nathan);
    await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, started.id, db);

    const seats = await db.select().from(schema.stationSeats).where(eq(schema.stationSeats.userId, nathan.id));
    expect(seats).toEqual([]);
  });

  it("shuffles only the listener's own waiting tracks, keeping every one", async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const swagy = await createUser('swagy');
    const ids = Array.from({ length: 8 }, (_, index) => `n${String(index).padStart(10, '0')}`);
    const theirs = ['s0000000000', 's0000000001', 's0000000002'];
    const playing = track('p0000000000');
    resolveTracks(...[...ids, ...theirs].map((id) => track(id)), playing);
    // A track of nathan's playing now stays where it is.
    await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, nathan);
    for (const id of ids) await enqueueMedia(MAIN_STATION_ID, track(id).canonicalUrl, nathan, db);
    for (const id of theirs) await enqueueMedia(MAIN_STATION_ID, track(id).canonicalUrl, swagy, db);
    const order = async (user: AuthenticatedUser) =>
      (await getStationSnapshot(MAIN_STATION_ID, user, onSite(1), db)).myQueue.map((item) => item.media.providerMediaId);

    let after = await order(nathan);
    // One in 40,320 shuffles leaves it as it was, so a few tries make that vanish.
    for (let tries = 0; tries < 5 && after.join() === ids.join(); tries += 1) {
      await shuffleMyQueue(nathan, db);
      after = await order(nathan);
    }
    expect(after).not.toEqual(ids);
    expect([...after].sort()).toEqual([...ids].sort());
    expect(await order(swagy)).toEqual(theirs);
    expect((await getStationSnapshot(MAIN_STATION_ID, nathan, onSite(1), db)).current?.media.providerMediaId).toBe(
      playing.providerMediaId,
    );
  });

  it('shuffles with Fisher–Yates over the random draws it is given', () => {
    // Drawing zero every time rotates the list by one: each item swaps with the first.
    expect(shuffled([1, 2, 3, 4], () => 0)).toEqual([2, 3, 4, 1]);
    // Drawing the top every time leaves it as it was.
    expect(shuffled([1, 2, 3, 4], (max) => max - 1)).toEqual([1, 2, 3, 4]);
    expect(shuffled([])).toEqual([]);
  });

  it("puts an Add next request at the top of a listener's own queue", async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const [first, second, third, fourth] = ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc', 'ddddddddddd'].map((id) => track(id));
    resolveTracks(first!, second!, third!, fourth!);
    await enqueueMedia(MAIN_STATION_ID, first!.canonicalUrl, nathan, db);
    await enqueueMedia(MAIN_STATION_ID, second!.canonicalUrl, nathan, db);
    await enqueueMedia(MAIN_STATION_ID, third!.canonicalUrl, nathan, db, { next: true });
    await enqueueMedia(MAIN_STATION_ID, fourth!.canonicalUrl, nathan, db);

    const mine = (await getStationSnapshot(MAIN_STATION_ID, nathan, onSite(1), db)).myQueue;
    expect(mine.map((item) => item.media.title)).toEqual([
      'Track ccccccccccc',
      'Track aaaaaaaaaaa',
      'Track bbbbbbbbbbb',
      'Track ddddddddddd',
    ]);

    // And it is the one that plays on their turn.
    await joinQueue(MAIN_STATION_ID, nathan, db);
    expect((await getStationSnapshot(MAIN_STATION_ID, nathan, onSite(1), db)).current?.media.title).toBe('Track ccccccccccc');
  });

  it('keeps a personal queue in the order the owner sets', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const [playing, second, third] = [
      track('aaaaaaaaaaa'),
      track('bbbbbbbbbbb'),
      track('ccccccccccc'),
    ];
    resolveTracks(playing, second, third);

    await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, nathan);
    const b = await requestInQueue(MAIN_STATION_ID, second.canonicalUrl, nathan);
    const c = await requestInQueue(MAIN_STATION_ID, third.canonicalUrl, nathan);

    expect((await getStationSnapshot(MAIN_STATION_ID, nathan, onSite(1), db)).myQueue.map((i) => i.id)).toEqual([b.id, c.id]);

    await moveMyTracks([c.id], 0, nathan, db);
    const reordered = await getStationSnapshot(MAIN_STATION_ID, nathan, onSite(1), db);
    expect(reordered.myQueue.map((i) => i.id)).toEqual([c.id, b.id]);
    // The station queue shows only their next one, which is now the reordered first.
    expect(reordered.queue.map((i) => i.id)).toEqual([c.id]);
  });

  it('lets someone take their own waiting track back out', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const [playing, second] = [track('aaaaaaaaaaa'), track('bbbbbbbbbbb')];
    resolveTracks(playing, second);

    await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, nathan);
    const waiting = await requestInQueue(MAIN_STATION_ID, second.canonicalUrl, nathan);

    await withdrawQueuedTracks([waiting.id], nathan, db);

    expect((await getStationSnapshot(MAIN_STATION_ID, nathan, onSite(1), db)).myQueue.map(({ id }) => id)).toEqual([]);
  });

  it('records nothing in the moderation log when someone withdraws their own track', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const [playing, second] = [track('aaaaaaaaaaa'), track('bbbbbbbbbbb')];
    resolveTracks(playing, second);
    await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, nathan);
    const waiting = await requestInQueue(MAIN_STATION_ID, second.canonicalUrl, nathan);

    await withdrawQueuedTracks([waiting.id], nathan, db);

    expect(await db.select().from(moderationActions)).toHaveLength(0);
  });

  it('drops someone out of the rotation once they withdraw their last track', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const [playing, only] = [track('aaaaaaaaaaa'), track('bbbbbbbbbbb')];
    resolveTracks(playing, only);
    await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, nathan);
    const waiting = await requestInQueue(MAIN_STATION_ID, only.canonicalUrl, nathan);

    await withdrawQueuedTracks([waiting.id], nathan, db);

    const seats = await db.select().from(schema.stationSeats).where(eq(schema.stationSeats.userId, nathan.id));
    expect(seats).toEqual([]);
  });

  it('refuses to withdraw a track belonging to someone else', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const swagy = await createUser('swagy_swagerson');
    const [playing, second] = [track('aaaaaaaaaaa'), track('bbbbbbbbbbb')];
    resolveTracks(playing, second);

    await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, nathan);
    const theirs = await requestInQueue(MAIN_STATION_ID, second.canonicalUrl, nathan);

    await expect(withdrawQueuedTracks([theirs.id], swagy, db)).rejects.toMatchObject({
      code: 'NOT_YOUR_QUEUED_TRACK',
    });
    expect((await getStationSnapshot(MAIN_STATION_ID, nathan, onSite(1), db)).myQueue.map(({ id }) => id)).toEqual([theirs.id]);
  });

  it('refuses to withdraw the track that is already playing', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const [playing] = [track('aaaaaaaaaaa')];
    resolveTracks(playing);
    // The first track enqueued into an idle station starts playing straight away.
    const started = await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, nathan);
    expect((await getStationSnapshot(MAIN_STATION_ID, nathan, onSite(1), db)).current?.id).toBe(started.id);

    await expect(withdrawQueuedTracks([started.id], nathan, db)).rejects.toMatchObject({
      code: 'NOT_YOUR_QUEUED_TRACK',
    });
  });

  describe('taking several of your own tracks back at once', () => {
    async function queueOf(user: AuthenticatedUser, ids: string[]) {
      const tracks = ids.map((id) => track(id));
      resolveTracks(...tracks);
      const items = [];
      for (const item of tracks) items.push(await requestInQueue(MAIN_STATION_ID, item.canonicalUrl, user));
      return items;
    }
    const mine = async (user: AuthenticatedUser) =>
      (await getStationSnapshot(MAIN_STATION_ID, user, onSite(1), db)).myQueue.map(({ id }) => id);
    const revision = async () => (await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).revision;

    it('takes out the whole selection with one revision, and keeps the rest in order', async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const nathan = await createUser('picklesnathan');
      const [, b, c, d, e] = await queueOf(nathan, ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc', 'ddddddddddd', 'eeeeeeeeeee']);
      const before = await revision();

      expect(await withdrawQueuedTracks([b!.id, d!.id, e!.id], nathan, db)).toBe(MAIN_STATION_ID);

      expect(await mine(nathan)).toEqual([c!.id]);
      expect(await revision()).toBe(before + 1);
      expect(await db.select().from(moderationActions)).toHaveLength(0);
    });

    it('gives up the seat when the selection was everything waiting', async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const nathan = await createUser('picklesnathan');
      const [, b, c] = await queueOf(nathan, ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc']);
      await joinQueue(MAIN_STATION_ID, nathan, db);

      await withdrawQueuedTracks([b!.id, c!.id], nathan, db);

      const seats = await db.select().from(schema.stationSeats).where(eq(schema.stationSeats.userId, nathan.id));
      expect(seats).toEqual([]);
    });

    it('takes nothing out when any of the selection is not yours waiting', async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const nathan = await createUser('picklesnathan');
      const swagy = await createUser('swagy_swagerson');
      const [playing, b, c] = await queueOf(nathan, ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc']);
      const [theirs] = await queueOf(swagy, ['ddddddddddd']);
      const before = await revision();

      await expect(withdrawQueuedTracks([b!.id, theirs!.id], nathan, db)).rejects.toMatchObject({
        code: 'NOT_YOUR_QUEUED_TRACK',
      });
      // The track already playing is the station's, so it spoils the selection too.
      await expect(withdrawQueuedTracks([c!.id, playing!.id], nathan, db)).rejects.toMatchObject({
        code: 'NOT_YOUR_QUEUED_TRACK',
      });

      expect(await mine(nathan)).toEqual([b!.id, c!.id]);
      expect(await mine(swagy)).toEqual([theirs!.id]);
      expect(await revision()).toBe(before);
    });
  });

  it('moves one of your tracks to any place in your queue, and leaves your turn alone', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const swagy = await createUser('swagy_swagerson');
    const tracks = ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc', 'ddddddddddd', 'eeeeeeeeeee'].map((id) => track(id));
    const theirs = track('fffffffffff');
    resolveTracks(...tracks, theirs);
    const items = [];
    for (const item of tracks) items.push(await requestInQueue(MAIN_STATION_ID, item.canonicalUrl, nathan));
    const [, b, c, d, e] = items;
    await requestInQueue(MAIN_STATION_ID, theirs.canonicalUrl, swagy);
    await joinQueue(MAIN_STATION_ID, nathan, db);
    await joinQueue(MAIN_STATION_ID, swagy, db);
    const seatsBefore = await db.select().from(schema.stationSeats);
    const order = async () => (await getStationSnapshot(MAIN_STATION_ID, nathan, onSite(1), db)).myQueue.map(({ id }) => id);
    const revision = async () => (await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).revision;

    // Down the list, as a drag from the top would put it.
    expect(await moveMyTracks([b!.id], 2, nathan, db)).toBe(MAIN_STATION_ID);
    expect(await order()).toEqual([c!.id, d!.id, b!.id, e!.id]);
    // Up to the top, and a place past the end is the end.
    await moveMyTracks([e!.id], 0, nathan, db);
    expect(await order()).toEqual([e!.id, c!.id, d!.id, b!.id]);
    const before = await revision();
    await moveMyTracks([c!.id], 99, nathan, db);
    expect(await order()).toEqual([e!.id, d!.id, b!.id, c!.id]);
    expect(await revision()).toBe(before + 1);

    // Seats are the rotation; a listener's own order never touches them.
    expect(await db.select().from(schema.stationSeats)).toEqual(seatsBefore);
  });

  it('moves a selection of your tracks as one block, in queue order, all or nothing', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const swagy = await createUser('swagy_swagerson');
    const tracks = ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc', 'ddddddddddd', 'eeeeeeeeeee', 'fffffffffff'].map((id) =>
      track(id),
    );
    const theirs = track('ggggggggggg');
    resolveTracks(...tracks, theirs);
    const items = [];
    // The first one starts playing; the other five wait in nathan's queue.
    for (const item of tracks) items.push(await requestInQueue(MAIN_STATION_ID, item.canonicalUrl, nathan));
    const [, b, c, d, e, f] = items.map((item) => item!.id);
    const swagys = await requestInQueue(MAIN_STATION_ID, theirs.canonicalUrl, swagy);
    const order = async () => (await getStationSnapshot(MAIN_STATION_ID, nathan, onSite(1), db)).myQueue.map(({ id }) => id);
    const revision = async () => (await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).revision;
    expect(await order()).toEqual([b, c, d, e, f]);

    // Named in any order, the block keeps queue order; the place counts the rest of the queue.
    expect(await moveMyTracks([e!, b!], 2, nathan, db)).toBe(MAIN_STATION_ID);
    expect(await order()).toEqual([c, d, b, e, f]);
    // To the top, and past the end is the end.
    await moveMyTracks([f!, d!], 0, nathan, db);
    expect(await order()).toEqual([d, f, c, b, e]);
    await moveMyTracks([d!, c!], 99, nathan, db);
    expect(await order()).toEqual([f, b, e, d, c]);

    // One that is not theirs, or not waiting any more, and nothing moves at all.
    const before = await revision();
    await expect(moveMyTracks([b!, swagys.id], 0, nathan, db)).rejects.toMatchObject({ code: 'NOT_YOUR_TRACK' });
    await expect(moveMyTracks([e!, items[0]!.id], 0, nathan, db)).rejects.toMatchObject({ code: 'NOT_YOUR_TRACK' });
    expect(await order()).toEqual([f, b, e, d, c]);
    expect(await revision()).toBe(before);
  });

  it('refuses to reorder a track belonging to someone else', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const swagy = await createUser('swagy_swagerson');
    const [playing, second] = [track('aaaaaaaaaaa'), track('bbbbbbbbbbb')];
    resolveTracks(playing, second);

    await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, nathan);
    const theirs = await requestInQueue(MAIN_STATION_ID, second.canonicalUrl, nathan);

    await expect(moveMyTracks([theirs.id], 0, swagy, db)).rejects.toMatchObject({
      code: 'NOT_YOUR_TRACK',
    });
  });

  it('lets a moderator reorder the station rotation but keeps the current DJ last', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const swagy = await createUser('swagy_swagerson');
    const peezy = await createUser('peezy');
    const moderator = await createUser('radio_mod', 'mod');
    const [playing, nathanNext, swagyNext, peezyNext] = [
      track('aaaaaaaaaaa'),
      track('bbbbbbbbbbb'),
      track('ccccccccccc'),
      track('ddddddddddd'),
    ];
    resolveTracks(playing, nathanNext, swagyNext, peezyNext);

    const current = await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, nathan);
    const swagyItem = await requestInQueue(MAIN_STATION_ID, swagyNext.canonicalUrl, swagy);
    const peezyItem = await requestInQueue(MAIN_STATION_ID, peezyNext.canonicalUrl, peezy);
    const nathanItem = await requestInQueue(MAIN_STATION_ID, nathanNext.canonicalUrl, nathan);

    expect((await getStationSnapshot(MAIN_STATION_ID, moderator, onSite(4), db)).queue.map(({ id }) => id)).toEqual([
      swagyItem.id,
      peezyItem.id,
      nathanItem.id,
    ]);

    await reorderStationQueue(MAIN_STATION_ID, [peezyItem.id, swagyItem.id, nathanItem.id], moderator, db);
    expect((await getStationSnapshot(MAIN_STATION_ID, moderator, onSite(4), db)).queue.map(({ id }) => id)).toEqual([
      peezyItem.id,
      swagyItem.id,
      nathanItem.id,
    ]);

    await expect(
      reorderStationQueue(MAIN_STATION_ID, [nathanItem.id, peezyItem.id, swagyItem.id], moderator, db),
    ).rejects.toMatchObject({ code: 'CURRENT_DJ_LOCKED' });

    await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, current.id, db);
    expect((await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).current?.id).toBe(peezyItem.id);
    const actions = await db
      .select({ action: moderationActions.action })
      .from(moderationActions)
      .where(eq(moderationActions.actorUserId, moderator.id));
    expect(actions.map(({ action }) => action)).toEqual(['reorder_station_queue']);
  });

  it('lets an admin clear a whole personal queue', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const admin = await createUser('mod', 'admin');
    const [playing, second, third] = [
      track('aaaaaaaaaaa'),
      track('bbbbbbbbbbb'),
      track('ccccccccccc'),
    ];
    resolveTracks(playing, second, third);

    await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, nathan);
    await requestInQueue(MAIN_STATION_ID, second.canonicalUrl, nathan);
    await requestInQueue(MAIN_STATION_ID, third.canonicalUrl, nathan);

    expect(await clearUserQueue(nathan.id, 'Queue full of memes', admin, db)).toBe(2);
    const snapshot = await getStationSnapshot(MAIN_STATION_ID, nathan, onSite(1), db);
    expect(snapshot.myQueue).toEqual([]);
    expect(snapshot.queue).toEqual([]);
    // The track already playing is left alone.
    expect(snapshot.current).not.toBeNull();
  });

  describe('adding a whole playlist in the background', () => {
    const notify = vi.fn();
    /** n tracks with eleven-character ids, as YouTube's are. */
    const tracks = (n: number, from = 0) =>
      Array.from({ length: n }, (_, index) => track(`t${String(from + index).padStart(10, '0')}`));
    async function add(user: AuthenticatedUser, urls: string[], confirmed = true) {
      vi.mocked(listPlaylistTrackUrls).mockResolvedValue(urls);
      const source = await providerPlaylistSource('https://www.youtube.com/playlist?list=PL123');
      const started = await startQueueJob(MAIN_STATION_ID, user, source, { confirmed, notify, db });
      return { started, job: await settledQueueJob(user.id) };
    }
    const myQueue = async (user: AuthenticatedUser) =>
      (await getStationSnapshot(MAIN_STATION_ID, user, onSite(1), db)).myQueue.map((item) => item.media.providerMediaId);

    it('adds every track in order, reporting what it could not take', async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const nathan = await createUser('picklesnathan');
      const [good, alsoGood] = tracks(2);
      const tooLong = track('ccccccccccc', 9_999);
      resolveTracks(good!, alsoGood!, tooLong);

      const { started, job } = await add(nathan, [good!.canonicalUrl, tooLong.canonicalUrl, alsoGood!.canonicalUrl]);

      expect(started).toEqual({ status: 'started', total: 3 });
      expect(job).toMatchObject({ state: 'done', total: 3, done: 3, added: 2 });
      expect(job!.skipped[0]?.reason).toBe('Tracks can be up to 7:00 long.');
      expect(await myQueue(nathan)).toEqual([good!.providerMediaId, alsoGood!.providerMediaId]);
      // Into their own queue; nothing plays until they join.
      expect((await getStationSnapshot(MAIN_STATION_ID, nathan, onSite(1), db)).current).toBeNull();
      expect((await getStationSnapshot(MAIN_STATION_ID, nathan, onSite(1), db)).addingJob?.state).toBe('done');
      expect(notify).toHaveBeenCalledWith(MAIN_STATION_ID);
    });

    it('forgets a finished job once its listener dismisses it, and nothing else', async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const nathan = await createUser('picklesnathan');
      const [good] = tracks(1);
      resolveTracks(good!);
      const { job } = await add(nathan, [good!.canonicalUrl]);
      const addingJob = async () => (await getStationSnapshot(MAIN_STATION_ID, nathan, onSite(1), db)).addingJob;

      // Someone else's id, or an older job's, changes nothing.
      dismissQueueJob(nathan.id, '99999999-9999-4999-8999-999999999999');
      expect((await addingJob())?.id).toBe(job!.id);

      dismissQueueJob(nathan.id, job!.id);
      expect(await addingJob()).toBeNull();

      // A job still running keeps showing its progress.
      jobs.set(nathan.id, { ...job!, state: 'running', userId: nathan.id, stationId: MAIN_STATION_ID });
      dismissQueueJob(nathan.id, job!.id);
      expect((await addingJob())?.state).toBe('running');
      jobs.delete(nathan.id);
    });

    it('gets past the first fifty, and picks up where it left off when added again', async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const nathan = await createUser('picklesnathan');
      const all = tracks(120);
      resolveTracks(...all);

      // The first fifty were queued before, by an earlier add that stopped.
      for (const item of all.slice(0, 50)) await enqueueMedia(MAIN_STATION_ID, item.canonicalUrl, nathan, db);

      const { started, job } = await add(nathan, all.map((item) => item.canonicalUrl));
      expect(started).toEqual({ status: 'started', total: 70 });
      expect(job).toMatchObject({ state: 'done', added: 70, skipped: [] });
      expect(await myQueue(nathan)).toEqual(all.map((item) => item.providerMediaId));
    }, 30_000);

    it('leaves out repeats and what is already queued, without counting them', async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const nathan = await createUser('picklesnathan');
      const [first, second, third] = tracks(3);
      resolveTracks(first!, second!, third!);
      await enqueueMedia(MAIN_STATION_ID, second!.canonicalUrl, nathan, db);

      const { started, job } = await add(nathan, [
        first!.canonicalUrl,
        second!.canonicalUrl,
        first!.canonicalUrl,
        third!.canonicalUrl,
      ]);
      expect(started).toEqual({ status: 'started', total: 2 });
      expect(job).toMatchObject({ added: 2, skipped: [] });

      const again = await add(nathan, [first!.canonicalUrl, second!.canonicalUrl]);
      expect(again.started).toEqual({ status: 'nothing', message: 'Those tracks are all in your queue already.' });
    });

    it('stops when the day\'s allowance of new checks runs out, and cached tracks cost nothing', async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const nathan = await createUser('picklesnathan');
      const all = tracks(30);
      resolveTracks(...all);
      // Ten new checks left today. The first five tracks are cached, so free.
      await recordLookupUsage(nathan.id, { checks: 490, youtubeUnits: 0 }, db);
      for (const item of all.slice(0, 5)) cachedUrls.add(item.canonicalUrl);

      const { job } = await add(nathan, all.map((item) => item.canonicalUrl));
      expect(job).toMatchObject({ state: 'stopped', added: 15, message: 'Added 15. You can add the rest tomorrow.' });
      expect(await myQueue(nathan)).toEqual(all.slice(0, 15).map((item) => item.providerMediaId));
    });

    it('asks first when the add would use a large part of what is left today', async () => {
      expect(needsConfirmation(0, 500)).toBe(false);
      expect(needsConfirmation(249, 500)).toBe(false);
      expect(needsConfirmation(250, 500)).toBe(true);
      expect(needsConfirmation(5, 0)).toBe(true);

      await ensureStationExists(MAIN_STATION_ID, db);
      const nathan = await createUser('picklesnathan');
      const all = tracks(60);
      resolveTracks(...all);
      await recordLookupUsage(nathan.id, { checks: 400, youtubeUnits: 0 }, db);

      const asked = await add(nathan, all.map((item) => item.canonicalUrl), false);
      expect(asked.started).toEqual({ status: 'confirm' });
      expect(await myQueue(nathan)).toEqual([]);

      const confirmed = await add(nathan, all.map((item) => item.canonicalUrl), true);
      expect(confirmed.started).toEqual({ status: 'started', total: 60 });
    });

    it('refuses a playlist with nothing playable in it', async () => {
      vi.mocked(listPlaylistTrackUrls).mockResolvedValue([]);
      await expect(providerPlaylistSource('https://www.youtube.com/playlist?list=PL123')).rejects.toMatchObject({
        code: 'PLAYLIST_EMPTY',
      });
    });
  });

  it('refuses a track the playback host cannot reach', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const blocked = track('aaaaaaaaaaa');
    resolveTracks(blocked);
    playbackIssues.set(
      blocked.canonicalUrl,
      new MediaLookupError(
        'YOUTUBE_REGION_BLOCKED',
        'That video is not available to the playback host in AE.',
      ),
    );

    await expect(requestInQueue(MAIN_STATION_ID, blocked.canonicalUrl, nathan)).rejects.toMatchObject({
      code: 'YOUTUBE_REGION_BLOCKED',
    });
  });

  it('refuses a vote on your own request', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const playing = track('aaaaaaaaaaa');
    resolveTracks(playing);

    const started = await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, nathan);
    await expect(voteOnCurrentTrack(started.id, 1, nathan, 10, db)).rejects.toMatchObject({
      code: 'OWN_TRACK',
    });
  });

  it('skips a track once enough of the station votes it down', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const [playing, next] = [track('aaaaaaaaaaa'), track('bbbbbbbbbbb')];
    resolveTracks(playing, next);

    const started = await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, nathan);
    const promoted = await requestInQueue(MAIN_STATION_ID, next.canonicalUrl, nathan);
    await db.update(stationSettings).set({ skipDownvotes: 2 }).where(eq(stationSettings.stationId, MAIN_STATION_ID));

    const voters = [await createUser('one'), await createUser('two')];
    await voteOnCurrentTrack(started.id, -1, voters[0]!, 10, db);
    expect((await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).current?.id).toBe(started.id);

    await voteOnCurrentTrack(started.id, -1, voters[1]!, 10, db);
    const afterSkip = await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db);
    expect(afterSkip.current?.id).toBe(promoted.id);
  });

  it('uses eligible signed-in station listeners for ratio skips', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const requester = await createUser('requester');
    const voter = await createUser('voter');
    const [playing, next] = [track('aaaaaaaaaaa'), track('bbbbbbbbbbb')];
    resolveTracks(playing, next);

    const started = await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, requester);
    const promoted = await requestInQueue(MAIN_STATION_ID, next.canonicalUrl, requester);
    await db
      .update(stationSettings)
      .set({ skipMode: 'ratio', skipRatioPercent: 50 })
      .where(eq(stationSettings.stationId, MAIN_STATION_ID));

    await voteOnCurrentTrack(started.id, -1, voter, 2, db);

    expect((await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).current?.id).toBe(promoted.id);
  });

  it('hides requesters while the station is blind, except from mods and admins', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const swagy = await createUser('swagy_swagerson');
    const moderator = await createUser('mod', 'mod');
    const [playing, second] = [track('aaaaaaaaaaa'), track('bbbbbbbbbbb')];
    resolveTracks(playing, second);

    await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, nathan);
    await requestInQueue(MAIN_STATION_ID, second.canonicalUrl, swagy);
    await db.update(stationSettings).set({ revealRequester: false }).where(eq(stationSettings.stationId, MAIN_STATION_ID));

    const listener = await getStationSnapshot(MAIN_STATION_ID, swagy, onSite(2), db);
    expect(listener.current?.requestedBy).toBeNull();
    // Your own track stays yours, since hiding it from you would be pointless.
    expect(listener.myQueue[0]?.requestedBy?.username).toBe('swagy_swagerson');

    const moderatorView = await getStationSnapshot(MAIN_STATION_ID, moderator, onSite(2), db);
    expect(moderatorView.current?.requestedBy?.username).toBe('picklesnathan');
  });

  it('ranks selectors by the score their played tracks earned', async () => {
    await ensureStationExists(MAIN_STATION_ID, db);
    const nathan = await createUser('picklesnathan');
    const swagy = await createUser('swagy_swagerson');
    const admin = await createUser('mod', 'admin');
    const liked = track('aaaaaaaaaaa');
    const disliked = track('bbbbbbbbbbb');
    resolveTracks(liked, disliked);

    const first = await requestInQueue(MAIN_STATION_ID, liked.canonicalUrl, nathan);
    const second = await requestInQueue(MAIN_STATION_ID, disliked.canonicalUrl, swagy);
    await voteOnCurrentTrack(first.id, 1, swagy, 10, db);
    await voteOnCurrentTrack(first.id, 1, admin, 10, db);
    await skipCurrentTrack(MAIN_STATION_ID, 'Next', admin, db);
    await voteOnCurrentTrack(second.id, -1, nathan, 10, db);

    // The track on air counts once it ends, as in the stats and the history.
    const snapshot = await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db);
    expect(snapshot.selectorStats.map((entry) => [entry.user.username, entry.score])).toEqual([
      ['picklesnathan', 2],
    ]);
    // It ends: the list kept for the station is read again.
    await skipCurrentTrack(MAIN_STATION_ID, 'Next', admin, db);
    const after = await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db);
    expect(after.selectorStats.map((entry) => [entry.user.username, entry.score])).toEqual([
      ['picklesnathan', 2],
      ['swagy_swagerson', -1],
    ]);
  });

  describe('off air', () => {
    it('refuses requests, lets the playing track finish, and starts nothing after it', async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const nathan = await createUser('picklesnathan');
      const swagy = await createUser('swagy_swagerson');
      const moderator = await createUser('mod', 'mod');
      const [playing, waiting, refused] = [
        track('aaaaaaaaaaa'),
        track('bbbbbbbbbbb'),
        track('ccccccccccc'),
      ];
      resolveTracks(playing, waiting, refused);

      const started = await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, nathan);
      const queued = await requestInQueue(MAIN_STATION_ID, waiting.canonicalUrl, swagy);
      await setOnAir(MAIN_STATION_ID, false, moderator, db);

      await expect(
        requestInQueue(MAIN_STATION_ID, refused.canonicalUrl, swagy),
      ).rejects.toMatchObject({ code: 'STATION_OFF_AIR' });

      // The track playing is left alone; when it ends, nothing takes its place.
      expect((await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).current?.id).toBe(started.id);
      await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, started.id, db);
      const quiet = await getStationSnapshot(MAIN_STATION_ID, swagy, onSite(1), db);
      expect(quiet.onAir).toBe(false);
      expect(quiet.current).toBeNull();
      expect(quiet.myQueue.map(({ id }) => id)).toEqual([queued.id]);

      // Back on air, the waiting queue carries on where it was.
      await setOnAir(MAIN_STATION_ID, true, moderator, db);
      expect((await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).current?.id).toBe(queued.id);
    });

    it('keeps a skipped track from being replaced while off air', async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const nathan = await createUser('picklesnathan');
      const swagy = await createUser('swagy_swagerson');
      const moderator = await createUser('mod', 'mod');
      const [playing, waiting] = [track('aaaaaaaaaaa'), track('bbbbbbbbbbb')];
      resolveTracks(playing, waiting);

      await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, nathan);
      await requestInQueue(MAIN_STATION_ID, waiting.canonicalUrl, swagy);
      await setOnAir(MAIN_STATION_ID, false, moderator, db);
      await skipCurrentTrack(MAIN_STATION_ID, 'Signing off for the night', moderator, db);

      expect((await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).current).toBeNull();
    });
  });

  describe('with more than one station', () => {
    it('plays each station from its own queue at the same time', async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const other = await createStation('other');
      const nathan = await createUser('picklesnathan');
      const swagy = await createUser('swagy_swagerson');
      const [mainTrack, otherTrack] = [track('aaaaaaaaaaa'), track('bbbbbbbbbbb')];
      resolveTracks(mainTrack, otherTrack);

      const inMain = await requestInQueue(MAIN_STATION_ID, mainTrack.canonicalUrl, nathan);
      const inOther = await requestInQueue(other, otherTrack.canonicalUrl, swagy);

      const main = await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db);
      const elsewhere = await getStationSnapshot(other, null, onSite(0), db);
      expect(main.current?.id).toBe(inMain.id);
      expect(elsewhere.current?.id).toBe(inOther.id);
      expect(main.queue).toEqual([]);
      expect(elsewhere.queue).toEqual([]);
    });

    it('lets a listener queue in one station at a time', async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const other = await createStation('other');
      const nathan = await createUser('picklesnathan');
      const [first, second] = [track('aaaaaaaaaaa'), track('bbbbbbbbbbb')];
      resolveTracks(first, second);

      const playing = await requestInQueue(MAIN_STATION_ID, first.canonicalUrl, nathan);
      await expect(requestInQueue(other, second.canonicalUrl, nathan)).rejects.toMatchObject({
        code: 'QUEUED_ELSEWHERE',
      });

      // Once the last track has played the seat is given up, and any station will do.
      await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, playing.id, db);
      const moved = await requestInQueue(other, second.canonicalUrl, nathan);
      expect((await getStationSnapshot(other, null, onSite(0), db)).current?.id).toBe(moved.id);
    });

    it('keeps the repeat cooldown to the station the track played in', async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const other = await createStation('other');
      const nathan = await createUser('picklesnathan');
      const swagy = await createUser('swagy_swagerson');
      const moderator = await createUser('mod', 'mod');
      const repeated = track('aaaaaaaaaaa');
      resolveTracks(repeated);

      await requestInQueue(MAIN_STATION_ID, repeated.canonicalUrl, nathan);
      await skipCurrentTrack(MAIN_STATION_ID, 'Done with it', moderator, db);

      await expect(
        requestInQueue(MAIN_STATION_ID, repeated.canonicalUrl, swagy),
      ).rejects.toMatchObject({ code: 'TRACK_RECENTLY_PLAYED' });
      await expect(requestInQueue(other, repeated.canonicalUrl, swagy)).resolves.toBeDefined();
    });

    it('enforces a rule only in the station that keeps it', async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const other = await createStation('other');
      const nathan = await createUser('picklesnathan');
      const swagy = await createUser('swagy_swagerson');
      const moderator = await createUser('mod', 'mod');
      const [playing, blocked] = [track('aaaaaaaaaaa'), track('bbbbbbbbbbb')];
      resolveTracks(playing, blocked);
      const ruleId = await createRule(
        MAIN_STATION_ID,
        { name: 'Not here', description: '', enforcement: 'blocklist' },
        moderator,
        db,
      );

      await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, nathan);
      const waiting = await requestInQueue(MAIN_STATION_ID, blocked.canonicalUrl, nathan);
      await blockQueueItemMedia(waiting.id, { ruleIds: [ruleId], entryType: 'track' }, moderator, db);

      await expect(
        requestInQueue(MAIN_STATION_ID, blocked.canonicalUrl, swagy),
      ).rejects.toMatchObject({ code: 'MEDIA_BLOCKED' });
      await expect(requestInQueue(other, blocked.canonicalUrl, swagy)).resolves.toBeDefined();
    });

    it("refuses to block under a rule the moderator cannot edit", async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const other = await createStation('other');
      const moderator = await createUser('mod', 'mod');
      // Moderates the other station, and nothing about the main station's rule.
      const otherMod = await createUser('other_mod');
      await db.insert(schema.stationMembers).values({ stationId: other, userId: otherMod.id, role: 'mod' });
      const blocked = track('aaaaaaaaaaa');
      resolveTracks(blocked);
      const ruleId = await createRule(
        MAIN_STATION_ID,
        { name: 'Main only', description: '', enforcement: 'blocklist' },
        moderator,
        db,
      );

      await expect(
        blockMediaByUrl(
          other,
          blocked.canonicalUrl,
          { ruleIds: [ruleId], entryType: 'track' },
          otherMod,
          db,
        ),
      ).rejects.toMatchObject({ code: 'RULE_EDIT_REQUIRED' });
      expect(await findBlockingRules(MAIN_STATION_ID, blocked, db)).toEqual([]);
    });

    it('moves a waiting queue to another station in order, leaving behind what that station refuses', async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const other = await createStation('other');
      const nathan = await createUser('picklesnathan');
      const swagy = await createUser('swagy_swagerson');
      const owner = await createUser('owner', 'admin');
      const [playing, first, refused, last] = [
        track('aaaaaaaaaaa'),
        track('bbbbbbbbbbb'),
        track('ccccccccccc', 400),
        track('ddddddddddd'),
      ];
      resolveTracks(playing, first, refused, last);
      // The other station only takes five minutes, so the long track stays behind.
      await db
        .update(stationSettings)
        .set({ maxDurationSeconds: 300 })
        .where(eq(stationSettings.stationId, other));

      // Somebody else is playing, so all of nathan's tracks are waiting.
      await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, swagy);
      await requestInQueue(MAIN_STATION_ID, first.canonicalUrl, nathan);
      await requestInQueue(MAIN_STATION_ID, refused.canonicalUrl, nathan);
      await requestInQueue(MAIN_STATION_ID, last.canonicalUrl, nathan);

      const plan = await planQueueMove(other, nathan, db);
      expect(plan.from).toEqual({ slug: 'main', name: 'dggJams' });
      expect(plan.tracks.map(({ title, refused: why }) => [title, why !== null])).toEqual([
        ['Track bbbbbbbbbbb', false],
        ['Track ccccccccccc', true],
        ['Track ddddddddddd', false],
      ]);

      await moveQueue(other, nathan, db);
      expect((await tunedStationOf(nathan, db))?.slug).toBe('other');

      const there = await getStationSnapshot(other, nathan, onSite(1), db);
      // Nothing was playing there, so the first moved track starts at once.
      expect(there.current?.media.title).toBe('Track bbbbbbbbbbb');
      expect(there.myQueue.map((item) => item.media.title)).toEqual(['Track ddddddddddd']);
      expect(there.myNotices.map((notice) => notice.title)).toEqual(['Track ccccccccccc']);
      const back = await getStationSnapshot(MAIN_STATION_ID, owner, onSite(1), db);
      expect(back.queue).toEqual([]);
      expect(back.current?.media.title).toBe('Track aaaaaaaaaaa');
    });

    it('has nothing to move for somebody queued nowhere else', async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const other = await createStation('other');
      const nathan = await createUser('picklesnathan');

      expect(await planQueueMove(other, nathan, db)).toEqual({ from: null, tracks: [] });
    });

    it('tunes in wherever someone queues, and lets them tune in with nothing waiting', async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const other = await createStation('other');
      const nathan = await createUser('picklesnathan');
      const playing = track('aaaaaaaaaaa');
      resolveTracks(playing);

      expect((await tunedStationOf(nathan, db))?.slug).toBe('main');
      await tuneIn(other, nathan, db);
      expect((await tunedStationOf(nathan, db))?.slug).toBe('other');

      const started = await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, nathan);
      expect((await tunedStationOf(nathan, db))?.slug).toBe('main');

      // Tracks still waiting have to move with them, so tuning in alone is refused.
      await expect(tuneIn(other, nathan, db)).rejects.toMatchObject({ code: 'QUEUED_ELSEWHERE' });
      await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, started.id, db);
      await tuneIn(other, nathan, db);
      expect((await tunedStationOf(nathan, db))?.slug).toBe('other');
    });

    describe('joining and leaving the queue', () => {
      /** Main busy with swagy's track, and three of nathan's in his own queue. */
      async function nathansQueue() {
        await ensureStationExists(MAIN_STATION_ID, db);
        const other = await createStation('other');
        const swagy = await createUser('swagy');
        const nathan = await createUser('picklesnathan');
        const playing = track('aaaaaaaaaaa');
        const mine = [track('bbbbbbbbbbb'), track('ccccccccccc'), track('ddddddddddd')];
        resolveTracks(playing, ...mine);
        await requestInQueue(MAIN_STATION_ID, playing.canonicalUrl, swagy);
        for (const item of mine) await enqueueMedia(MAIN_STATION_ID, item.canonicalUrl, nathan, db);
        return { other, swagy, nathan };
      }
      const titles = (items: { media: { title: string } }[]) => items.map((item) => item.media.title);
      const ALL = ['Track bbbbbbbbbbb', 'Track ccccccccccc', 'Track ddddddddddd'];

      it('adds to a personal queue without taking a place in the rotation', async () => {
        const { nathan, swagy } = await nathansQueue();

        const seen = await getStationSnapshot(MAIN_STATION_ID, nathan, onSite(1), db);
        expect(seen.inQueue).toBe(false);
        expect(seen.queue).toEqual([]);
        expect(titles(seen.myQueue)).toEqual(ALL);

        // Nothing of theirs plays when the station runs out.
        const current = (await getStationSnapshot(MAIN_STATION_ID, swagy, onSite(1), db)).current!;
        await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, current.id, db);
        expect((await getStationSnapshot(MAIN_STATION_ID, swagy, onSite(1), db)).current).toBeNull();
      });

      it('joins at the back, leaves, and joins again with the queue in order', async () => {
        const { nathan } = await nathansQueue();

        await joinQueue(MAIN_STATION_ID, nathan, db);
        let seen = await getStationSnapshot(MAIN_STATION_ID, nathan, onSite(1), db);
        expect(seen.inQueue).toBe(true);
        expect(titles(seen.queue)).toEqual(['Track bbbbbbbbbbb']);

        await leaveQueue(MAIN_STATION_ID, nathan, db);
        seen = await getStationSnapshot(MAIN_STATION_ID, nathan, onSite(1), db);
        expect(seen.inQueue).toBe(false);
        expect(seen.queue).toEqual([]);
        expect(titles(seen.myQueue)).toEqual(ALL);
        // Still listening, still tuned here.
        expect(seen.tunedStation?.slug).toBe('main');

        await joinQueue(MAIN_STATION_ID, nathan, db);
        seen = await getStationSnapshot(MAIN_STATION_ID, nathan, onSite(1), db);
        expect(titles(seen.queue)).toEqual(['Track bbbbbbbbbbb']);
        expect(titles(seen.myQueue)).toEqual(ALL);
      });

      it('refuses to join with nothing queued', async () => {
        await ensureStationExists(MAIN_STATION_ID, db);
        const nathan = await createUser('picklesnathan');
        await expect(joinQueue(MAIN_STATION_ID, nathan, db)).rejects.toMatchObject({ code: 'QUEUE_EMPTY' });
      });

      it('joins another station only after the queue moves there', async () => {
        const { nathan, other } = await nathansQueue();
        await expect(joinQueue(other, nathan, db)).rejects.toMatchObject({ code: 'QUEUED_ELSEWHERE' });
        await moveQueue(other, nathan, db);
        // Out of the queue before, so out of it after.
        expect((await getStationSnapshot(other, nathan, onSite(1), db)).inQueue).toBe(false);
        await joinQueue(other, nathan, db);
        const there = await getStationSnapshot(other, nathan, onSite(1), db);
        expect(there.current?.media.title).toBe('Track bbbbbbbbbbb');
        expect(titles(there.myQueue)).toEqual(['Track ccccccccccc', 'Track ddddddddddd']);
      });

      it('lets a playing track finish after its requester leaves the queue, and keeps them out', async () => {
        await ensureStationExists(MAIN_STATION_ID, db);
        const nathan = await createUser('picklesnathan');
        const [first, second] = [track('aaaaaaaaaaa'), track('bbbbbbbbbbb')];
        resolveTracks(first, second);
        await requestInQueue(MAIN_STATION_ID, first.canonicalUrl, nathan);
        await enqueueMedia(MAIN_STATION_ID, second.canonicalUrl, nathan, db);
        await leaveQueue(MAIN_STATION_ID, nathan, db);

        const during = await getStationSnapshot(MAIN_STATION_ID, nathan, onSite(1), db);
        expect(during.current?.media.title).toBe('Track aaaaaaaaaaa');
        expect(during.queue).toEqual([]);

        await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, during.current!.id, db);
        const after = await getStationSnapshot(MAIN_STATION_ID, nathan, onSite(1), db);
        expect(after.current).toBeNull();
        expect(after.inQueue).toBe(false);
        expect(titles(after.myQueue)).toEqual(['Track bbbbbbbbbbb']);
      });

      it('lets a moderator take someone out of the queue, keeping their tracks, and tells them once', async () => {
        const { nathan, swagy } = await nathansQueue();
        await joinQueue(MAIN_STATION_ID, nathan, db);
        const row = (await getStationSnapshot(MAIN_STATION_ID, swagy, onSite(1), db)).queue[0]!;

        await kickFromQueue(row.id, 'Asleep at the wheel', swagy, db);

        expect((await getStationSnapshot(MAIN_STATION_ID, swagy, onSite(1), db)).queue).toEqual([]);
        const told = await getStationSnapshot(MAIN_STATION_ID, nathan, onSite(1), db);
        expect(told.inQueue).toBe(false);
        expect(titles(told.myQueue)).toEqual(ALL);
        expect(told.queueNotice).toMatch(/moderator took you out of the queue/);
        expect((await getStationSnapshot(MAIN_STATION_ID, nathan, onSite(1), db)).queueNotice).toBeNull();

        const [logged] = await db
          .select()
          .from(moderationActions)
          .where(eq(moderationActions.action, 'kick_from_queue'));
        expect(logged).toMatchObject({ actorUserId: swagy.id, queueItemId: row.id });
        expect(logged?.details).toMatchObject({ reason: 'Asleep at the wheel', userId: nathan.id });

        await expect(kickFromQueue(row.id, 'Again', swagy, db)).rejects.toMatchObject({ code: 'NOT_IN_QUEUE' });
        await joinQueue(MAIN_STATION_ID, nathan, db);
        expect((await getStationSnapshot(MAIN_STATION_ID, nathan, onSite(1), db)).inQueue).toBe(true);
      });
    });

    describe('sharing a rule', () => {
      async function blocklist(stationId: string, name: string, actor: AuthenticatedUser) {
        return createRule(stationId, { name, description: '', enforcement: 'blocklist' }, actor, db);
      }

      it('enforces a followed rule as its home station keeps it, later blocks included', async () => {
        await ensureStationExists(MAIN_STATION_ID, db);
        const other = await createStation('other');
        const moderator = await createUser('mod', 'mod');
        const nathan = await createUser('picklesnathan');
        const swagy = await createUser('swagy_swagerson');
        const [playing, later] = [track('aaaaaaaaaaa'), track('bbbbbbbbbbb')];
        resolveTracks(playing, later);
        const ruleId = await blocklist(MAIN_STATION_ID, 'No memes', moderator);

        await followRule(other, ruleId, db);
        expect((await listActiveRules(other, db)).map(({ name, station }) => [name, station?.slug])).toEqual([
          ['No memes', 'main'],
        ]);

        // Waiting in the follower when the home station blocks it.
        await requestInQueue(other, playing.canonicalUrl, nathan);
        const waiting = await requestInQueue(other, later.canonicalUrl, swagy);
        await blockMediaByUrl(
          MAIN_STATION_ID,
          later.canonicalUrl,
          { ruleIds: [ruleId], entryType: 'track' },
          moderator,
          db,
        );

        const follower = await getStationSnapshot(other, swagy, onSite(1), db);
        expect(follower.queue.map(({ id }) => id)).not.toContain(waiting.id);
        expect((await findBlockingRules(other, later, db)).map(({ ruleName }) => ruleName)).toEqual([
          'No memes',
        ]);
      });

      it('lets the home station, and whoever it grants, edit a list, and nobody else', async () => {
        await ensureStationExists(MAIN_STATION_ID, db);
        const other = await createStation('other');
        const moderator = await createUser('mod', 'mod');
        const outsider = await createUser('outsider');
        const otherMod = await createUser('other_mod');
        await db.insert(schema.stationMembers).values({ stationId: other, userId: otherMod.id, role: 'mod' });
        const ruleId = await blocklist(MAIN_STATION_ID, 'No memes', moderator);

        expect(await canEditRule(moderator, ruleId, db)).toBe(true);
        expect(await canEditRule(outsider, ruleId, db)).toBe(false);
        expect(await canEditRule(otherMod, ruleId, db)).toBe(false);

        await grantRuleEditor(ruleId, { username: 'OUTSIDER' }, moderator, db);
        await grantRuleEditor(ruleId, { station: 'other' }, moderator, db);
        expect(await canEditRule(outsider, ruleId, db)).toBe(true);
        expect(await canEditRule(otherMod, ruleId, db)).toBe(true);

        // Following gives a station the rule, not the right to edit it.
        const follower = await createStation('follower');
        const followerMod = await createUser('follower_mod');
        await db
          .insert(schema.stationMembers)
          .values({ stationId: follower, userId: followerMod.id, role: 'mod' });
        await followRule(follower, ruleId, db);
        expect(await canEditRule(followerMod, ruleId, db)).toBe(false);
      });

      it('logs every change to a list, and undoes each one once', async () => {
        await ensureStationExists(MAIN_STATION_ID, db);
        const moderator = await createUser('mod', 'mod');
        const blocked = track('aaaaaaaaaaa');
        resolveTracks(blocked);
        const ruleId = await blocklist(MAIN_STATION_ID, 'No memes', moderator);

        await blockMediaByUrl(
          MAIN_STATION_ID,
          blocked.canonicalUrl,
          { ruleIds: [ruleId], entryType: 'track' },
          moderator,
          db,
        );
        const [entry] = await listRuleEntries(ruleId, db);
        await removeRuleEntry(entry!.id, moderator, db);
        expect(await listRuleEntries(ruleId, db)).toEqual([]);

        const [removal, addition] = await listRuleChanges(ruleId, db);
        expect([removal!.action, addition!.action]).toEqual(['remove', 'add']);
        expect(removal!.actor).toBe('mod');

        await revertRuleChange(removal!.id, moderator, db);
        expect((await listRuleEntries(ruleId, db)).map(({ label }) => label)).toEqual([blocked.title]);
        await expect(revertRuleChange(removal!.id, moderator, db)).rejects.toMatchObject({
          code: 'CHANGE_REVERTED',
        });

        await revertRuleChange(addition!.id, moderator, db);
        expect(await listRuleEntries(ruleId, db)).toEqual([]);
      });

      it('copies a rule into a station as its own, and leaves it alone after', async () => {
        await ensureStationExists(MAIN_STATION_ID, db);
        const other = await createStation('other');
        const moderator = await createUser('mod', 'mod');
        const [first, second] = [track('aaaaaaaaaaa'), track('bbbbbbbbbbb')];
        resolveTracks(first, second);
        const ruleId = await blocklist(MAIN_STATION_ID, 'No memes', moderator);
        await blockMediaByUrl(
          MAIN_STATION_ID,
          first.canonicalUrl,
          { ruleIds: [ruleId], entryType: 'track' },
          moderator,
          db,
        );

        const copyId = await copyRule(other, ruleId, moderator, db);
        await blockMediaByUrl(
          MAIN_STATION_ID,
          second.canonicalUrl,
          { ruleIds: [ruleId], entryType: 'track' },
          moderator,
          db,
        );

        expect((await listRuleEntries(copyId, db)).map(({ label }) => label)).toEqual([first.title]);
        await expect(copyRule(other, ruleId, moderator, db)).rejects.toMatchObject({
          code: 'RULE_EXISTS',
        });
      });
    });

    it('skips only the station whose track was skipped', async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const other = await createStation('other');
      const nathan = await createUser('picklesnathan');
      const swagy = await createUser('swagy_swagerson');
      const moderator = await createUser('mod', 'mod');
      const [mainTrack, otherTrack] = [track('aaaaaaaaaaa'), track('bbbbbbbbbbb')];
      resolveTracks(mainTrack, otherTrack);

      await requestInQueue(MAIN_STATION_ID, mainTrack.canonicalUrl, nathan);
      const inOther = await requestInQueue(other, otherTrack.canonicalUrl, swagy);
      await skipCurrentTrack(MAIN_STATION_ID, 'Not this one', moderator, db);

      expect((await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).current).toBeNull();
      expect((await getStationSnapshot(other, null, onSite(0), db)).current?.id).toBe(inOther.id);
    });
  });

  describe('away from the queue', () => {
    /** Last seen on the site this many minutes ago. */
    async function lastSeen(user: AuthenticatedUser, minutesAgo: number) {
      await db
        .update(users)
        .set({ lastSeenAt: sql`now() - make_interval(mins => ${minutesAgo})` })
        .where(eq(users.id, user.id));
    }
    /** Who has which station open on a socket, as the API process would say. */
    function sockets(open: Record<string, AuthenticatedUser[]>) {
      setSocketPresence((stationId) => new Set((open[stationId] ?? []).map(({ id }) => id)));
    }
    const titles = (items: { media: { title: string } }[]) => items.map((item) => item.media.title);
    const seatOf = async (user: AuthenticatedUser) =>
      db.select().from(schema.stationSeats).where(eq(schema.stationSeats.userId, user.id));

    /** Nathan playing with a second track; swagy then carol waiting, in that order. */
    async function threeInLine() {
      await ensureStationExists(MAIN_STATION_ID, db);
      const nathan = await createUser('picklesnathan');
      const swagy = await createUser('swagy');
      const carol = await createUser('carol');
      const tracks = [track('aaaaaaaaaaa'), track('bbbbbbbbbbb'), track('ccccccccccc'), track('ddddddddddd')];
      resolveTracks(...tracks);
      const playing = await requestInQueue(MAIN_STATION_ID, tracks[0]!.canonicalUrl, nathan);
      await requestInQueue(MAIN_STATION_ID, tracks[1]!.canonicalUrl, nathan);
      await requestInQueue(MAIN_STATION_ID, tracks[2]!.canonicalUrl, swagy);
      await requestInQueue(MAIN_STATION_ID, tracks[3]!.canonicalUrl, carol);
      return { nathan, swagy, carol, playing };
    }

    it('counts a seat holder as away with no socket on that station and not seen for the grace', async () => {
      const other = await createStation('other');
      const { swagy, carol } = await threeInLine();

      expect(await awaySeatHolders(MAIN_STATION_ID, db)).toEqual(new Set());

      await lastSeen(swagy, 6);
      await lastSeen(carol, 4);
      expect(await awaySeatHolders(MAIN_STATION_ID, db)).toEqual(new Set([swagy.id]));

      // A socket on another station is not this one.
      sockets({ [other]: [swagy] });
      expect(await awaySeatHolders(MAIN_STATION_ID, db)).toEqual(new Set([swagy.id]));

      // The station open on a socket is here, however long since a snapshot.
      sockets({ [MAIN_STATION_ID]: [swagy] });
      expect(await awaySeatHolders(MAIN_STATION_ID, db)).toEqual(new Set());

      // The grace is the station's own.
      sockets({});
      await updateStationSettings(MAIN_STATION_ID, { awayGraceMinutes: 10 }, await createUser('owner', 'admin'), db);
      expect(await awaySeatHolders(MAIN_STATION_ID, db)).toEqual(new Set());
    });

    it('marks away requesters in the station queue', async () => {
      const { swagy } = await threeInLine();
      await lastSeen(swagy, 6);
      const seen = await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db);
      expect(seen.queue.map(({ media: { title }, away }) => [title, away])).toEqual([
        ['Track ccccccccccc', true],
        ['Track ddddddddddd', false],
        ['Track bbbbbbbbbbb', false],
      ]);
    });

    it('passes over an away turn, keeping their seat and place, and plays it once they are back', async () => {
      const { nathan, swagy, carol, playing } = await threeInLine();
      await lastSeen(swagy, 6);

      await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, playing.id, db);
      let seen = await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db);
      expect(seen.current?.requestedBy?.id).toBe(carol.id);
      // Swagy is still at the front, then nathan; carol is playing.
      expect(titles(seen.queue)).toEqual(['Track ccccccccccc', 'Track bbbbbbbbbbb']);
      expect(await seatOf(swagy)).toHaveLength(1);

      // Still away: nathan's turn comes next.
      await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, seen.current!.id, db);
      seen = await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db);
      expect(seen.current?.requestedBy?.id).toBe(nathan.id);
      expect(titles(seen.queue)).toEqual(['Track ccccccccccc']);

      // Back (loading the station), swagy plays straight after.
      await getStationSnapshot(MAIN_STATION_ID, swagy, onSite(1), db);
      expect(await awaySeatHolders(MAIN_STATION_ID, db)).toEqual(new Set());
      await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, seen.current!.id, db);
      expect((await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).current?.requestedBy?.id).toBe(swagy.id);
    });

    it('plays the front seat anyway when everyone waiting is away', async () => {
      const { nathan, swagy, carol, playing } = await threeInLine();
      for (const user of [nathan, swagy, carol]) await lastSeen(user, 20);

      await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, playing.id, db);
      const seen = await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db);
      expect(seen.current?.requestedBy?.id).toBe(swagy.id);
      // Nathan's turn ended as always, sending him to the back.
      expect(titles(seen.queue)).toEqual(['Track ddddddddddd', 'Track bbbbbbbbbbb']);
    });

    it('takes someone away past the removal time out of the queue, keeping their tracks, and tells them once', async () => {
      const { swagy, carol } = await threeInLine();
      await lastSeen(swagy, 31);
      await lastSeen(carol, 29);

      const changed = await sweepAwaySeats(db);
      expect(changed).toContain(MAIN_STATION_ID);
      expect(await seatOf(swagy)).toEqual([]);
      expect(await seatOf(carol)).toHaveLength(1);
      // Away still, not yet gone.
      expect(await awaySeatHolders(MAIN_STATION_ID, db)).toEqual(new Set([carol.id]));

      const told = await getStationSnapshot(MAIN_STATION_ID, swagy, onSite(1), db);
      expect(told.inQueue).toBe(false);
      expect(titles(told.myQueue)).toEqual(['Track ccccccccccc']);
      expect(told.queueNotice).toBe('You were away, so you left the queue. Join again to get a turn.');
      expect((await getStationSnapshot(MAIN_STATION_ID, swagy, onSite(1), db)).queueNotice).toBeNull();

      // Nothing new on the next sweep, so no new revision.
      expect(await sweepAwaySeats(db)).toEqual([]);
      await joinQueue(MAIN_STATION_ID, swagy, db);
      expect(await seatOf(swagy)).toHaveLength(1);
    });

    it('keeps the seat of someone with the station open, or when the station never removes', async () => {
      const { swagy, carol } = await threeInLine();
      await lastSeen(swagy, 300);
      await lastSeen(carol, 300);
      sockets({ [MAIN_STATION_ID]: [swagy] });
      await sweepAwaySeats(db);
      expect(await seatOf(swagy)).toHaveLength(1);
      expect(await seatOf(carol)).toEqual([]);

      sockets({});
      await updateStationSettings(MAIN_STATION_ID, { awayRemovalMinutes: 0 }, await createUser('owner', 'admin'), db);
      await sweepAwaySeats(db);
      expect(await seatOf(swagy)).toHaveLength(1);
      expect(await awaySeatHolders(MAIN_STATION_ID, db)).toEqual(new Set([swagy.id]));
    });

    it('moves the revision when someone becomes away or comes back, so pollers see the mark', async () => {
      const { swagy } = await threeInLine();
      await sweepAwaySeats(db);
      const before = (await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).revision;
      await lastSeen(swagy, 6);
      expect(await sweepAwaySeats(db)).toEqual([MAIN_STATION_ID]);
      expect((await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).revision).toBe(before + 1);
      expect(await sweepAwaySeats(db)).toEqual([]);
      await getStationSnapshot(MAIN_STATION_ID, swagy, onSite(1), db);
      expect(await sweepAwaySeats(db)).toEqual([MAIN_STATION_ID]);
    });

    describe('settings', () => {
      it('defaults to 5 minutes away and 30 to leave', async () => {
        await ensureStationExists(MAIN_STATION_ID, db);
        const { settings } = await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db);
        expect([settings.awayGraceMinutes, settings.awayRemovalMinutes]).toEqual([5, 30]);
      });

      it('stores valid times, logs the change, and refuses removal shorter than the grace', async () => {
        await ensureStationExists(MAIN_STATION_ID, db);
        const owner = await createUser('owner', 'admin');
        await updateStationSettings(MAIN_STATION_ID, { awayGraceMinutes: 15, awayRemovalMinutes: 0 }, owner, db);
        let { settings } = await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db);
        expect([settings.awayGraceMinutes, settings.awayRemovalMinutes]).toEqual([15, 0]);
        const [logged] = await db
          .select()
          .from(moderationActions)
          .where(eq(moderationActions.action, 'update_settings'));
        expect(logged?.details).toMatchObject({ awayGraceMinutes: 15, awayRemovalMinutes: 0 });

        // Checked against the stored grace when only the removal changes.
        await expect(
          updateStationSettings(MAIN_STATION_ID, { awayRemovalMinutes: 10 }, owner, db),
        ).rejects.toMatchObject({ code: 'INVALID_AWAY_REMOVAL' });
        await expect(
          updateStationSettings(MAIN_STATION_ID, { awayRemovalMinutes: 525_601 }, owner, db),
        ).rejects.toMatchObject({ code: 'INVALID_AWAY_REMOVAL' });
        await expect(
          updateStationSettings(MAIN_STATION_ID, { awayGraceMinutes: 525_601 }, owner, db),
        ).rejects.toMatchObject({ code: 'INVALID_AWAY_GRACE' });
        await updateStationSettings(MAIN_STATION_ID, { awayRemovalMinutes: 15 }, owner, db);
        ({ settings } = await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db));
        expect(settings.awayRemovalMinutes).toBe(15);
      });

      it('has the database refuse times the settings form would refuse', async () => {
        await ensureStationExists(MAIN_STATION_ID, db);
        const set = (values: Partial<typeof stationSettings.$inferInsert>) =>
          db.update(stationSettings).set(values).where(eq(stationSettings.stationId, MAIN_STATION_ID));
        await expect(set({ awayGraceMinutes: 0 })).rejects.toThrow();
        await expect(set({ awayGraceMinutes: 10, awayRemovalMinutes: 9 })).rejects.toThrow();
        await expect(set({ awayRemovalMinutes: 525_601 })).rejects.toThrow();
        await set({ awayGraceMinutes: 525_600, awayRemovalMinutes: 0 });
        await set({ awayGraceMinutes: 525_600, awayRemovalMinutes: 525_600 });
      });
    });
  });

  describe('the length limit shared among the queue', () => {
    const titles = (items: { media: { title: string } }[]) => items.map((item) => item.media.title);
    async function shareLimit(maxDurationSeconds: number, shortestDurationSeconds: number) {
      await ensureStationExists(MAIN_STATION_ID, db);
      await updateStationSettings(
        MAIN_STATION_ID,
        { maxDurationSeconds, shortestDurationSeconds },
        await createUser('owner', 'admin'),
        db,
      );
    }
    const snapshot = () => getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db);

    /** Nathan playing with a second track waiting; swagy's queue is [swagyTracks], then carol's one short track. */
    async function inLine(...swagyTracks: MediaMetadata[]) {
      const nathan = await createUser('picklesnathan');
      const swagy = await createUser('swagy');
      const carol = await createUser('carol');
      const own = [track('aaaaaaaaaaa'), track('bbbbbbbbbbb'), track('ddddddddddd')];
      resolveTracks(...own, ...swagyTracks);
      const playing = await requestInQueue(MAIN_STATION_ID, own[0]!.canonicalUrl, nathan);
      await requestInQueue(MAIN_STATION_ID, own[1]!.canonicalUrl, nathan);
      for (const entry of swagyTracks) await requestInQueue(MAIN_STATION_ID, entry.canonicalUrl, swagy);
      await requestInQueue(MAIN_STATION_ID, own[2]!.canonicalUrl, carol);
      return { nathan, swagy, carol, playing };
    }

    it('is off by default: the station limit for everyone', async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      await inLine(track('ccccccccccc'));
      const seen = await snapshot();
      expect(seen.settings.shortestDurationSeconds).toBe(0);
      expect(seen.durationLimit).toEqual({ seconds: seen.settings.maxDurationSeconds, people: 3 });
    });

    it('shares the limit among the people in the queue, not counting anyone away', async () => {
      await shareLimit(1_200, 300);
      const { swagy } = await inLine(track('ccccccccccc'));
      expect((await snapshot()).durationLimit).toEqual({ seconds: 360, people: 3 });

      await db
        .update(users)
        .set({ lastSeenAt: sql`now() - make_interval(mins => 6)` })
        .where(eq(users.id, swagy.id));
      expect((await snapshot()).durationLimit).toEqual({ seconds: 600, people: 2 });
    });

    it('queues a track over the limit for now, and plays the next one that fits on that turn', async () => {
      await shareLimit(1_200, 300);
      const long = track('lllllllllll', 900);
      const short = track('sssssssssss', 120);
      const { swagy, playing } = await inLine(long, short);

      // The station queue shows what swagy's turn will play.
      expect(titles((await snapshot()).queue)).toEqual(['Track sssssssssss', 'Track ddddddddddd', 'Track bbbbbbbbbbb']);

      await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, playing.id, db);
      const seen = await getStationSnapshot(MAIN_STATION_ID, swagy, onSite(1), db);
      expect(seen.current?.media.title).toBe('Track sssssssssss');
      // The long one waits at the top of swagy's queue, still there.
      expect(titles(seen.myQueue)).toEqual(['Track lllllllllll']);
    });

    it('passes over someone with nothing that fits, keeping their place until the queue is smaller', async () => {
      await shareLimit(1_200, 300);
      const long = track('lllllllllll', 900);
      const { nathan, swagy, carol, playing } = await inLine(long);

      await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, playing.id, db);
      let seen = await snapshot();
      expect(seen.current?.requestedBy?.id).toBe(carol.id);
      // Swagy keeps the front, with the track that waits.
      expect(titles(seen.queue)).toEqual(['Track lllllllllll', 'Track bbbbbbbbbbb']);

      // Carol's queue ran out, so two are left (nathan holds his seat while his
      // last track plays): 10 minutes, still short of 15.
      await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, seen.current!.id, db);
      seen = await snapshot();
      expect(seen.current?.requestedBy?.id).toBe(nathan.id);
      expect(seen.durationLimit).toEqual({ seconds: 600, people: 2 });

      // Nathan's queue ran out too: swagy alone gets the whole 20 minutes.
      await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, seen.current!.id, db);
      seen = await snapshot();
      expect(seen.current?.requestedBy?.id).toBe(swagy.id);
    });

    it('lets the limit go rather than fall silent when nothing waiting fits', async () => {
      await shareLimit(1_200, 300);
      const nathan = await createUser('picklesnathan');
      const swagy = await createUser('swagy');
      const tracks = [track('aaaaaaaaaaa'), track('lllllllllll', 900), track('mmmmmmmmmmm', 900)];
      resolveTracks(...tracks);
      const playing = await requestInQueue(MAIN_STATION_ID, tracks[0]!.canonicalUrl, nathan);
      await requestInQueue(MAIN_STATION_ID, tracks[1]!.canonicalUrl, nathan);
      await requestInQueue(MAIN_STATION_ID, tracks[2]!.canonicalUrl, swagy);
      expect((await snapshot()).durationLimit).toEqual({ seconds: 600, people: 2 });

      await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, playing.id, db);
      expect((await snapshot()).current?.requestedBy?.id).toBe(swagy.id);
    });

    it('refuses a shortest limit outside 1 minute to the station limit, from the form or the database', async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const owner = await createUser('owner', 'admin');
      await expect(
        updateStationSettings(MAIN_STATION_ID, { shortestDurationSeconds: 30 }, owner, db),
      ).rejects.toMatchObject({ code: 'INVALID_SHORTEST_DURATION' });
      await expect(
        updateStationSettings(MAIN_STATION_ID, { maxDurationSeconds: 600, shortestDurationSeconds: 660 }, owner, db),
      ).rejects.toMatchObject({ code: 'INVALID_SHORTEST_DURATION' });
      await updateStationSettings(MAIN_STATION_ID, { maxDurationSeconds: 600, shortestDurationSeconds: 300 }, owner, db);
      // Lowering the limit under the stored shortest is refused too.
      await expect(
        updateStationSettings(MAIN_STATION_ID, { maxDurationSeconds: 240 }, owner, db),
      ).rejects.toMatchObject({ code: 'INVALID_SHORTEST_DURATION' });
      await expect(
        db
          .update(stationSettings)
          .set({ maxDurationSeconds: 240 })
          .where(eq(stationSettings.stationId, MAIN_STATION_ID)),
      ).rejects.toThrow();
    });

    it('takes a track limit of up to 12 hours, and the database refuses longer', async () => {
      await ensureStationExists(MAIN_STATION_ID, db);
      const owner = await createUser('owner', 'admin');
      await updateStationSettings(MAIN_STATION_ID, { maxDurationSeconds: 43_200 }, owner, db);
      const [stored] = await db
        .select({ maxDurationSeconds: stationSettings.maxDurationSeconds })
        .from(stationSettings)
        .where(eq(stationSettings.stationId, MAIN_STATION_ID));
      expect(stored?.maxDurationSeconds).toBe(43_200);
      expect(stationSettingsSchema.safeParse({ maxDurationSeconds: 43_260 }).success).toBe(false);
      await expect(
        db
          .update(stationSettings)
          .set({ maxDurationSeconds: 43_260 })
          .where(eq(stationSettings.stationId, MAIN_STATION_ID)),
      ).rejects.toThrow();
    });
  });

  describe('Keep my spot?', () => {
    afterEach(() => setChatActivityNicks([]));

    /** Their last change on the site this many minutes ago. */
    async function lastActive(user: AuthenticatedUser, minutesAgo: number) {
      await db
        .update(users)
        .set({ lastActiveAt: sql`now() - make_interval(mins => ${minutesAgo})` })
        .where(eq(users.id, user.id));
    }
    async function lastSeen(user: AuthenticatedUser, minutesAgo: number) {
      await db
        .update(users)
        .set({ lastSeenAt: sql`now() - make_interval(mins => ${minutesAgo})` })
        .where(eq(users.id, user.id));
    }
    /** The playing track into its last half minute. */
    async function lastMinute(item: { id: string }) {
      await db
        .update(queueItems)
        .set({ startedAt: sql`now() - interval '90 seconds'` })
        .where(eq(queueItems.id, item.id));
    }
    /** The question put to them this many minutes ago. */
    async function askedAgo(user: AuthenticatedUser, minutes: number) {
      await db
        .update(schema.stationSeats)
        .set({ stillHereAskedAt: sql`now() - make_interval(mins => ${minutes})` })
        .where(eq(schema.stationSeats.userId, user.id));
    }
    const stillHere = async (user: AuthenticatedUser) =>
      (await getStationSnapshot(MAIN_STATION_ID, user, onSite(1), db)).stillHere;
    const playingNow = async () => (await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).current;
    const marks = async () =>
      (await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).queue.map(({ requestedBy, away }) => [
        requestedBy?.username,
        away,
      ]);

    /** Nathan playing with a second track; swagy then carol waiting, in that order. */
    async function threeInLine() {
      await ensureStationExists(MAIN_STATION_ID, db);
      const nathan = await createUser('picklesnathan');
      const swagy = await createUser('swagy');
      const carol = await createUser('carol');
      const tracks = [track('aaaaaaaaaaa'), track('bbbbbbbbbbb'), track('ccccccccccc'), track('ddddddddddd')];
      resolveTracks(...tracks);
      const playing = await requestInQueue(MAIN_STATION_ID, tracks[0]!.canonicalUrl, nathan);
      await requestInQueue(MAIN_STATION_ID, tracks[1]!.canonicalUrl, nathan);
      await requestInQueue(MAIN_STATION_ID, tracks[2]!.canonicalUrl, swagy);
      await requestInQueue(MAIN_STATION_ID, tracks[3]!.canonicalUrl, carol);
      return { nathan, swagy, carol, playing };
    }

    it('records activity, and loading the station is not activity', async () => {
      const { swagy } = await threeInLine();
      await lastActive(swagy, 90);
      const activeAt = async () =>
        (await db.select({ at: users.lastActiveAt }).from(users).where(eq(users.id, swagy.id)))[0]!.at.getTime();
      const before = await activeAt();
      await getStationSnapshot(MAIN_STATION_ID, swagy, onSite(1), db);
      expect(await activeAt()).toBe(before);
      expect(await recordActivity(swagy.id, db)).toBeNull();
      expect(await activeAt()).toBeGreaterThan(Date.now() - 5_000);
    });

    it('asks whoever is next, idle past the AFK time, once the playing track has a minute left', async () => {
      const { nathan, swagy, carol, playing } = await threeInLine();
      for (const user of [nathan, swagy, carol]) await lastActive(user, 61);

      // Two minutes left: not yet.
      expect(await advanceIfExpired(MAIN_STATION_ID, db)).toBe(false);
      expect(await stillHere(swagy)).toBeNull();

      await lastMinute(playing);
      expect(await advanceIfExpired(MAIN_STATION_ID, db)).toBe(true);
      const asked = await stillHere(swagy);
      const left = Date.parse(asked!.expiresAt) - Date.now();
      expect(left).toBeGreaterThan(110_000);
      expect(left).toBeLessThanOrEqual(120_000);
      // Only them: not whoever is playing, nor anyone behind, nor anybody else's snapshot.
      expect(await stillHere(nathan)).toBeNull();
      expect((await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).stillHere).toBeNull();
      // An open question is no away mark.
      expect(await marks()).toEqual([['swagy', false], ['carol', false], ['picklesnathan', false]]);

      // The next tick asks the next one here, carol, since swagy is passed over while asked.
      expect(await advanceIfExpired(MAIN_STATION_ID, db)).toBe(true);
      expect(await stillHere(carol)).not.toBeNull();
      expect(await advanceIfExpired(MAIN_STATION_ID, db)).toBe(false);
    });

    it('does not ask someone active, someone away, or anyone with the check off', async () => {
      const { swagy, carol, playing } = await threeInLine();
      await lastMinute(playing);
      await lastActive(carol, 61);
      // Swagy is next and active.
      expect(await advanceIfExpired(MAIN_STATION_ID, db)).toBe(false);

      // Swagy away and idle: passed over already, so not asked; carol, here and idle, is.
      await lastActive(swagy, 61);
      await lastSeen(swagy, 6);
      expect(await advanceIfExpired(MAIN_STATION_ID, db)).toBe(true);
      expect(await stillHere(carol)).not.toBeNull();
      await lastSeen(swagy, 6);
      expect(await stillHere(swagy)).toBeNull();

      await recordActivity(carol.id, db);
      await lastActive(carol, 61);
      await updateStationSettings(MAIN_STATION_ID, { afkMinutes: 0 }, await createUser('owner', 'admin'), db);
      expect(await advanceIfExpired(MAIN_STATION_ID, db)).toBe(false);
      expect(await stillHere(carol)).toBeNull();
    });

    it('keeps the turn of someone who answers', async () => {
      const { swagy, playing } = await threeInLine();
      await lastActive(swagy, 61);
      await lastMinute(playing);
      await advanceIfExpired(MAIN_STATION_ID, db);
      const revision = (await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).revision;

      expect(await recordActivity(swagy.id, db)).toBe(MAIN_STATION_ID);
      expect(await stillHere(swagy)).toBeNull();
      expect((await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db)).revision).toBeGreaterThan(revision);

      await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, playing.id, db);
      expect((await playingNow())?.requestedBy?.id).toBe(swagy.id);
    });

    it('passes over an unanswered turn to the next one here, and a late answer puts them back in turn', async () => {
      const { nathan, swagy, carol, playing } = await threeInLine();
      await lastActive(swagy, 61);
      await lastMinute(playing);
      await advanceIfExpired(MAIN_STATION_ID, db);

      // Still open when the track ends: carol plays, swagy keeps the front seat.
      await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, playing.id, db);
      const carolTrack = await playingNow();
      expect(carolTrack?.requestedBy?.id).toBe(carol.id);
      expect(await marks()).toEqual([['swagy', false], ['picklesnathan', false]]);

      // Run out: marked away like someone gone, and still offered.
      await askedAgo(swagy, 3);
      expect(await marks()).toEqual([['swagy', true], ['picklesnathan', false]]);
      const late = await stillHere(swagy);
      expect(Date.parse(late!.expiresAt)).toBeLessThan(Date.now());
      expect(await sweepAwaySeats(db)).toContain(MAIN_STATION_ID);
      await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, carolTrack!.id, db);
      const nathanTrack = await playingNow();
      expect(nathanTrack?.requestedBy?.id).toBe(nathan.id);
      // Kept their seat and tracks.
      expect(
        await db.select().from(schema.stationSeats).where(eq(schema.stationSeats.userId, swagy.id)),
      ).toHaveLength(1);

      // Answering late: back in turn, playing next.
      await recordActivity(swagy.id, db);
      expect(await stillHere(swagy)).toBeNull();
      expect(await marks()).toEqual([['swagy', false]]);
      await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, nathanTrack!.id, db);
      expect((await playingNow())?.requestedBy?.id).toBe(swagy.id);
    });

    it('asks as the turn starts when nobody asked before, as after a skip, and plays the next one here', async () => {
      const { swagy, carol, playing } = await threeInLine();
      await lastActive(swagy, 61);
      await advanceCurrentTrack(MAIN_STATION_ID, { skippedBy: 'moderator', userId: null }, 'skip', playing.id, db);
      expect((await playingNow())?.requestedBy?.id).toBe(carol.id);
      expect(await stillHere(swagy)).not.toBeNull();
    });

    it('plays the front seat anyway when everyone else waiting is away or asked', async () => {
      const { nathan, swagy, carol, playing } = await threeInLine();
      await lastActive(swagy, 61);
      await lastMinute(playing);
      await advanceIfExpired(MAIN_STATION_ID, db);
      await lastSeen(carol, 6);
      await lastSeen(nathan, 6);

      await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, playing.id, db);
      expect((await playingNow())?.requestedBy?.id).toBe(swagy.id);
    });

    it('plays someone idle when nobody else is here, rather than hold the station', async () => {
      const { nathan, swagy, carol, playing } = await threeInLine();
      for (const user of [swagy, carol]) await lastActive(user, 61);
      await lastSeen(carol, 6);
      await lastSeen(nathan, 6);
      await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, playing.id, db);
      expect((await playingNow())?.requestedBy?.id).toBe(swagy.id);
      expect(await stillHere(swagy)).toBeNull();
    });

    it('counts public chat as activity only where the station counts it, in memory', async () => {
      const { swagy, playing } = await threeInLine();
      await lastActive(swagy, 61);
      await lastMinute(playing);
      setChatActivityNicks(await chatCountedSeatHolders(db));
      noteChatMessage('Swagy');
      // Off by default: nobody's chat is noted, and swagy is asked.
      expect(await chatCountedSeatHolders(db)).toEqual([]);
      expect(await advanceIfExpired(MAIN_STATION_ID, db)).toBe(true);
      expect(await stillHere(swagy)).not.toBeNull();

      await updateStationSettings(MAIN_STATION_ID, { countChatActivity: true }, await createUser('owner', 'admin'), db);
      setChatActivityNicks(await chatCountedSeatHolders(db));
      expect((await chatCountedSeatHolders(db)).sort()).toEqual(['carol', 'picklesnathan', 'swagy']);
      // A message after the question answers it, without touching the database.
      noteChatMessage('Swagy', Date.now() + 1_000);
      expect(await stillHere(swagy)).toBeNull();
      const [seat] = await db.select().from(schema.stationSeats).where(eq(schema.stationSeats.userId, swagy.id));
      expect(seat?.stillHereAskedAt).not.toBeNull();
      const [row] = await db.select({ at: users.lastActiveAt }).from(users).where(eq(users.id, swagy.id));
      expect(row!.at.getTime()).toBeLessThan(Date.now() - 60 * 60_000);

      // Recent chat keeps them from being asked at all.
      await askedAgo(swagy, 70);
      expect(await advanceIfExpired(MAIN_STATION_ID, db)).toBe(false);
      await advanceCurrentTrack(MAIN_STATION_ID, 'played', null, playing.id, db);
      expect((await playingNow())?.requestedBy?.id).toBe(swagy.id);
    });

    describe('leaving the queue', () => {
      const AWAY = 'You were away, so you left the queue. Join again to get a turn.';
      const seated = async (user: AuthenticatedUser) =>
        (await db.select().from(schema.stationSeats).where(eq(schema.stationSeats.userId, user.id))).length === 1;
      /** Their page open on the station, and seen just now. */
      const pageOpen = (...open: AuthenticatedUser[]) =>
        setSocketPresence((stationId) => new Set(stationId === MAIN_STATION_ID ? open.map(({ id }) => id) : []));

      it('removes someone who left it unanswered, page open, once the removal time has passed since it ran out', async () => {
        const { swagy, carol } = await threeInLine();
        pageOpen(swagy, carol);
        await lastActive(swagy, 90);
        // Asked 22 minutes ago, so it ran out 20 minutes ago: passed over, seat kept.
        await askedAgo(swagy, 22);
        await sweepAwaySeats(db);
        expect(await seated(swagy)).toBe(true);
        expect(await marks()).toEqual([['swagy', true], ['carol', false], ['picklesnathan', false]]);

        // Ran out 31 minutes ago: past the removal time.
        await askedAgo(swagy, 33);
        expect(await sweepAwaySeats(db)).toContain(MAIN_STATION_ID);
        expect(await seated(swagy)).toBe(false);
        expect(await seated(carol)).toBe(true);
        const told = await getStationSnapshot(MAIN_STATION_ID, swagy, onSite(1), db);
        expect(told.queueNotice).toBe(AWAY);
        expect(told.myQueue.map(({ media }) => media.title)).toEqual(['Track ccccccccccc']);
        expect(told.stillHere).toBeNull();
      });

      it('keeps the seat of someone who answered or did anything since being asked, or whose question is still open', async () => {
        const { swagy, carol, nathan } = await threeInLine();
        pageOpen(swagy, carol, nathan);
        for (const user of [swagy, carol, nathan]) await lastActive(user, 90);
        // Run out 31 minutes ago, but they answered or chatted since.
        await askedAgo(swagy, 33);
        await askedAgo(carol, 33);
        // Nathan's question is still open.
        await askedAgo(nathan, 1);
        await recordActivity(swagy.id, db);
        // Carol chatted, where the station counts chat.
        await updateStationSettings(MAIN_STATION_ID, { countChatActivity: true }, await createUser('owner', 'admin'), db);
        setChatActivityNicks(await chatCountedSeatHolders(db));
        noteChatMessage('carol');
        await sweepAwaySeats(db);
        expect([await seated(swagy), await seated(carol), await seated(nathan)]).toEqual([true, true, true]);

        // Run out 31 minutes ago for nathan, unanswered: now he goes.
        await askedAgo(nathan, 33);
        await sweepAwaySeats(db);
        expect(await seated(nathan)).toBe(false);
      });

      it('never removes with removal off, and changes nothing with the check off', async () => {
        const { swagy } = await threeInLine();
        pageOpen(swagy);
        await lastActive(swagy, 300);
        await askedAgo(swagy, 60);
        const owner = await createUser('owner', 'admin');
        await updateStationSettings(MAIN_STATION_ID, { awayRemovalMinutes: 0 }, owner, db);
        await sweepAwaySeats(db);
        expect(await seated(swagy)).toBe(true);

        await updateStationSettings(MAIN_STATION_ID, { awayRemovalMinutes: 30, afkMinutes: 0 }, owner, db);
        await sweepAwaySeats(db);
        expect(await seated(swagy)).toBe(true);
        expect(await marks()).toEqual([['swagy', false], ['carol', false], ['picklesnathan', false]]);
      });

      it('keeps the away rule: page closed, counted from last seen, whatever their activity', async () => {
        const { swagy, carol } = await threeInLine();
        // Active a minute ago but gone 31 minutes: away, and removed.
        await lastActive(swagy, 1);
        await lastSeen(swagy, 31);
        // Idle for hours but seen just now, never asked: stays.
        await lastActive(carol, 300);
        await sweepAwaySeats(db);
        expect(await seated(swagy)).toBe(false);
        expect(await seated(carol)).toBe(true);
      });
    });

    describe('settings', () => {
      it('defaults to asking after 60 idle minutes, 2 minutes to answer, chat not counted', async () => {
        await ensureStationExists(MAIN_STATION_ID, db);
        const { settings } = await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db);
        expect([settings.afkMinutes, settings.stillHereAnswerMinutes, settings.countChatActivity]).toEqual([60, 2, false]);
      });

      it('stores valid values, logs the change, and refuses others', async () => {
        await ensureStationExists(MAIN_STATION_ID, db);
        const owner = await createUser('owner', 'admin');
        await updateStationSettings(
          MAIN_STATION_ID,
          { afkMinutes: 10, stillHereAnswerMinutes: 10, countChatActivity: true },
          owner,
          db,
        );
        const { settings } = await getStationSnapshot(MAIN_STATION_ID, null, onSite(0), db);
        expect([settings.afkMinutes, settings.stillHereAnswerMinutes, settings.countChatActivity]).toEqual([10, 10, true]);
        const [logged] = await db.select().from(moderationActions).where(eq(moderationActions.action, 'update_settings'));
        expect(logged?.details).toMatchObject({ afkMinutes: 10, stillHereAnswerMinutes: 10, countChatActivity: true });

        await updateStationSettings(MAIN_STATION_ID, { afkMinutes: 0 }, owner, db);
        for (const afkMinutes of [9, 525_601]) {
          await expect(updateStationSettings(MAIN_STATION_ID, { afkMinutes }, owner, db)).rejects.toMatchObject({
            code: 'INVALID_AFK_MINUTES',
          });
        }
        for (const stillHereAnswerMinutes of [0, 525_601]) {
          await expect(
            updateStationSettings(MAIN_STATION_ID, { stillHereAnswerMinutes }, owner, db),
          ).rejects.toMatchObject({ code: 'INVALID_STILL_HERE_ANSWER' });
        }
      });

      it('has the database refuse the same values', async () => {
        await ensureStationExists(MAIN_STATION_ID, db);
        const set = (values: Partial<typeof stationSettings.$inferInsert>) =>
          db.update(stationSettings).set(values).where(eq(stationSettings.stationId, MAIN_STATION_ID));
        await expect(set({ afkMinutes: 5 })).rejects.toThrow();
        await expect(set({ afkMinutes: 525_601 })).rejects.toThrow();
        await expect(set({ stillHereAnswerMinutes: 0 })).rejects.toThrow();
        await expect(set({ stillHereAnswerMinutes: 525_601 })).rejects.toThrow();
        await set({ afkMinutes: 0, stillHereAnswerMinutes: 1 });
        await set({ afkMinutes: 525_600, stillHereAnswerMinutes: 525_600 });
      });
    });
  });
});
