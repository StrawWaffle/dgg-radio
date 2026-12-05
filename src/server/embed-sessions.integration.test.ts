import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { sql } from 'drizzle-orm';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ServerEnv } from './env';
import { testConnectionString } from './test-support';

process.env.DATABASE_URL ??= 'postgresql://unused';
process.env.APP_ORIGIN ??= 'http://localhost:4321';
process.env.DGG_CLIENT_ID ??= 'test-client';
process.env.DGG_CLIENT_SECRET ??= 'test-secret';
process.env.DGG_REDIRECT_URI ??= 'http://localhost:4321/auth/callback';
process.env.YOUTUBE_API_KEY ??= 'test-youtube-key';

const { createEmbedToken, getEmbedUserByToken, getSessionUserByToken, listEmbedSites, revokeEmbedSite } = await import('./auth');
const { getEnv } = await import('./env');
const schema = await import('./db/schema');
const { sessions, users } = schema;

const connectionString = testConnectionString();
const PUZZLE = 'https://play.dggtrivia.workers.dev';
const OTHER = 'https://other.example';

describe.skipIf(!connectionString)('embed tokens', () => {
  const pool = new Pool({ connectionString });
  const db = drizzle(pool, { schema });
  const env = (blocked = ''): ServerEnv => ({ ...getEnv(), EMBED_BLOCKED_SITES: blocked });

  beforeAll(async () => {
    await migrate(db, { migrationsFolder: 'drizzle' });
  });

  afterAll(async () => {
    await pool.end();
  });

  afterEach(async () => {
    await db.execute(sql`truncate table ${sessions}, ${users} cascade`);
  });

  async function createUser(username: string) {
    const [row] = await db
      .insert(users)
      .values({ dggUserId: `dgg-${username}`, username, dggStatus: 'Active' })
      .returning({ id: users.id });
    return row!.id;
  }

  it("is the listener's as a bearer token, and never counts as their own sign-in", async () => {
    const id = await createUser('Kettle');
    const { token, expiresAt } = await createEmbedToken(id, PUZZLE, db);
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now() + 29 * 24 * 3600 * 1000);
    expect((await getEmbedUserByToken(token, db, env()))?.username).toBe('Kettle');
    expect(await getSessionUserByToken(token, db)).toBeNull();
  });

  it("doesn't take the listener's own sign-in as an embed token", async () => {
    const id = await createUser('Kettle');
    await db.insert(sessions).values({
      tokenHash: (await import('node:crypto')).createHash('sha256').update('own-sign-in-token-0123456789').digest('hex'),
      userId: id,
      expiresAt: new Date(Date.now() + 60_000),
    });
    expect((await getSessionUserByToken('own-sign-in-token-0123456789', db))?.username).toBe('Kettle');
    expect(await getEmbedUserByToken('own-sign-in-token-0123456789', db, env())).toBeNull();
  });

  it('stops working once its site is blocked, and comes back if it is unblocked', async () => {
    const id = await createUser('Kettle');
    const { token } = await createEmbedToken(id, PUZZLE, db);
    expect(await getEmbedUserByToken(token, db, env(`${OTHER}, ${PUZZLE}`))).toBeNull();
    expect(await getEmbedUserByToken(token, db, env(OTHER))).not.toBeNull();
  });

  it("keeps an app's tokens as app:glorp: listed, blockable and disconnected like a site's", async () => {
    const id = await createUser('Kettle');
    const { token } = await createEmbedToken(id, 'app:glorp', db);
    expect((await getEmbedUserByToken(token, db, env()))?.username).toBe('Kettle');
    expect(await getSessionUserByToken(token, db)).toBeNull();
    expect((await listEmbedSites(id, db)).map((s) => s.site)).toEqual(['app:glorp']);
    expect(await getEmbedUserByToken(token, db, env('app:glorp'))).toBeNull();
    await revokeEmbedSite(id, 'app:glorp', db);
    expect(await getEmbedUserByToken(token, db, env())).toBeNull();
  });

  it('lists each connected site once, newest first, and disconnects one in every browser', async () => {
    const id = await createUser('Kettle');
    const someoneElse = await createUser('Acorn');
    const first = await createEmbedToken(id, PUZZLE, db);
    const second = await createEmbedToken(id, PUZZLE, db); // another browser
    await new Promise((resolve) => setTimeout(resolve, 5));
    const other = await createEmbedToken(id, OTHER, db);
    const theirs = await createEmbedToken(someoneElse, PUZZLE, db);

    expect((await listEmbedSites(id, db)).map((s) => s.site)).toEqual([OTHER, PUZZLE]);

    await revokeEmbedSite(id, PUZZLE, db);
    expect(await getEmbedUserByToken(first.token, db, env())).toBeNull();
    expect(await getEmbedUserByToken(second.token, db, env())).toBeNull();
    expect(await getEmbedUserByToken(other.token, db, env())).not.toBeNull();
    expect(await getEmbedUserByToken(theirs.token, db, env())).not.toBeNull();
    expect((await listEmbedSites(id, db)).map((s) => s.site)).toEqual([OTHER]);
  });

  it('leaves out expired tokens, and clears them when the listener connects again', async () => {
    const id = await createUser('Kettle');
    const { token } = await createEmbedToken(id, PUZZLE, db);
    await db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000) });
    expect(await getEmbedUserByToken(token, db, env())).toBeNull();
    expect(await listEmbedSites(id, db)).toEqual([]);
    await createEmbedToken(id, OTHER, db);
    const rows = await db.select({ site: sessions.site }).from(sessions);
    expect(rows).toEqual([{ site: OTHER }]);
  });
});
