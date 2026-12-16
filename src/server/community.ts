import {
  and,
  countDistinct,
  desc,
  eq,
  ilike,
  or,
  sql,
} from 'drizzle-orm';
import type {
  AvailablePeriod,
  CommunityStats,
  HistoryEntry,
  HistoryPage,
  HistoryQuery,
  StationUser,
  StatsPeriod,
  SelectorStats,
  TeamStats,
  TrackGenres,
  TrackStats,
  UserProfile,
  UserRole,
} from '../shared/contracts';
import { getDatabase, type Database } from './db/client';
import { media, queueItems, stations, users, votes } from './db/schema';
import { getGenreStats, listGenres, matchesGenre, TOP_GENRES, trackKey } from './genre';
import { ALL_TIME, periodsIn, withinPeriod } from './period';

/**
 * A play: a queue item the station reached and that ended, played out or skipped
 * part-way (the station heard it and voted on it). The track on air counts once it
 * ends, so the stats, the history and a station's top jammers all agree. A play a
 * moderator hid afterwards is not one anywhere.
 */
export function isPlay() {
  // Written out rather than as parameters, so the partial indexes on these statuses apply.
  return sql`${queueItems.status} in ('played', 'skipped') and ${queueItems.hiddenAt} is null`;
}

/** Up and down votes and the score over queue items joined to their votes. */
export function voteTotals() {
  return {
    upvotes: sql<number>`count(*) filter (where ${votes.value} = 1)`.mapWith(Number),
    downvotes: sql<number>`count(*) filter (where ${votes.value} = -1)`.mapWith(Number),
    score: sql<number>`coalesce(sum(${votes.value}), 0)`.mapWith(Number),
  };
}
import { likePattern } from './search';

export class CommunityError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400,
  ) {
    super(message);
    this.name = 'CommunityError';
  }
}

const upvoteCount = sql<number>`(
  select count(*) from ${votes}
  where ${votes.queueItemId} = ${queueItems.id} and ${votes.value} = 1
)`.mapWith(Number);

const downvoteCount = sql<number>`(
  select count(*) from ${votes}
  where ${votes.queueItemId} = ${queueItems.id} and ${votes.value} = -1
)`.mapWith(Number);

function historySelection() {
  return {
    id: queueItems.id,
    status: queueItems.status,
    requestedAt: queueItems.requestedAt,
    startedAt: queueItems.startedAt,
    finishedAt: queueItems.finishedAt,
    mediaId: media.id,
    provider: media.provider,
    providerMediaId: media.providerMediaId,
    providerArtistId: media.providerArtistId,
    canonicalUrl: media.canonicalUrl,
    title: media.title,
    artist: media.artist,
    durationSeconds: media.durationSeconds,
    thumbnailUrl: media.thumbnailUrl,
    requesterId: users.id,
    requesterUsername: users.username,
    requesterAvatarUrl: users.avatarUrl,
    requesterRole: users.role,
    requesterTeam: users.team,
    requesterFlair: users.flair,
    requesterTopEmote: users.topEmote,
    upvotes: upvoteCount,
    downvotes: downvoteCount,
    stationSlug: stations.slug,
    stationName: stations.name,
  };
}

type HistoryRow = {
  id: string;
  stationSlug: string;
  stationName: string;
  status: 'queued' | 'playing' | 'played' | 'skipped' | 'removed';
  requestedAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  mediaId: string;
  provider: 'youtube' | 'soundcloud';
  providerMediaId: string;
  providerArtistId: string;
  canonicalUrl: string;
  title: string;
  artist: string;
  durationSeconds: number;
  thumbnailUrl: string | null;
  requesterId: string;
  requesterUsername: string;
  requesterAvatarUrl: string | null;
  requesterRole: UserRole;
  requesterTeam: 'pepe' | 'yee' | null;
  requesterFlair: string | null;
  requesterTopEmote: string | null;
  upvotes: number;
  downvotes: number;
};

function toHistoryEntry(row: HistoryRow, genres: TrackGenres | null = null): HistoryEntry {
  if (!row.startedAt || !['playing', 'played', 'skipped'].includes(row.status)) {
    throw new Error('A history row must have started playback.');
  }
  return {
    id: row.id,
    station: { slug: row.stationSlug, name: row.stationName },
    genres,
    media: {
      id: row.mediaId,
      provider: row.provider,
      providerMediaId: row.providerMediaId,
      providerArtistId: row.providerArtistId,
      canonicalUrl: row.canonicalUrl,
      title: row.title,
      artist: row.artist,
      durationSeconds: row.durationSeconds,
      thumbnailUrl: row.thumbnailUrl,
    },
    requestedBy: {
      id: row.requesterId,
      username: row.requesterUsername,
      avatarUrl: row.requesterAvatarUrl,
      role: row.requesterRole,
      team: row.requesterTeam,
      flair: row.requesterFlair,
      topEmote: row.requesterTopEmote,
    },
    status: row.status as HistoryEntry['status'],
    requestedAt: row.requestedAt.toISOString(),
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
    upvotes: row.upvotes,
    downvotes: row.downvotes,
  };
}

/**
 * Title, artist and requester. Those are the three things somebody scanning a
 * history is looking by, and they are all one join away.
 */
function historyMatches(search: string) {
  const pattern = likePattern(search);
  return or(
    ilike(media.title, pattern),
    ilike(media.artist, pattern),
    ilike(users.username, pattern),
  );
}

/**
 * One page of what this station has played, newest first.
 *
 * Paged by offset rather than by a cursor, because the page a reader is on has
 * to survive being put in a link and sent to somebody. The cost is that a track
 * finishing while somebody reads shifts everything down by one row; at a track
 * every few minutes that is a fair trade for a page number that means something.
 *
 * `startedAt` orders it rather than `finishedAt`: every row here has one by
 * definition. The id breaks ties, so two tracks recorded in the same instant
 * cannot swap places between one page and the next and be read twice or not at
 * all.
 */
export async function listHistory(
  query: HistoryQuery = {},
  db: Database = getDatabase(),
): Promise<HistoryPage> {
  const { limit = 50, page = 1, search = null, genre = null, stationId = null } = query;
  const matching = and(
    isPlay(),
    stationId === null ? undefined : eq(queueItems.stationId, stationId),
    search ? historyMatches(search) : undefined,
    genre ? matchesGenre(media.provider, media.providerMediaId, genre) : undefined,
  );

  const [rows, [counted]] = await Promise.all([
    db
      .select(historySelection())
      .from(queueItems)
      .innerJoin(media, eq(queueItems.mediaId, media.id))
      .innerJoin(users, eq(queueItems.requestedByUserId, users.id))
      .innerJoin(stations, eq(queueItems.stationId, stations.id))
      .where(matching)
      .orderBy(desc(queueItems.startedAt), desc(queueItems.id))
      .limit(limit)
      .offset((page - 1) * limit),
    db
      .select({ total: sql<number>`count(*)::int`.mapWith(Number) })
      .from(queueItems)
      .innerJoin(media, eq(queueItems.mediaId, media.id))
      .innerJoin(users, eq(queueItems.requestedByUserId, users.id))
      .where(matching),
  ]);

  // One more query for the whole page, rather than a join: genre is keyed by
  // the provider's id so that the QueUp archive can share this table, and that
  // is not the key `media` is joined on.
  const genres = await listGenres(
    rows.map((row) => ({ provider: row.provider, providerMediaId: row.providerMediaId })),
    db,
  );
  const entries = rows.map((row) =>
    toHistoryEntry(
      row as HistoryRow,
      genres.get(trackKey(row.provider, row.providerMediaId)) ?? null,
    ),
  );
  return { entries, total: counted?.total ?? 0 };
}

/** One station's played requests, or every station's when it is null. */
function inStation(stationId: string | null) {
  return stationId === null ? undefined : eq(queueItems.stationId, stationId);
}

export async function listJammers(
  limit = 100,
  period: StatsPeriod = ALL_TIME,
  db: Database = getDatabase(),
  stationId: string | null = null,
): Promise<SelectorStats[]> {
  const totals = voteTotals();
  const scoreExpression = totals.score;
  const rows = await db
    .select({
      userId: users.id,
      username: users.username,
      avatarUrl: users.avatarUrl,
      role: users.role,
      team: users.team,
      flair: users.flair,
      topEmote: users.topEmote,
      plays: countDistinct(queueItems.id).mapWith(Number),
      ...totals,
    })
    .from(queueItems)
    .innerJoin(users, eq(queueItems.requestedByUserId, users.id))
    .leftJoin(votes, eq(queueItems.id, votes.queueItemId))
    .where(
      and(
        isPlay(),
        withinPeriod(queueItems.startedAt, period),
        inStation(stationId),
      ),
    )
    .groupBy(users.id, users.username, users.avatarUrl, users.role, users.team, users.flair, users.topEmote)
    .orderBy(desc(scoreExpression), desc(countDistinct(queueItems.id)))
    .limit(limit);

  return rows.map((row) => ({
    user: {
      id: row.userId,
      username: row.username,
      avatarUrl: row.avatarUrl,
      role: row.role,
      flair: row.flair,
      topEmote: row.topEmote,
      team: row.team,
    },
    plays: row.plays,
    upvotes: row.upvotes,
    downvotes: row.downvotes,
    score: row.score,
  }));
}

/**
 * What a station's plays (or every station's, for null) are right now, in one small
 * read: votes land only on the track on air and a play counts once it ends, so the
 * count, latest end and highest id of its plays move only when a play ends or one is
 * taken away, which is when anything counted from them can change.
 */
async function playsMark(db: Database, stationId: string | null): Promise<string> {
  const [row] = await db
    .select({
      mark: sql<string>`count(*) || '/' || coalesce(max(${queueItems.finishedAt})::text, '') || '/' || coalesce(max(${queueItems.id}::text), '')`,
    })
    .from(queueItems)
    .where(and(isPlay(), stationId === null ? undefined : eq(queueItems.stationId, stationId)));
  return row?.mark ?? '';
}

/**
 * Something counted from the plays, kept in memory under [key] while its plays are
 * the same (`playsMark`). Names, flairs, teams and genre labels can change too, so
 * it's counted again after five minutes regardless.
 */
const kept = new Map<string, { mark: string; at: number; value: unknown }>();
const KEPT_MS = 5 * 60_000;
async function keptWhilePlaysAreSame<T>(
  db: Database,
  key: string,
  stationId: string | null,
  count: () => Promise<T>,
): Promise<T> {
  // Only the site's own database is kept: a test hands in its own and empties it between cases.
  if (db !== getDatabase()) return count();
  const mark = await playsMark(db, stationId);
  const held = kept.get(key);
  if (held && held.mark === mark && Date.now() - held.at < KEPT_MS) return held.value as T;
  const value = await count();
  kept.set(key, { mark, at: Date.now(), value });
  return value;
}

/** A station's top jammers for its snapshot, which every open station page asks for every few seconds. */
export async function stationTopJammers(
  stationId: string,
  db: Database = getDatabase(),
): Promise<SelectorStats[]> {
  return keptWhilePlaysAreSame(db, `jammers/${stationId}`, stationId, () => listJammers(10, undefined, db, stationId));
}

/**
 * The tracks the station has actually reached, most played first (a play as
 * `isPlay` has it: skipped part-way counts too).
 */
export async function listTopTracks(
  limit = 100,
  period: StatsPeriod = ALL_TIME,
  db: Database = getDatabase(),
  stationId: string | null = null,
): Promise<TrackStats[]> {
  const playExpression = countDistinct(queueItems.id).mapWith(Number);
  const totals = voteTotals();
  const scoreExpression = totals.score;
  const rows = await db
    .select({
      id: media.id,
      provider: media.provider,
      providerMediaId: media.providerMediaId,
      providerArtistId: media.providerArtistId,
      canonicalUrl: media.canonicalUrl,
      title: media.title,
      artist: media.artist,
      durationSeconds: media.durationSeconds,
      thumbnailUrl: media.thumbnailUrl,
      plays: playExpression,
      ...totals,
    })
    .from(queueItems)
    .innerJoin(media, eq(queueItems.mediaId, media.id))
    .leftJoin(votes, eq(queueItems.id, votes.queueItemId))
    .where(
      and(
        isPlay(),
        withinPeriod(queueItems.startedAt, period),
        inStation(stationId),
      ),
    )
    .groupBy(media.id)
    .orderBy(desc(playExpression), desc(scoreExpression))
    .limit(limit);

  return rows.map(({ plays, upvotes, downvotes, score, ...media }) => ({
    media,
    plays,
    upvotes,
    downvotes,
    score,
  }));
}

async function teamStats(
  db: Database,
  period: StatsPeriod,
  stationId: string | null,
): Promise<TeamStats[]> {
  const totals = voteTotals();
  const rows = await db
    .select({
      team: users.team,
      // Site-wide, everyone with an account is a member. For one station it is
      // whoever has had a track play there, since an account belongs to no
      // station of its own.
      members: (stationId === null
        ? countDistinct(users.id)
        : countDistinct(queueItems.requestedByUserId)
      ).mapWith(Number),
      plays: countDistinct(queueItems.id).mapWith(Number),
      ...totals,
    })
    .from(users)
    .leftJoin(
      queueItems,
      and(
        eq(queueItems.requestedByUserId, users.id),
        isPlay(),
        withinPeriod(queueItems.startedAt, period),
        inStation(stationId),
      ),
    )
    .leftJoin(votes, eq(votes.queueItemId, queueItems.id))
    .groupBy(users.team);

  const byTeam = new Map(rows.map((row) => [row.team ?? 'unassigned', row]));
  return (['pepe', 'yee', 'unassigned'] as const).map((team) => {
    const row = byTeam.get(team);
    return {
      team,
      members: row?.members ?? 0,
      plays: row?.plays ?? 0,
      upvotes: row?.upvotes ?? 0,
      downvotes: row?.downvotes ?? 0,
      score: row?.score ?? 0,
    };
  });
}

/**
 * The stats page for one station, or for every station on the site when
 * `station` is null. The QueUp archive is not in it: it has a page of its own
 * (`getArchiveStats`), since its names and votes are another site's.
 */
export async function getCommunityStats(
  db: Database = getDatabase(),
  period: StatsPeriod = ALL_TIME,
  station: { id: string; slug: string; name: string } | null = null,
): Promise<CommunityStats> {
  // About 0.7 s of counting, so kept per station and period while its plays are the same.
  return keptWhilePlaysAreSame(db, `stats/${station?.slug ?? '*'}/${period.year}/${period.month}`, station?.id ?? null, () =>
    countCommunityStats(db, period, station),
  );
}

async function countCommunityStats(
  db: Database,
  period: StatsPeriod,
  station: { id: string; slug: string; name: string } | null,
): Promise<CommunityStats> {
  const stationId = station?.id ?? null;
  const inThisStation = stationId === null ? sql`` : sql`and station_id = ${stationId}`;
  const [jammers, teams, tracks, genres, periods] = await Promise.all([
    listJammers(100, period, db, stationId),
    teamStats(db, period, stationId),
    listTopTracks(100, period, db, stationId),
    getGenreStats(db, TOP_GENRES, period, stationId, 'here'),
    periodsIn(db, sql`select started_at as played from queue_items where status in ('played', 'skipped') and hidden_at is null ${inThisStation}`),
  ]);
  return {
    totals: {
      members: teams.reduce((total, team) => total + team.members, 0),
      tracksPlayed: teams.reduce((total, team) => total + team.plays, 0),
      votes: teams.reduce((total, team) => total + team.upvotes + team.downvotes, 0),
    },
    jammers,
    teams,
    tracks,
    genres,
    period,
    station: station ? { slug: station.slug, name: station.name } : null,
    periods,
  };
}

export async function getUserProfile(
  username: string,
  viewerId: string | null = null,
  db: Database = getDatabase(),
): Promise<UserProfile> {
  const [user] = await db
    .select({
      id: users.id,
      username: users.username,
      avatarUrl: users.avatarUrl,
      role: users.role,
      team: users.team,
      flair: users.flair,
      topEmote: users.topEmote,
      joinedAt: users.createdAt,
      lastSeenAt: users.lastSeenAt,
      chatCheckedAt: users.chatCheckedAt,
    })
    .from(users)
    .where(sql`lower(${users.username}) = lower(${username})`)
    .limit(1);

  if (!user) {
    throw new CommunityError('PROFILE_NOT_FOUND', 'No listener has used that username.', 404);
  }

  const [summaryRows, historyRows] = await Promise.all([
    db
      .select({
        requests: countDistinct(queueItems.id).mapWith(Number),
        plays: sql<number>`count(distinct ${queueItems.id}) filter (where ${isPlay()})`.mapWith(Number),
        played: sql<number>`count(distinct ${queueItems.id}) filter (where ${queueItems.status} = 'played')`.mapWith(Number),
        skipped: sql<number>`count(distinct ${queueItems.id}) filter (where ${queueItems.status} = 'skipped')`.mapWith(Number),
        ...voteTotals(),
      })
      .from(queueItems)
      .leftJoin(votes, eq(votes.queueItemId, queueItems.id))
      .where(eq(queueItems.requestedByUserId, user.id))
      .then(([row]) => row),
    db
      .select(historySelection())
      .from(queueItems)
      .innerJoin(media, eq(queueItems.mediaId, media.id))
      .innerJoin(users, eq(queueItems.requestedByUserId, users.id))
      .innerJoin(stations, eq(queueItems.stationId, stations.id))
      .where(and(eq(queueItems.requestedByUserId, user.id), isPlay()))
      .orderBy(desc(queueItems.startedAt), desc(queueItems.id))
      .limit(100),
  ]);

  const summary = summaryRows ?? {
    requests: 0,
    plays: 0,
    played: 0,
    skipped: 0,
    upvotes: 0,
    downvotes: 0,
    score: 0,
  };
  const voteCount = summary.upvotes + summary.downvotes;

  const stationUser: StationUser = {
    id: user.id,
    username: user.username,
    avatarUrl: user.avatarUrl,
    role: user.role,
    team: user.team,
    flair: user.flair,
    topEmote: user.topEmote,
  };

  return {
    user: stationUser,
    joinedAt: user.joinedAt.toISOString(),
    lastSeenAt: user.lastSeenAt.toISOString(),
    isSelf: viewerId === user.id,
    chatCheckedAt: user.chatCheckedAt?.toISOString() ?? null,
    stats: {
      ...summary,
      averageVotesPerPlay: summary.plays > 0 ? voteCount / summary.plays : 0,
      averageScorePerPlay: summary.plays > 0 ? summary.score / summary.plays : 0,
    },
    history: historyRows.map((row) => toHistoryEntry(row as HistoryRow)),
  };
}
