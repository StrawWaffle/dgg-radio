import { and, gte, lt, sql, type Column, type SQL } from 'drizzle-orm';
import type { AvailablePeriod, StatsPeriod } from '../shared/contracts';
import type { Database } from './db/client';

/**
 * Narrowing the stats to a year or a month.
 *
 * Everything is bounded in UTC, which is what the timestamps are stored in.
 * A station whose listeners are spread across time zones has no local midnight to
 * prefer, and a month that means something different depending on who is asking
 * is worse than one that is an hour off somebody's idea of it.
 *
 * A month without a year means nothing, so it is ignored rather than guessed at.
 */
export function periodRange(period: StatsPeriod): { from: Date; to: Date } | null {
  if (period.year === null) return null;
  if (period.month === null) {
    return {
      from: new Date(Date.UTC(period.year, 0, 1)),
      to: new Date(Date.UTC(period.year + 1, 0, 1)),
    };
  }
  return {
    from: new Date(Date.UTC(period.year, period.month - 1, 1)),
    to: new Date(Date.UTC(period.year, period.month, 1)),
  };
}

/**
 * The same range as a condition on whichever column dates the row. Undefined
 * when nothing is being narrowed, so it drops out of an `and` untouched.
 */
export function withinPeriod(column: Column, period: StatsPeriod): SQL | undefined {
  const range = periodRange(period);
  if (!range) return undefined;
  return and(gte(column, range.from), lt(column, range.to));
}

/** Every stat is about all of time until somebody says otherwise. */
export const ALL_TIME: StatsPeriod = { year: null, month: null };

/**
 * Every year and month that [plays] (a query with one column, `played`) has a
 * play in, newest first. It is what a period filter offers, so it ignores
 * whatever the filter is currently set to.
 */
export async function periodsIn(db: Database, plays: SQL): Promise<AvailablePeriod[]> {
  const rows = await db.execute<{ year: number; month: number }>(sql`
    select distinct
      extract(year from played)::int as year,
      extract(month from played)::int as month
    from (${plays}) as plays
    order by year desc, month desc
  `);
  const byYear = new Map<number, number[]>();
  for (const row of rows.rows) {
    byYear.set(row.year, [...(byYear.get(row.year) ?? []), row.month]);
  }
  return [...byYear].map(([year, months]) => ({ year, months }));
}
