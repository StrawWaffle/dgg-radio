import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { sql } from 'drizzle-orm';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { UserRole } from '../shared/contracts';
import { testConnectionString } from './test-support';

process.env.DATABASE_URL ??= 'postgresql://unused';
process.env.APP_ORIGIN ??= 'http://localhost:4321';
process.env.DGG_CLIENT_ID ??= 'test-client';
process.env.DGG_CLIENT_SECRET ??= 'test-secret';
process.env.DGG_REDIRECT_URI ??= 'http://localhost:4321/auth/callback';
process.env.YOUTUBE_API_KEY ??= 'test-youtube-key';

const {
  createStation: createOwnedStation,
  deleteStation,
  findStationIdBySlug,
  listStationModerators,
  listStations,
  MAIN_STATION_ID,
  stationAccessOf,
  stationRoleOf,
  tunedStationOf,
  setStationModerator,
  stationRevisionBySlug,
} = await import('./stations');
const schema = await import('./db/schema');
const { media, moderationActions, queueItems, stationMembers, stations, stationState, users } = schema;

const connectionString = testConnectionString();

describe.skipIf(!connectionString)('station roles', () => {
  const pool = new Pool({ connectionString });
  const db = drizzle(pool, { schema });

  beforeAll(async () => {
    await migrate(db, { migrationsFolder: 'drizzle' });
  });

  afterAll(async () => {
    await pool.end();
  });

  afterEach(async () => {
    await db.execute(sql`truncate table ${moderationActions}, ${queueItems}, ${media}, ${stationMembers}, ${users} cascade`);
    await db.delete(stations).where(sql`${stations.id} <> ${MAIN_STATION_ID}`);
  });

  async function createUser(username: string, role: UserRole = 'listener') {
    const [row] = await db
      .insert(users)
      .values({ dggUserId: `dgg-${username}`, username, role, dggStatus: 'active' })
      .returning();
    if (!row) throw new Error('Could not create the test user');
    return row;
  }

  async function createStation(slug: string) {
    const [station] = await db.insert(stations).values({ slug, name: slug }).returning();
    if (!station) throw new Error('Could not create the test station');
    return station.id;
  }

  it('finds the main station by its slug, whatever the case', async () => {
    expect(await findStationIdBySlug('main', db)).toBe(MAIN_STATION_ID);
    expect(await findStationIdBySlug('MAIN', db)).toBe(MAIN_STATION_ID);
    expect(await findStationIdBySlug('nowhere', db)).toBeNull();
  });

  it("reads a station's revision by its slug, and none for a station that is not there", async () => {
    const other = await createStation('quiet-hours');

    // No state row yet: a station that has never changed.
    expect(await stationRevisionBySlug('quiet-hours', db)).toEqual({ stationId: other, revision: 0 });
    await db.insert(stationState).values({ stationId: other, revision: 7 });
    expect(await stationRevisionBySlug('Quiet-Hours', db)).toEqual({ stationId: other, revision: 7 });
    expect(await stationRevisionBySlug('nowhere', db)).toBeNull();
  });

  it('treats a site admin as the owner of every station', async () => {
    const admin = await createUser('picklesnathan', 'admin');
    const other = await createStation('other');

    expect(await stationRoleOf(admin, MAIN_STATION_ID, db)).toBe('owner');
    expect(await stationRoleOf(admin, other, db)).toBe('owner');
  });

  it('makes a moderator of one station and nothing in another', async () => {
    const admin = await createUser('picklesnathan', 'admin');
    const listener = await createUser('swagy_swagerson');
    const other = await createStation('other');

    expect(await stationRoleOf(listener, MAIN_STATION_ID, db)).toBeNull();
    await setStationModerator(MAIN_STATION_ID, listener.username, 'mod', admin, db);
    expect(await stationRoleOf(listener, MAIN_STATION_ID, db)).toBe('mod');
    expect(await stationRoleOf(listener, other, db)).toBeNull();

    await setStationModerator(MAIN_STATION_ID, listener.username, null, admin, db);
    expect(await stationRoleOf(listener, MAIN_STATION_ID, db)).toBeNull();
  });

  it('can be asked twice without minding', async () => {
    const admin = await createUser('picklesnathan', 'admin');
    const listener = await createUser('swagy_swagerson');

    await setStationModerator(MAIN_STATION_ID, listener.username, 'mod', admin, db);
    await setStationModerator(MAIN_STATION_ID, listener.username, 'mod', admin, db);
    expect(await stationRoleOf(listener, MAIN_STATION_ID, db)).toBe('mod');
  });

  it('never unseats an owner by unticking them as a mod', async () => {
    const admin = await createUser('picklesnathan', 'admin');
    const owner = await createUser('station_owner');
    const other = await createStation('other');
    await db.insert(stationMembers).values({ stationId: other, userId: owner.id, role: 'owner' });

    await expect(setStationModerator(other, owner.username, null, admin, db)).rejects.toMatchObject({
      code: 'STATION_OWNER',
    });
    expect(await stationRoleOf(owner, other, db)).toBe('owner');
  });

  it('answers nothing for nobody', async () => {
    expect(await stationRoleOf(null, MAIN_STATION_ID, db)).toBeNull();
  });

  describe('creating a station', () => {
    it('refuses anyone a site admin has not whitelisted', async () => {
      const listener = await createUser('swagy_swagerson');
      await expect(
        createOwnedStation({ slug: 'late-night', name: 'Late Night' }, listener, db),
      ).rejects.toMatchObject({ code: 'STATION_CREATOR_REQUIRED' });
    });

    it('makes a whitelisted creator the owner of a new station with nothing in it', async () => {
      const creator = await createUser('station_maker');
      await db.update(users).set({ canCreateStations: true }).where(sql`${users.id} = ${creator.id}`);

      const station = await createOwnedStation({ slug: 'Late-Night', name: ' Late Night ' }, creator, db);

      expect(station).toEqual({ slug: 'late-night', name: 'Late Night' });
      expect((await tunedStationOf(creator, db))?.slug).toBe('late-night');
      const stationId = await findStationIdBySlug('late-night', db);
      expect(await stationRoleOf(creator, stationId!, db)).toBe('owner');
      expect(await listStationModerators(stationId!, db)).toEqual([
        { id: creator.id, username: 'station_maker', role: 'owner' },
      ]);
      expect((await listStations(db)).map(({ slug, owner }) => [slug, owner])).toEqual([
        ['main', null],
        ['late-night', 'station_maker'],
      ]);
    });

    it('lists the channel a station streams to once its admin has named one', async () => {
      const creator = await createUser('station_maker');
      await db.update(users).set({ canCreateStations: true }).where(sql`${users.id} = ${creator.id}`);
      await createOwnedStation({ slug: 'late-night', name: 'Late Night' }, creator, db);
      const stationId = (await findStationIdBySlug('late-night', db))!;
      const channels = async () =>
        (await listStations(db)).map(({ slug, streamChannel }) => [slug, streamChannel]);

      expect(await channels()).toEqual([
        ['main', null],
        ['late-night', null],
      ]);

      await db
        .update(schema.streamWatch)
        .set({ platform: 'kick', channel: 'dggjams' })
        .where(sql`${schema.streamWatch.stationId} = ${stationId}`);

      expect(await channels()).toEqual([
        ['main', null],
        ['late-night', { platform: 'kick', id: 'dggjams' }],
      ]);
    });

    it('deletes a station with its queue, sends its listeners home, and keeps the moderation log', async () => {
      const creator = await createUser('station_maker');
      await db.update(users).set({ canCreateStations: true }).where(sql`${users.id} = ${creator.id}`);
      await createOwnedStation({ slug: 'late-night', name: 'Late Night' }, creator, db);
      const stationId = (await findStationIdBySlug('late-night', db))!;
      const [track] = await db
        .insert(media)
        .values({
          provider: 'youtube',
          providerMediaId: 'abc123',
          providerArtistId: 'channel-1',
          canonicalUrl: 'https://www.youtube.com/watch?v=abc123',
          title: 'A Track',
          artist: 'An Artist',
          durationSeconds: 200,
        })
        .returning({ id: media.id });
      const [item] = await db
        .insert(queueItems)
        .values({ stationId, mediaId: track!.id, requestedByUserId: creator.id })
        .returning({ id: queueItems.id });
      await db
        .insert(moderationActions)
        .values({ actorUserId: creator.id, action: 'skip', queueItemId: item!.id, mediaId: track!.id });

      await deleteStation(stationId, db);

      expect(await findStationIdBySlug('late-night', db)).toBeNull();
      expect(await db.select().from(queueItems)).toEqual([]);
      expect((await tunedStationOf(creator, db)).slug).toBe('main');
      expect((await stationAccessOf(creator, db)).canCreate).toBe(true);
      const [logged] = await db.select().from(moderationActions);
      expect(logged).toMatchObject({ queueItemId: null, mediaId: track!.id });
    });

    it('never deletes the main station', async () => {
      await expect(deleteStation(MAIN_STATION_ID, db)).rejects.toMatchObject({ code: 'MAIN_STATION' });
      expect(await findStationIdBySlug('main', db)).toBe(MAIN_STATION_ID);
    });

    it('lets an owner have one station, and says so before they try for another', async () => {
      const creator = await createUser('station_maker');
      await db.update(users).set({ canCreateStations: true }).where(sql`${users.id} = ${creator.id}`);

      await createOwnedStation({ slug: 'late-night', name: 'Late Night' }, creator, db);

      expect((await stationAccessOf(creator, db)).canCreate).toBe(false);
      await expect(
        createOwnedStation({ slug: 'early-morning', name: 'Early Morning' }, creator, db),
      ).rejects.toMatchObject({ code: 'STATION_LIMIT' });
    });

    it('keeps the main station\'s name, and every name, to one station', async () => {
      const admin = await createUser('picklesnathan', 'admin');
      const other = await createUser('station_maker');
      await db.update(users).set({ canCreateStations: true }).where(sql`${users.id} = ${other.id}`);

      await expect(createOwnedStation({ slug: 'main', name: 'Main' }, admin, db)).rejects.toMatchObject({
        code: 'STATION_EXISTS',
      });
      await createOwnedStation({ slug: 'late-night', name: 'Late Night' }, admin, db);
      await expect(
        createOwnedStation({ slug: 'late-night', name: 'Also Late' }, other, db),
      ).rejects.toMatchObject({ code: 'STATION_EXISTS' });
    });

    it('makes a moderator by name, however it is capitalised, and nobody unknown', async () => {
      const admin = await createUser('picklesnathan', 'admin');
      const listener = await createUser('Swagy_Swagerson');

      await setStationModerator(MAIN_STATION_ID, 'swagy_swagerson', 'mod', admin, db);
      expect(await stationRoleOf(listener, MAIN_STATION_ID, db)).toBe('mod');
      await expect(
        setStationModerator(MAIN_STATION_ID, 'never_signed_in', 'mod', admin, db),
      ).rejects.toMatchObject({ code: 'USER_NOT_FOUND' });
    });
  });
});
