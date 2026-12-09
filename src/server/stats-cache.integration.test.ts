import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testConnectionString } from './test-support';

// The stats are kept in memory only for the site's own database, so this test
// makes the test database the site's own.
const connectionString = testConnectionString();
if (connectionString) process.env.DATABASE_URL = connectionString;
process.env.APP_ORIGIN ??= 'http://localhost:4321';
process.env.DGG_CLIENT_ID ??= 'test-client';
process.env.DGG_CLIENT_SECRET ??= 'test-secret';
process.env.DGG_REDIRECT_URI ??= 'http://localhost:8787/auth/callback';
process.env.YOUTUBE_API_KEY ??= 'test-youtube-key';

const { getDatabase } = await import('./db/client');
const { getCommunityStats, stationTopJammers } = await import('./community');
const schema = await import('./db/schema');
const { stations, users, media, queueItems, votes } = schema;

describe.skipIf(!connectionString)('stats kept in memory', () => {
  const db = connectionString ? getDatabase() : (null as never);
  let stationId = '';
  let requesterId = '';
  let mediaId = '';

  beforeAll(async () => {
    await migrate(db, { migrationsFolder: 'drizzle' });
    await db.execute(sql`truncate table ${votes}, ${queueItems}, ${media}, ${users} restart identity cascade`);
    await db.delete(stations).where(sql`${stations.slug} = 'cache-test'`);
    const [station] = await db.insert(stations).values({ slug: 'cache-test', name: 'Cache test' }).returning();
    const [requester] = await db
      .insert(users)
      .values({ dggUserId: 'dgg-cache', username: 'cachey', dggStatus: 'active' })
      .returning();
    const [song] = await db
      .insert(media)
      .values({
        provider: 'youtube',
        providerMediaId: 'cachetest01',
        providerArtistId: 'channel1',
        canonicalUrl: 'https://www.youtube.com/watch?v=cachetest01',
        title: 'Kept',
        artist: 'Someone',
        durationSeconds: 200,
      })
      .returning();
    stationId = station!.id;
    requesterId = requester!.id;
    mediaId = song!.id;
  });

  afterAll(async () => {
    await db.execute(sql`truncate table ${votes}, ${queueItems}, ${media}, ${users} restart identity cascade`);
    await db.delete(stations).where(sql`${stations.slug} = 'cache-test'`);
  });

  const station = () => ({ id: stationId, slug: 'cache-test', name: 'Cache test' });
  const play = (at: string) =>
    db.insert(queueItems).values({
      stationId,
      mediaId,
      requestedByUserId: requesterId,
      status: 'played',
      startedAt: new Date(at),
      finishedAt: new Date(at),
    });

  it('answers from memory while the plays are the same, and counts again once one ends', async () => {
    const first = await getCommunityStats(db, undefined, station());
    expect(first.totals.tracksPlayed).toBe(0);
    expect(await getCommunityStats(db, undefined, station())).toBe(first);

    await play('2026-01-01T00:00:00.000Z');
    const after = await getCommunityStats(db, undefined, station());
    expect(after).not.toBe(first);
    expect(after.totals.tracksPlayed).toBe(1);
    expect(await getCommunityStats(db, undefined, station())).toBe(after);
    // Another period is its own answer.
    expect((await getCommunityStats(db, { year: 2025, month: null }, station())).totals.tracksPlayed).toBe(0);
  });

  it('keeps a station\'s top jammers the same way', async () => {
    const before = await stationTopJammers(stationId, db);
    expect(await stationTopJammers(stationId, db)).toBe(before);

    await play('2026-01-02T00:00:00.000Z');
    const after = await stationTopJammers(stationId, db);
    expect(after).not.toBe(before);
    expect(after[0]).toMatchObject({ plays: before[0] ? before[0].plays + 1 : 1 });
  });
});
