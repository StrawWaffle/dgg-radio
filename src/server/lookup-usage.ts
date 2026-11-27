import { and, desc, eq, gte, sql } from 'drizzle-orm';
import type { LookupQuotaReport } from '../shared/contracts';
import { getDatabase, type Database } from './db/client';
import { lookupUsage, users } from './db/schema';

/**
 * How many new track checks (lookups that miss the cache) one listener may
 * cause in a day by adding playlists. Moderators and admins add for others
 * more often, so they get twice as many. Cached answers are free.
 */
export const DAILY_CHECKS = { listener: 500, moderator: 1_000 } as const;

/** YouTube's daily Data API budget for the project. */
export const YOUTUBE_DAILY_UNITS = 10_000;

/** YouTube's quota day, which turns over at midnight Pacific time. */
const TODAY = sql`(now() at time zone 'America/Los_Angeles')::date`;

export async function recordLookupUsage(
  userId: string,
  usage: { checks: number; youtubeUnits: number },
  db: Database = getDatabase(),
): Promise<void> {
  if (usage.checks === 0 && usage.youtubeUnits === 0) return;
  await db
    .insert(lookupUsage)
    .values({ userId, day: TODAY, checks: usage.checks, youtubeUnits: usage.youtubeUnits })
    .onConflictDoUpdate({
      target: [lookupUsage.userId, lookupUsage.day],
      set: {
        checks: sql`${lookupUsage.checks} + ${usage.checks}`,
        youtubeUnits: sql`${lookupUsage.youtubeUnits} + ${usage.youtubeUnits}`,
      },
    });
}

export async function checksUsedToday(userId: string, db: Database = getDatabase()): Promise<number> {
  const [row] = await db
    .select({ checks: lookupUsage.checks })
    .from(lookupUsage)
    .where(and(eq(lookupUsage.userId, userId), eq(lookupUsage.day, TODAY)));
  return row?.checks ?? 0;
}

/** For the admin page: today against YouTube's budget, who used it, and the days before. */
export async function lookupQuotaReport(db: Database = getDatabase()): Promise<LookupQuotaReport> {
  const days = await db
    .select({
      day: lookupUsage.day,
      checks: sql<number>`sum(${lookupUsage.checks})::int`.mapWith(Number),
      youtubeUnits: sql<number>`sum(${lookupUsage.youtubeUnits})::int`.mapWith(Number),
    })
    .from(lookupUsage)
    .where(gte(lookupUsage.day, sql`${TODAY} - 13`))
    .groupBy(lookupUsage.day)
    .orderBy(desc(lookupUsage.day));
  const today = (await db.execute<{ today: string }>(sql`select ${TODAY}::text as today`)).rows[0]!.today;
  const topUsers = await db
    .select({
      username: users.username,
      checks: lookupUsage.checks,
      youtubeUnits: lookupUsage.youtubeUnits,
    })
    .from(lookupUsage)
    .innerJoin(users, eq(users.id, lookupUsage.userId))
    .where(eq(lookupUsage.day, TODAY))
    .orderBy(desc(lookupUsage.youtubeUnits), desc(lookupUsage.checks))
    .limit(10);
  const todayRow = days.find((row) => row.day === today);
  return {
    budget: YOUTUBE_DAILY_UNITS,
    today: { day: today, checks: todayRow?.checks ?? 0, youtubeUnits: todayRow?.youtubeUnits ?? 0 },
    topUsers,
    days,
  };
}
