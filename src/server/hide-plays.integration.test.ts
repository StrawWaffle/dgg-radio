import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { eq, sql } from 'drizzle-orm';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AuthenticatedUser } from './auth';
import { testConnectionString } from './test-support';

process.env.DATABASE_URL ??= 'postgresql://unused';
process.env.APP_ORIGIN ??= 'http://localhost:4321';
process.env.DGG_CLIENT_ID ??= 'test-client';
process.env.DGG_CLIENT_SECRET ??= 'test-secret';
process.env.DGG_REDIRECT_URI ??= 'http://localhost:4321/auth/callback';
process.env.YOUTUBE_API_KEY ??= 'test-youtube-key';
process.env.ADMIN_DGG_USER_IDS = 'dgg-the_developer';

const { getModerationLog, hideArchivePlay, hidePlay, unhidePlays } = await import('./moderation');
const { getUserProfile, listHistory } = await import('./community');
const { getTrackDetail } = await import('./catalogue');
const { listLegacyHistory } = await import('./legacy');
const { blockQueueItemMedia } = await import('./station');
const { createRule } = await import('./rules');
const schema = await import('./db/schema');
const { MAIN_STATION_ID, listStationStaff, setStationModerator, setStationOwner, stationAccessOf, stationRoleOf } =
  await import('./stations');
const { legacyPlays, media, moderationActions, queueItems, ruleEntries, rules, stationMembers, stations, users } = schema;

const connectionString = testConnectionString();

describe.skipIf(!connectionString)('hiding plays after the fact', () => {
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
      sql`truncate table ${moderationActions}, ${ruleEntries}, ${rules}, ${legacyPlays}, ${queueItems}, ${media}, ${stationMembers}, ${users} restart identity cascade`,
    );
    await db.delete(stations).where(sql`${stations.id} <> ${MAIN_STATION_ID}`);
  });

  async function createUser(username: string, role: 'listener' | 'admin' = 'listener'): Promise<AuthenticatedUser> {
    const [row] = await db
      .insert(users)
      .values({ dggUserId: `dgg-${username}`, username, role, dggStatus: 'active' })
      .returning();
    if (!row) throw new Error('Could not create the test user');
    return row as unknown as AuthenticatedUser;
  }

  async function createTrack(providerMediaId: string, artist = 'chan-a') {
    const [row] = await db
      .insert(media)
      .values({
        provider: 'youtube',
        providerMediaId,
        providerArtistId: artist,
        canonicalUrl: `https://www.youtube.com/watch?v=${providerMediaId}`,
        title: `Track ${providerMediaId}`,
        artist: 'An Artist',
        durationSeconds: 120,
        thumbnailUrl: null,
      })
      .returning({ id: media.id });
    return row!.id;
  }

  async function play(mediaId: string, user: AuthenticatedUser, status: 'played' | 'queued' = 'played', stationId = MAIN_STATION_ID) {
    const [row] = await db
      .insert(queueItems)
      .values({
        stationId,
        mediaId,
        requestedByUserId: user.id,
        status,
        startedAt: status === 'played' ? new Date('2026-12-01T12:00:00.000Z') : null,
        finishedAt: status === 'played' ? new Date('2026-12-01T12:02:00.000Z') : null,
      })
      .returning({ id: queueItems.id });
    return row!.id;
  }

  it('takes a play out of the history, the profile and the track page, and the log brings it back', async () => {
    const mod = await createUser('a_mod');
    const listener = await createUser('a_listener');
    const trackId = await createTrack('aaaaaaaaaaa');
    const kept = await play(trackId, listener);
    const hidden = await play(trackId, listener);

    await hidePlay(hidden, 'slur in the title', mod, db);

    expect((await listHistory({}, db)).entries.map(({ id }) => id)).toEqual([kept]);
    const profile = await getUserProfile('a_listener', null, db);
    expect(profile?.stats.plays).toBe(1);
    expect(profile?.history.map(({ id }) => id)).toEqual([kept]);
    const track = await getTrackDetail('youtube', 'aaaaaaaaaaa', db);
    expect(track.totals.stationPlays).toBe(1);
    expect(track.stationPlays.map(({ id }) => id)).toEqual([kept]);

    const [entry] = (await getModerationLog(10, db)).entries;
    expect(entry).toMatchObject({
      action: 'hide_play',
      actor: 'a_mod',
      reason: 'slur in the title',
      hiddenPlays: 1,
      station: { slug: 'main' },
    });

    await expect(unhidePlays(entry!.id, mod, db)).resolves.toBe(1);
    expect((await listHistory({}, db)).total).toBe(2);
    const log = await getModerationLog(10, db);
    expect(log.entries[0]).toMatchObject({ action: 'unhide_plays', details: { undid: entry!.id, restored: 1 } });
    expect(log.entries[1]).toMatchObject({ id: entry!.id, hiddenPlays: 0 });
    await expect(unhidePlays(entry!.id, mod, db)).rejects.toMatchObject({ code: 'NOTHING_HIDDEN' });
  });

  it('refuses a track that has not played, and one already hidden', async () => {
    const mod = await createUser('a_mod');
    const listener = await createUser('a_listener');
    const trackId = await createTrack('aaaaaaaaaaa');
    const queued = await play(trackId, listener, 'queued');
    await expect(hidePlay(queued, 'not yet', mod, db)).rejects.toMatchObject({ code: 'NOT_A_PLAY' });

    const played = await play(trackId, listener);
    await hidePlay(played, 'first', mod, db);
    await expect(hidePlay(played, 'again', mod, db)).rejects.toMatchObject({ code: 'ALREADY_HIDDEN' });
  });

  it('hides every play a block covers on its station when asked, and undoes them together', async () => {
    const mod = await createUser('a_mod', 'admin');
    const listener = await createUser('a_listener');
    const byArtist = await createTrack('aaaaaaaaaaa', 'chan-a');
    const sameArtist = await createTrack('bbbbbbbbbbb', 'chan-a');
    const other = await createTrack('ccccccccccc', 'chan-b');
    const first = await play(byArtist, listener);
    await play(sameArtist, listener);
    const untouched = await play(other, listener);
    const ruleId = await createRule(
      MAIN_STATION_ID,
      { name: 'Not here', description: '', enforcement: 'blocklist' },
      mod,
      db,
    );

    await blockQueueItemMedia(first, { ruleIds: [ruleId], entryType: 'artist', hidePlays: true }, mod, db);

    expect((await listHistory({}, db)).entries.map(({ id }) => id)).toEqual([untouched]);
    const [entry] = (await getModerationLog(10, db)).entries;
    expect(entry).toMatchObject({ action: 'block_artist', hiddenPlays: 2 });
    await expect(unhidePlays(entry!.id, mod, db)).resolves.toBe(2);
    expect((await listHistory({}, db)).total).toBe(3);
  });

  it('leaves the history alone when a block is not asked to hide', async () => {
    const mod = await createUser('a_mod', 'admin');
    const listener = await createUser('a_listener');
    const trackId = await createTrack('aaaaaaaaaaa');
    const played = await play(trackId, listener);
    const ruleId = await createRule(
      MAIN_STATION_ID,
      { name: 'Not here', description: '', enforcement: 'blocklist' },
      mod,
      db,
    );
    await blockQueueItemMedia(played, { ruleIds: [ruleId], entryType: 'track' }, mod, db);
    expect((await listHistory({}, db)).total).toBe(1);
    expect((await getModerationLog(10, db)).entries[0]).toMatchObject({ hiddenPlays: 0 });
  });

  it('hides a QueUp play from the archive and brings it back', async () => {
    const admin = await createUser('an_admin', 'admin');
    for (const sourceId of ['play-1', 'play-2']) {
      await db.insert(legacyPlays).values({
        sourceId,
        playedAt: new Date('2025-06-01T12:00:00.000Z'),
        requesterName: 'a queup name',
        provider: 'youtube',
        providerMediaId: 'aaaaaaaaaaa',
        title: 'Archived track',
        durationSeconds: 200,
      });
    }

    await hideArchivePlay('play-1', 'not ours to show', admin, db);
    expect((await listLegacyHistory({}, db)).entries.map(({ id }) => id)).toEqual(['play-2']);

    const [entry] = (await getModerationLog(10, db)).entries;
    expect(entry).toMatchObject({
      action: 'hide_archive_play',
      station: null,
      track: { title: 'Archived track' },
      hiddenPlays: 1,
    });
    await unhidePlays(entry!.id, admin, db);
    expect((await listLegacyHistory({}, db)).total).toBe(2);
  });

  it("gives a station's mods only that station's log", async () => {
    const owner = await createUser('an_owner');
    const listener = await createUser('a_listener');
    const [other] = await db.insert(stations).values({ slug: 'other', name: 'Other' }).returning({ id: stations.id });
    const trackId = await createTrack('aaaaaaaaaaa');
    await hidePlay(await play(trackId, listener), 'main one', owner, db);
    await hidePlay(await play(trackId, listener, 'played', other!.id), 'other one', owner, db);

    const otherLog = await getModerationLog(10, db, other!.id);
    expect(otherLog.entries.map(({ reason }) => reason)).toEqual(['other one']);
    expect((await getModerationLog(10, db)).entries).toHaveLength(2);
  });

  it('lists who looks after a station, owner and mods first, then admins, and whoever runs the site apart', async () => {
    const owner = await createUser('the_owner');
    const mod = await createUser('a_mod');
    await createUser('an_admin', 'admin');
    await createUser('a_listener');
    // The site's own developer is a root admin, and here also a mod of the station.
    const developer = await createUser('the_developer', 'admin');
    await db.insert(stationMembers).values([
      { stationId: MAIN_STATION_ID, userId: owner.id, role: 'owner' },
      { stationId: MAIN_STATION_ID, userId: mod.id, role: 'mod' },
      { stationId: MAIN_STATION_ID, userId: developer.id, role: 'mod' },
    ]);

    const staff = await listStationStaff(MAIN_STATION_ID, db);
    expect(staff.map(({ user, role }) => [user.username, role])).toEqual([
      ['the_owner', 'owner'],
      ['a_mod', 'mod'],
      ['an_admin', 'admin'],
      ['the_developer', 'developer'],
    ]);
    expect((await stationAccessOf(mod, db)).moderated).toEqual([{ slug: 'main', name: expect.any(String) }]);
    const [row] = await db.select().from(stationMembers).where(eq(stationMembers.userId, mod.id));
    expect(row?.role).toBe('mod');
  });

  it("lets a site admin make someone an owner of the main station without using up their own station", async () => {
    const admin = await createUser('the_developer', 'admin');
    const swagy = await createUser('swagy_swagerson');
    await db.update(users).set({ canCreateStations: true }).where(eq(users.id, swagy.id));
    await db.insert(stationMembers).values({ stationId: MAIN_STATION_ID, userId: swagy.id, role: 'mod' });

    await setStationOwner(MAIN_STATION_ID, 'Swagy_Swagerson', true, admin, db);

    const [row] = await db.select().from(stationMembers).where(eq(stationMembers.userId, swagy.id));
    expect(row?.role).toBe('owner');
    const access = await stationAccessOf(swagy, db);
    expect(access.owned.map(({ slug }) => slug)).toEqual(['main']);
    expect(access.canCreate).toBe(true);
    expect((await getModerationLog(10, db)).entries[0]).toMatchObject({
      action: 'add_station_owner',
      target: 'swagy_swagerson',
      station: { slug: 'main' },
    });

    await setStationOwner(MAIN_STATION_ID, 'swagy_swagerson', false, admin, db);
    expect(await db.select().from(stationMembers).where(eq(stationMembers.userId, swagy.id))).toEqual([]);
    await expect(setStationOwner(MAIN_STATION_ID, 'swagy_swagerson', false, admin, db)).rejects.toMatchObject({
      code: 'NOT_AN_OWNER',
    });
  });

  it('makes a mod a co-owner and back, listed between the owner and the mods', async () => {
    const owner = await createUser('the_owner');
    const helper = await createUser('a_helper');
    const mod = await createUser('a_mod');
    await db.insert(stationMembers).values({ stationId: MAIN_STATION_ID, userId: owner.id, role: 'owner' });
    await setStationModerator(MAIN_STATION_ID, 'a_mod', 'mod', owner, db);
    await setStationModerator(MAIN_STATION_ID, 'a_helper', 'mod', owner, db);
    await setStationModerator(MAIN_STATION_ID, 'a_helper', 'coowner', owner, db);

    expect(await stationRoleOf(helper, MAIN_STATION_ID, db)).toBe('coowner');
    expect((await listStationStaff(MAIN_STATION_ID, db)).map(({ user, role }) => [user.username, role])).toEqual([
      ['the_owner', 'owner'],
      ['a_helper', 'coowner'],
      ['a_mod', 'mod'],
    ]);

    await setStationModerator(MAIN_STATION_ID, 'a_helper', 'mod', owner, db);
    expect(await stationRoleOf(helper, MAIN_STATION_ID, db)).toBe('mod');
    await expect(setStationModerator(MAIN_STATION_ID, 'the_owner', 'coowner', owner, db)).rejects.toMatchObject({
      code: 'STATION_OWNER',
    });
    expect(await stationRoleOf(mod, MAIN_STATION_ID, db)).toBe('mod');
  });
});
