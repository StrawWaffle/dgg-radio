import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import {
  MAX_IMPORT_TRACKS,
  type MediaProvider,
  type ApiErrorDetail,
  type QueueItem,
  type QueueMovePlan,
  type QueuePlacement,
  type PublicRule,
  type QueueNotice,
  type StationLink,
  stationLinkSchema,
  QUEUE_TIMER_MAX_MINUTES,
  type StationMedia,
  type PreviousTrack,
  type StationListeners,
  type StationSnapshot,
  type TrackSkip,
  type StationUser,
} from '../shared/contracts';
import type { AuthenticatedUser } from './auth';
import { getDatabase, type Database } from './db/client';
import {
  media,
  moderationActions,
  queueItems,
  stations,
  stationSeats,
  stationSettings,
  stationState,
  users,
  votes,
} from './db/schema';
import { getEnv } from './env';
import { stationTopJammers } from './community';
import { usersWithSocket } from './presence';
import { lastChatMessageAt } from './chat-activity';
import { randomInt } from 'node:crypto';
import { durationLimit, formatDuration } from '../shared/duration';
import { enrichTrack } from './enrichment';
import { nowPlayingGenres } from './genre';
import {
  cachedLinks,
  inspectManyCached,
  inspectMediaCached,
  lookupKey,
  lookupMediaCached,
} from './media-cache';
import { recordLookupUsage } from './lookup-usage';
import { MAIN_STATION_ID, stationOwnerName, stationRoleOf, tunedStationOf } from './stations';
import { queueJobFor } from './queue-job-registry';
import {
  addRuleEntry,
  assertCanEditRules,
  canEditRule,
  describeBlock,
  findBlockingRules,
  listActiveRules,
  stationsEnforcing,
} from './rules';
import {
  listPlaylistTrackUrls,
  MediaLookupError,
  parsePlaylistUrl,
  type MediaMetadata,
} from './media';

const STATION_LOCK_ID = 1_349_922;
/** A single import is capped so one link cannot bury the station in one person's queue. */

/** How close to the end a track must be before a hidden requester is revealed. */
const REVEAL_REQUESTER_WITHIN_SECONDS = 15;

/**
 * How close to the end of the playing track an idle seat holder who is next
 * gets asked "Keep my spot?", so they can answer before their turn comes.
 */
const STILL_HERE_LEAD_SECONDS = 60;

export class StationError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400,
    /** What the page can act on besides the message: the queue item it is about. */
    public readonly detail?: ApiErrorDetail,
  ) {
    super(message);
    this.name = 'StationError';
  }
}

type QueueStatus = QueueItem['status'];

/** Either the pool or an open transaction on it. */
type Executor = Database | Parameters<Parameters<Database['transaction']>[0]>[0];

interface QueueRow {
  id: string;
  status: QueueStatus;
  position: number;
  rotationSeq: number | null;
  requestedAt: Date;
  startedAt: Date | null;
  requesterLastPlayedAt: Date | null;
  requesterLastActiveAt: Date;
  media: StationMedia;
  requestedBy: StationUser;
}

function queueRowSelection() {
  return {
    id: queueItems.id,
    status: queueItems.status,
    position: queueItems.position,
    rotationSeq: stationSeats.seq,
    requestedAt: queueItems.requestedAt,
    startedAt: queueItems.startedAt,
    requesterLastPlayedAt: users.lastPlayedAt,
    requesterLastActiveAt: users.lastActiveAt,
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
  };
}

function toQueueRow(row: ReturnType<typeof queueRowSelection> extends never ? never : any): QueueRow {
  return {
    id: row.id,
    status: row.status,
    position: row.position,
    rotationSeq: row.rotationSeq,
    requestedAt: row.requestedAt,
    startedAt: row.startedAt,
    requesterLastPlayedAt: row.requesterLastPlayedAt,
    requesterLastActiveAt: row.requesterLastActiveAt,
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
  };
}

export async function ensureStationExists(stationId: string, db: Database = getDatabase()): Promise<void> {
  await db.insert(stationSettings).values({ stationId }).onConflictDoNothing();
  await db.insert(stationState).values({ stationId }).onConflictDoNothing();
}

/** Every station, for the clock to tick. There are few enough to visit each second. */
export async function listStationIds(db: Database = getDatabase()): Promise<string[]> {
  const rows = await db.select({ stationId: stationState.stationId }).from(stationState);
  return rows.map(({ stationId }) => stationId);
}

export async function bumpRevision(stationId: string, db: Executor): Promise<void> {
  await db
    .update(stationState)
    .set({ revision: sql`${stationState.revision} + 1`, updatedAt: new Date() })
    .where(eq(stationState.stationId, stationId));
}

/**
 * Serialises queue transitions within one station. Stations never wait on each
 * other, so the lock is keyed by the station as well as by this module.
 */
async function lockStation(stationId: string, transaction: Executor): Promise<void> {
  await transaction.execute(sql`select pg_advisory_xact_lock(${STATION_LOCK_ID}, hashtext(${stationId}))`);
}

/** A queue item joined to its track, its requester, and their seat in its station. */
function selectQueueRows(db: Executor) {
  return db
    .select(queueRowSelection())
    .from(queueItems)
    .innerJoin(media, eq(queueItems.mediaId, media.id))
    .innerJoin(users, eq(queueItems.requestedByUserId, users.id))
    .leftJoin(
      stationSeats,
      and(eq(stationSeats.userId, queueItems.requestedByUserId), eq(stationSeats.stationId, queueItems.stationId)),
    );
}

async function activeQueueRows(stationId: string, db: Executor): Promise<QueueRow[]> {
  const rows = await selectQueueRows(db).where(
    and(eq(queueItems.stationId, stationId), inArray(queueItems.status, ['queued', 'playing'])),
  );
  return rows.map(toQueueRow);
}

/**
 * Seats whose holder has not been seen on the site for the station's away
 * grace, with whether they are also past its removal time. Across every
 * station, or one. Whether they have the station open on a socket is the
 * caller's to check (`awayIn`), since the sockets are in memory.
 */
async function staleSeats(db: Executor, stationId?: string) {
  return db
    .select({
      userId: stationSeats.userId,
      stationId: stationSeats.stationId,
      dueForRemoval: sql<boolean>`${stationSettings.awayRemovalMinutes} > 0
        and ${users.lastSeenAt} < now() - make_interval(mins => ${stationSettings.awayRemovalMinutes})`,
    })
    .from(stationSeats)
    .innerJoin(users, eq(users.id, stationSeats.userId))
    .innerJoin(stationSettings, eq(stationSettings.stationId, stationSeats.stationId))
    .where(
      and(
        stationId === undefined ? undefined : eq(stationSeats.stationId, stationId),
        sql`${users.lastSeenAt} < now() - make_interval(mins => ${stationSettings.awayGraceMinutes})`,
      ),
    );
}

/**
 * A seat holder is away from a station when they have no socket open on it
 * and the site has not seen them (`users.last_seen_at`, which every snapshot
 * they load moves on) for the station's grace.
 */
function awayIn<T extends { userId: string; stationId: string }>(seats: T[]): T[] {
  const sockets = new Map<string, ReadonlySet<string>>();
  return seats.filter(({ userId, stationId }) => {
    if (!sockets.has(stationId)) sockets.set(stationId, usersWithSocket(stationId));
    return !sockets.get(stationId)!.has(userId);
  });
}

/** Who holds a seat in this station and is away from it now. */
export async function awaySeatHolders(stationId: string, db: Executor = getDatabase()): Promise<Set<string>> {
  return new Set(awayIn(await staleSeats(db, stationId)).map(({ userId }) => userId));
}

/**
 * When someone last did something: their last change on the site
 * (`users.last_active_at`), or their last public destiny.gg chat message when
 * the station counts chat and the chat follower saw one (memory only).
 */
function lastActivity(lastActiveAt: Date, username: string, countChat: boolean): Date {
  const chat = countChat ? lastChatMessageAt(username) : null;
  return chat !== null && chat > lastActiveAt ? chat : lastActiveAt;
}

/** A seat holder asked "Keep my spot?" who has not answered. Open until `expiresAt`, passed over after. */
interface StillHerePrompt {
  userId: string;
  stationId: string;
  expiresAt: Date;
  /** The station's away removal time, counted from `expiresAt`; 0 never removes. */
  removalMinutes: number;
}

/**
 * Every unanswered "Keep my spot?" in one station, or across every station.
 * Anything they did after being asked answers it: answering itself, any other
 * change (which also clears the column), or a chat message where chat counts.
 * A station with the check off (AFK time 0) has none.
 */
async function unansweredPrompts(db: Executor, stationId?: string): Promise<StillHerePrompt[]> {
  const rows = await db
    .select({
      userId: stationSeats.userId,
      stationId: stationSeats.stationId,
      askedAt: stationSeats.stillHereAskedAt,
      lastActiveAt: users.lastActiveAt,
      username: users.username,
      answerMinutes: stationSettings.stillHereAnswerMinutes,
      countChat: stationSettings.countChatActivity,
      removalMinutes: stationSettings.awayRemovalMinutes,
    })
    .from(stationSeats)
    .innerJoin(users, eq(users.id, stationSeats.userId))
    .innerJoin(stationSettings, eq(stationSettings.stationId, stationSeats.stationId))
    .where(
      and(
        stationId === undefined ? undefined : eq(stationSeats.stationId, stationId),
        isNotNull(stationSeats.stillHereAskedAt),
        sql`${stationSettings.afkMinutes} > 0`,
        sql`${users.lastActiveAt} < ${stationSeats.stillHereAskedAt}`,
      ),
    );
  return rows
    .map((row) => ({ row, last: lastActivity(row.lastActiveAt, row.username, row.countChat) }))
    .filter(({ row, last }) => last < row.askedAt!)
    .map(({ row }) => ({
      userId: row.userId,
      stationId: row.stationId,
      expiresAt: new Date(row.askedAt!.getTime() + row.answerMinutes * 60_000),
      removalMinutes: row.removalMinutes,
    }));
}

/**
 * Who the rotation passes over in this station now: the away, and those asked
 * "Keep my spot?" who haven't answered, whether the question is still open or
 * has run out. `marked` is who the station queue shows as away: the away and
 * those whose question ran out.
 */
async function passedOverSeatHolders(stationId: string, db: Executor) {
  const [away, prompts] = await Promise.all([awaySeatHolders(stationId, db), unansweredPrompts(db, stationId)]);
  const now = Date.now();
  const expired = prompts.filter(({ expiresAt }) => expiresAt.getTime() <= now).map(({ userId }) => userId);
  return {
    passed: new Set([...away, ...prompts.map(({ userId }) => userId)]),
    marked: new Set([...away, ...expired]),
    prompts,
  };
}

/**
 * The longest track this station plays now (`durationLimit`), and the people
 * in its queue it counts: seat holders not passed over (`passed`).
 */
async function currentDurationLimit(
  stationId: string,
  passed: ReadonlySet<string>,
  db: Executor,
): Promise<{ seconds: number; people: number }> {
  const [[settings], seats] = await Promise.all([
    db
      .select({
        maxDurationSeconds: stationSettings.maxDurationSeconds,
        shortestDurationSeconds: stationSettings.shortestDurationSeconds,
      })
      .from(stationSettings)
      .where(eq(stationSettings.stationId, stationId)),
    db.select({ userId: stationSeats.userId }).from(stationSeats).where(eq(stationSeats.stationId, stationId)),
  ]);
  const people = seats.filter(({ userId }) => !passed.has(userId)).length;
  if (!settings) return { seconds: Number.MAX_SAFE_INTEGER, people };
  return {
    seconds: durationLimit(settings.maxDurationSeconds, settings.shortestDurationSeconds, people),
    people,
  };
}

/** The AFK check's settings, read on their own for the clock's sake. */
async function afkSettings(stationId: string, db: Executor) {
  const [settings] = await db
    .select({ afkMinutes: stationSettings.afkMinutes, countChatActivity: stationSettings.countChatActivity })
    .from(stationSettings)
    .where(eq(stationSettings.stationId, stationId));
  return settings ?? { afkMinutes: 0, countChatActivity: false };
}

/** Whether a seat holder has done nothing for the station's AFK time. Never, with the check off. */
function isIdle(row: QueueRow, settings: { afkMinutes: number; countChatActivity: boolean }): boolean {
  if (settings.afkMinutes === 0) return false;
  const last = lastActivity(row.requesterLastActiveAt, row.requestedBy.username, settings.countChatActivity);
  return last.getTime() < Date.now() - settings.afkMinutes * 60_000;
}

/** Opens "Keep my spot?" for a seat holder, which passes over their turn until they answer. */
async function askStillHere(stationId: string, userId: string, db: Database): Promise<void> {
  await db.transaction(async (transaction) => {
    await lockStation(stationId, transaction);
    await transaction
      .update(stationSeats)
      .set({ stillHereAskedAt: sql`now()` })
      .where(and(eq(stationSeats.userId, userId), eq(stationSeats.stationId, stationId)));
    await bumpRevision(stationId, transaction);
  });
}

/**
 * Run by the clock while a track has its last minute to go: asks whoever is
 * next whether they are still here, if they have been idle for the station's
 * AFK time. Someone away is never asked (they are passed over already), nor is
 * whoever is playing now. Says whether it asked.
 */
async function askNextIfIdle(stationId: string, playingUserId: string, db: Database): Promise<boolean> {
  const settings = await afkSettings(stationId, db);
  if (settings.afkMinutes === 0) return false;
  const next = await nextQueuedRow(stationId, db, new Set([playingUserId]));
  if (!next?.here || !isIdle(next.row, settings)) return false;
  await askStillHere(stationId, next.row.requestedBy.id, db);
  return true;
}

/**
 * Someone changed something on the site (a vote, a request, a queue or
 * playlist edit, answering "Keep my spot?"): the time is their last activity,
 * and it answers a "Keep my spot?" put to them, putting them back in turn.
 * Says which station's question it answered, if any, for its sockets to hear.
 */
export async function recordActivity(userId: string, db: Database = getDatabase()): Promise<string | null> {
  await db.update(users).set({ lastActiveAt: sql`now()` }).where(eq(users.id, userId));
  const [answered] = await db
    .update(stationSeats)
    .set({ stillHereAskedAt: null })
    .where(and(eq(stationSeats.userId, userId), isNotNull(stationSeats.stillHereAskedAt)))
    .returning({ stationId: stationSeats.stationId });
  if (!answered) return null;
  await bumpRevision(answered.stationId, db);
  return answered.stationId;
}

/**
 * Lowercase usernames of the seat holders in stations that count chatting as
 * activity, for the chat follower to note their public messages by.
 */
export async function chatCountedSeatHolders(db: Database = getDatabase()): Promise<string[]> {
  const rows = await db
    .select({ username: users.username })
    .from(stationSeats)
    .innerJoin(users, eq(users.id, stationSeats.userId))
    .innerJoin(stationSettings, eq(stationSettings.stationId, stationSeats.stationId))
    .where(and(eq(stationSettings.countChatActivity, true), sql`${stationSettings.afkMinutes} > 0`));
  return rows.map(({ username }) => username.toLowerCase());
}

/**
 * The first track of whoever is at the front of the rotation and here, and
 * whether they are. An away seat holder, or one asked "Keep my spot?" who
 * hasn't answered, is passed over without losing their place, so they play
 * next once they are back. When everyone waiting is passed over, the front
 * seat plays anyway (`here` false), as it would with nobody away: the station
 * keeps going for whoever is listening without a seat, and removal clears the
 * seats in time. `also` passes over more people, such as whoever is playing.
 *
 * A track longer than the station's limit for now (`currentDurationLimit`)
 * waits in its queue: their first track that fits plays instead, and someone
 * with none that fits keeps their place until the queue is smaller. When no
 * waiting track fits at all, the limit is let go rather than the station
 * falling silent.
 */
async function nextQueuedRow(
  stationId: string,
  db: Database,
  also: ReadonlySet<string> = new Set(),
): Promise<{ row: QueueRow; here: boolean } | null> {
  const passed = (await passedOverSeatHolders(stationId, db)).passed;
  const limit = await currentDurationLimit(stationId, passed, db);
  const away = [...new Set([...passed, ...also])];
  const first = (fitting: boolean) =>
    selectQueueRows(db)
      .where(
        and(
          eq(queueItems.stationId, stationId),
          eq(queueItems.status, 'queued'),
          isNotNull(stationSeats.seq),
          fitting ? lte(media.durationSeconds, limit.seconds) : undefined,
        ),
      )
      .orderBy(
        // Present seats first. With nobody away there is nothing to sort by.
        ...(away.length > 0 ? [asc(inArray(queueItems.requestedByUserId, away))] : []),
        asc(stationSeats.seq),
        asc(queueItems.position),
        asc(queueItems.requestedAt),
      )
      .limit(1)
      .then(([row]) => row);
  const row = (await first(true)) ?? (await first(false));
  return row ? { row: toQueueRow(row), here: !away.includes(row.requesterId) } : null;
}

async function hasQueuedTracks(userId: string, db: Executor): Promise<boolean> {
  const [{ count }] = await db
    .select({ count: sql<number>`count(*)`.mapWith(Number) })
    .from(queueItems)
    .where(and(eq(queueItems.requestedByUserId, userId), eq(queueItems.status, 'queued')));
  return count > 0;
}

/**
 * The one station someone can queue in for now, if any. A seat is held from
 * the first queued track until the last one has played, so while they have one
 * it is the seat's station. Someone who left a station has no seat, and their
 * waiting tracks stay in the station they left until they join one again.
 */
async function queueStationOf(userId: string, db: Executor): Promise<string | null> {
  const [seat] = await db
    .select({ stationId: stationSeats.stationId })
    .from(stationSeats)
    .where(eq(stationSeats.userId, userId));
  if (seat) return seat.stationId;
  const [row] = await db
    .select({ stationId: queueItems.stationId })
    .from(queueItems)
    .where(and(eq(queueItems.requestedByUserId, userId), eq(queueItems.status, 'queued')))
    .limit(1);
  return row?.stationId ?? null;
}

/** Joins the back of the rotation, unless already waiting somewhere in it. */
async function joinRotation(userId: string, stationId: string, db: Executor): Promise<void> {
  await db.insert(stationSeats).values({ userId, stationId }).onConflictDoNothing();
}

function leaveRotation(userId: string, db: Executor) {
  return db.delete(stationSeats).where(eq(stationSeats.userId, userId));
}

/**
 * Called once a person's track is done with. They go to the back if they still
 * have something queued, and otherwise leave the rotation until they queue again.
 */
async function cycleRotation(userId: string, db: Executor): Promise<void> {
  if (await hasQueuedTracks(userId, db)) {
    await db
      .update(stationSeats)
      .set({ seq: sql`nextval('dj_rotation_seq')` })
      .where(eq(stationSeats.userId, userId));
  } else {
    await leaveRotation(userId, db);
  }
}

/** Leaves the rotation once nothing is left waiting. */
async function leaveRotationIfEmpty(userId: string, db: Executor): Promise<void> {
  if (!(await hasQueuedTracks(userId, db))) await leaveRotation(userId, db);
}

/** The station a queue item belongs to, or a 404 when there is no such item. */
export async function stationOfQueueItem(
  queueItemId: string,
  db: Database = getDatabase(),
): Promise<string> {
  const [item] = await db
    .select({ stationId: queueItems.stationId })
    .from(queueItems)
    .where(eq(queueItems.id, queueItemId));
  if (!item) throw new StationError('QUEUE_ITEM_NOT_FOUND', 'That queue item does not exist.', 404);
  return item.stationId;
}

async function getSettings(stationId: string, db: Database) {
  await ensureStationExists(stationId, db);
  const [settings] = await db
    .select({
      description: stationSettings.description,
      maxDurationSeconds: stationSettings.maxDurationSeconds,
      shortestDurationSeconds: stationSettings.shortestDurationSeconds,
      repeatCooldownSeconds: stationSettings.repeatCooldownSeconds,
      targetCountry: stationSettings.targetCountry,
      skipMode: stationSettings.skipMode,
      skipDownvotes: stationSettings.skipDownvotes,
      skipRatioPercent: stationSettings.skipRatioPercent,
      revealRequester: stationSettings.revealRequester,
      headerLinkLabel: stationSettings.headerLinkLabel,
      headerLinkUrl: stationSettings.headerLinkUrl,
      awayGraceMinutes: stationSettings.awayGraceMinutes,
      awayRemovalMinutes: stationSettings.awayRemovalMinutes,
      afkMinutes: stationSettings.afkMinutes,
      stillHereAnswerMinutes: stationSettings.stillHereAnswerMinutes,
      countChatActivity: stationSettings.countChatActivity,
    })
    .from(stationSettings)
    .where(eq(stationSettings.stationId, stationId));
  if (!settings) throw new StationError('STATION_NOT_READY', 'The station has not been initialized.', 500);
  const { headerLinkLabel, headerLinkUrl, ...rest } = settings;
  return {
    ...rest,
    headerLink:
      headerLinkLabel !== null && headerLinkUrl !== null ? { label: headerLinkLabel, url: headerLinkUrl } : null,
  };
}

async function assertRepeatCooldownPassed(
  stationId: string,
  provider: MediaMetadata['provider'],
  providerMediaId: string,
  cooldownSeconds: number,
  db: Database,
  options: { excludeQueueItemId?: string; now?: Date } = {},
): Promise<void> {
  // At playback the copy being checked is excluded: it is the one about to play.
  const atPlayback = options.excludeQueueItemId !== undefined;
  const conditions = [
    eq(queueItems.stationId, stationId),
    eq(media.provider, provider),
    eq(media.providerMediaId, providerMediaId),
    isNotNull(queueItems.startedAt),
  ];
  if (options.excludeQueueItemId) {
    conditions.push(ne(queueItems.id, options.excludeQueueItemId));
  }

  const [previous] = await db
    .select({ startedAt: queueItems.startedAt })
    .from(queueItems)
    .innerJoin(media, eq(queueItems.mediaId, media.id))
    .where(and(...conditions))
    .orderBy(desc(queueItems.startedAt))
    .limit(1);
  if (!previous?.startedAt) return;

  const now = options.now ?? new Date();
  const elapsedMilliseconds = now.getTime() - previous.startedAt.getTime();
  const remainingMilliseconds = cooldownSeconds * 1_000 - elapsedMilliseconds;
  if (remainingMilliseconds <= 0) return;

  const elapsedMinutes = Math.floor(Math.max(0, elapsedMilliseconds) / 60_000);
  const elapsed =
    elapsedMinutes < 1
      ? 'less than a minute ago'
      : `${elapsedMinutes} minute${elapsedMinutes === 1 ? '' : 's'} ago`;
  const remainingMinutes = Math.ceil(remainingMilliseconds / 60_000);
  throw new StationError(
    'TRACK_RECENTLY_PLAYED',
    atPlayback
      ? `That track played ${elapsed}, so it came out of your queue.`
      : `That track played ${elapsed}. Try again in ${remainingMinutes} minute${remainingMinutes === 1 ? '' : 's'}.`,
  );
}

async function validateForPlayback(
  stationId: string,
  candidate: QueueRow,
  maxDurationSeconds: number,
  repeatCooldownSeconds: number,
  targetCountry: string,
  db: Database,
): Promise<MediaMetadata> {
  const checked = await lookupMediaCached(candidate.media.canonicalUrl, targetCountry, db);
  if (checked.durationSeconds > maxDurationSeconds) {
    throw new StationError('TRACK_TOO_LONG', `Tracks can be up to ${formatDuration(maxDurationSeconds)} long.`);
  }
  const blocking = await findBlockingRules(stationId, checked, db);
  if (blocking.length > 0) {
    throw new StationError('MEDIA_BLOCKED', `This track breaks ${describeBlock(blocking)}.`);
  }
  await assertRepeatCooldownPassed(
    stationId,
    checked.provider,
    checked.providerMediaId,
    repeatCooldownSeconds,
    db,
    { excludeQueueItemId: candidate.id },
  );
  return checked;
}

export async function startNextTrack(
  stationId: string,
  db: Database = getDatabase(),
): Promise<boolean> {
  const settings = await getSettings(stationId, db);

  for (;;) {
    const [state] = await db
      .select({ currentQueueItemId: stationState.currentQueueItemId, onAir: stationState.onAir })
      .from(stationState)
      .where(eq(stationState.stationId, stationId));
    if (state?.currentQueueItemId || !state?.onAir) return false;

    const next = await nextQueuedRow(stationId, db);
    if (!next) return false;
    const candidate = next.row;

    // Idle with nobody having asked yet, as when a skip ends a track before its
    // last minute: ask now, and let the next one here play meanwhile. With
    // nobody else here, holding the turn would stall the station, so they play.
    if (next.here && isIdle(candidate, settings)) {
      const other = await nextQueuedRow(stationId, db, new Set([candidate.requestedBy.id]));
      if (other?.here) {
        await askStillHere(stationId, candidate.requestedBy.id, db);
        continue;
      }
    }

    let checked: MediaMetadata;
    try {
      checked = await validateForPlayback(
        stationId,
        candidate,
        settings.maxDurationSeconds,
        settings.repeatCooldownSeconds,
        settings.targetCountry,
        db,
      );
    } catch (error) {
      if (error instanceof MediaLookupError && error.status >= 500) return false;
      let message = error instanceof Error ? error.message : 'Automatic playback check failed.';
      // The seat turns only when a track plays, so the turn stays theirs and
      // their next waiting track takes it.
      const [{ more }] = await db
        .select({ more: sql<number>`count(*)`.mapWith(Number) })
        .from(queueItems)
        .where(
          and(
            eq(queueItems.requestedByUserId, candidate.requestedBy.id),
            eq(queueItems.status, 'queued'),
            ne(queueItems.id, candidate.id),
          ),
        );
      if (more > 0) message += ' Your next track took its turn.';
      await db
        .update(queueItems)
        .set({
          status: 'removed',
          finishedAt: new Date(),
          moderationReason: `Automatic playback check: ${message}`,
          // The check writes its own message, so it is safe to hand straight
          // back to the person whose request it just dropped.
          listenerNotice: message,
        })
        .where(and(eq(queueItems.id, candidate.id), eq(queueItems.status, 'queued')));
      await leaveRotationIfEmpty(candidate.requestedBy.id, db);
      await bumpRevision(stationId, db);
      continue;
    }

    const started = await db.transaction(async (transaction) => {
      await lockStation(stationId, transaction);
      const [lockedState] = await transaction
        .select({ currentQueueItemId: stationState.currentQueueItemId })
        .from(stationState)
        .where(eq(stationState.stationId, stationId));
      if (lockedState?.currentQueueItemId) return false;

      const now = new Date();
      const [claimed] = await transaction
        .update(queueItems)
        .set({ status: 'playing', startedAt: now })
        .where(and(eq(queueItems.id, candidate.id), eq(queueItems.status, 'queued')))
        .returning({ id: queueItems.id });
      if (!claimed) return false;

      await transaction
        .update(media)
        .set({
          providerArtistId: checked.providerArtistId,
          title: checked.title,
          artist: checked.artist,
          durationSeconds: checked.durationSeconds,
          thumbnailUrl: checked.thumbnailUrl,
        })
        .where(eq(media.id, candidate.media.id));
      await transaction
        .update(users)
        .set({ lastPlayedAt: now })
        .where(eq(users.id, candidate.requestedBy.id));
      await transaction
        .update(stationState)
        .set({
          currentQueueItemId: candidate.id,
          revision: sql`${stationState.revision} + 1`,
          updatedAt: now,
        })
        .where(eq(stationState.stationId, stationId));
      return true;
    });
    return started;
  }
}

/** How a track ended: it played out, or someone ended it early (and who, but for a vote). */
export type TrackEnding = 'played' | { skippedBy: TrackSkip['kind']; userId: string | null };

export async function advanceCurrentTrack(
  stationId: string,
  ending: TrackEnding,
  reason: string | null,
  expectedQueueItemId?: string,
  db: Database = getDatabase(),
): Promise<boolean> {
  await ensureStationExists(stationId, db);
  const advanced = await db.transaction(async (transaction) => {
    await lockStation(stationId, transaction);
    const [state] = await transaction
      .select({ currentQueueItemId: stationState.currentQueueItemId })
      .from(stationState)
      .where(eq(stationState.stationId, stationId));
    if (!state?.currentQueueItemId) return false;
    if (expectedQueueItemId && state.currentQueueItemId !== expectedQueueItemId) return false;

    const now = new Date();
    const skip = ending === 'played' ? null : ending;
    const [finished] = await transaction
      .update(queueItems)
      .set({
        status: skip ? 'skipped' : 'played',
        finishedAt: now,
        moderationReason: reason,
        skippedBy: skip?.skippedBy ?? null,
        skippedByUserId: skip?.userId ?? null,
      })
      .where(eq(queueItems.id, state.currentQueueItemId))
      .returning({ requestedByUserId: queueItems.requestedByUserId });
    if (finished) await cycleRotation(finished.requestedByUserId, transaction);
    await transaction
      .update(stationState)
      .set({
        currentQueueItemId: null,
        revision: sql`${stationState.revision} + 1`,
        updatedAt: now,
      })
      .where(eq(stationState.stationId, stationId));
    return true;
  });

  if (advanced) await startNextTrack(stationId, db);
  return advanced;
}

export async function advanceIfExpired(
  stationId: string,
  db: Database = getDatabase(),
): Promise<boolean> {
  const [current] = await db
    .select({
      id: queueItems.id,
      startedAt: queueItems.startedAt,
      durationSeconds: media.durationSeconds,
      requesterId: queueItems.requestedByUserId,
    })
    .from(stationState)
    .innerJoin(queueItems, eq(stationState.currentQueueItemId, queueItems.id))
    .innerJoin(media, eq(queueItems.mediaId, media.id))
    .where(eq(stationState.stationId, stationId));

  if (!current?.startedAt) {
    return startNextTrack(stationId, db);
  }
  const left = current.startedAt.getTime() + current.durationSeconds * 1_000 - Date.now();
  if (left <= 0) return advanceCurrentTrack(stationId, 'played', null, current.id, db);
  // In the last minute, whoever is next is asked whether they are still here
  // if they have been idle, so an answer keeps their turn.
  return left <= STILL_HERE_LEAD_SECONDS * 1_000 ? askNextIfIdle(stationId, current.requesterId, db) : false;
}

/** Writes the freshest provider answer into `media` and hands back its row ID. */
async function storeMedia(metadata: MediaMetadata, db: Database): Promise<string> {
  const [stored] = await db
    .insert(media)
    .values(metadata)
    .onConflictDoUpdate({
      target: [media.provider, media.providerMediaId],
      set: {
        canonicalUrl: metadata.canonicalUrl,
        providerArtistId: metadata.providerArtistId,
        title: metadata.title,
        artist: metadata.artist,
        durationSeconds: metadata.durationSeconds,
        thumbnailUrl: metadata.thumbnailUrl,
      },
    })
    .returning({ id: media.id });
  if (!stored) throw new StationError('QUEUE_FAILED', 'The track could not be saved.', 500);

  // The first time the station sees a track, go and find out what it is. This
  // returns at once and the answer lands whenever the services get round to
  // it; nothing about queueing or playing waits on it.
  enrichTrack(
    metadata.provider,
    metadata.providerMediaId,
    metadata.title,
    metadata.artist,
    db,
  );
  return stored.id;
}

/**
 * Turns a link into a stored `media` row for the personal playlist library.
 *
 * Saving is not admission, so this runs none of the station policy `enqueueMedia`
 * enforces: no duration limit, no blocklist, no repeat cooldown, no active
 * duplicate check. A track the station refuses today can still be kept and queued
 * once the station allows it. The provider lookup is the one step that cannot be
 * skipped, because an unknown link has no title, artist, or duration until a
 * provider answers for it.
 */
export async function resolveMediaForLibrary(
  url: string,
  db: Database = getDatabase(),
): Promise<string> {
  // The library belongs to no station, so it reads the main station's region.
  const settings = await getSettings(MAIN_STATION_ID, db);
  const { metadata } = await inspectMediaCached(url, settings.targetCountry, db);
  return storeMedia(metadata, db);
}

export interface LibraryTrack {
  url: string;
  title: string;
  /** Null when the provider refused the track; `reason` then says why. */
  mediaId: string | null;
  reason: string | null;
}

/**
 * Resolves every track inside a provider playlist for the personal library.
 * Like `resolveMediaForLibrary` it stores metadata and applies no station policy,
 * so a playlist holding blocked or overlong tracks still saves in full. A track
 * the provider itself refuses comes back with a reason instead of a media ID.
 */
export async function resolvePlaylistForLibrary(
  url: string,
  db: Database = getDatabase(),
): Promise<LibraryTrack[]> {
  const settings = await getSettings(MAIN_STATION_ID, db);
  const env = getEnv();
  // Resolved within the one request, so no more than an import file's worth.
  const trackUrls = await listPlaylistTrackUrls(
    parsePlaylistUrl(url),
    { youtubeApiKey: env.YOUTUBE_API_KEY },
    MAX_IMPORT_TRACKS,
  );
  if (trackUrls.length === 0) {
    throw new StationError('PLAYLIST_EMPTY', 'That playlist has no playable tracks.');
  }

  // One parallel warm-up, so the loop below only touches the database.
  const resolved = await inspectManyCached(trackUrls, settings.targetCountry, db);

  const tracks: LibraryTrack[] = [];
  for (const trackUrl of trackUrls) {
    const found = resolved.get(trackUrl);
    if (!found || found instanceof Error) {
      tracks.push({
        url: trackUrl,
        title: trackUrl,
        mediaId: null,
        reason: found?.message ?? 'Could not be read.',
      });
      continue;
    }
    tracks.push({
      url: trackUrl,
      title: found.metadata.title,
      mediaId: await storeMedia(found.metadata, db),
      reason: null,
    });
  }
  return tracks;
}

/**
 * Whether this station takes a track: its length limit, its rules, a copy of it
 * playing here now, and the repeat cooldown. Throws the first
 * reason it would not. A request and a queue moving in both ask this.
 */
async function assertAdmissible(
  stationId: string,
  metadata: MediaMetadata,
  settings: Awaited<ReturnType<typeof getSettings>>,
  db: Database,
): Promise<void> {
  if (metadata.durationSeconds > settings.maxDurationSeconds) {
    throw new StationError('TRACK_TOO_LONG', `Tracks can be up to ${formatDuration(settings.maxDurationSeconds)} long.`);
  }

  const blocking = await findBlockingRules(stationId, metadata, db);
  if (blocking.length > 0) {
    const byArtist = blocking.find(({ entryType }) => entryType === 'artist');
    const scope = byArtist ? `${byArtist.label} is blocked` : 'That track is blocked';
    throw new StationError('MEDIA_BLOCKED', `${scope} under ${describeBlock(blocking)}.`);
  }

  // Someone else may have the same track waiting: whichever turn comes first
  // plays it, and the repeat cooldown at playback drops the later copy. Only
  // the one playing now is refused, since its copy would be dropped for sure.
  const [playing] = await db
    .select({ id: queueItems.id })
    .from(queueItems)
    .innerJoin(media, eq(queueItems.mediaId, media.id))
    .where(
      and(
        eq(media.provider, metadata.provider),
        eq(media.providerMediaId, metadata.providerMediaId),
        eq(queueItems.stationId, stationId),
        eq(queueItems.status, 'playing'),
      ),
    )
    .limit(1);
  if (playing) throw new StationError('ALREADY_PLAYING', 'That track is playing now.');

  await assertRepeatCooldownPassed(
    stationId,
    metadata.provider,
    metadata.providerMediaId,
    settings.repeatCooldownSeconds,
    db,
  );
}

/**
 * Whether this listener can add to their queue at this station at all: on air,
 * and not with tracks waiting in another station. Asked once before a whole
 * playlist goes in, so a refusal is one answer rather than one per track.
 */
export async function assertCanQueueHere(stationId: string, userId: string, db: Database = getDatabase()): Promise<void> {
  await assertOnAir(stationId, db);
  const queueStation = await queueStationOf(userId, db);
  if (queueStation !== null && queueStation !== stationId) {
    throw new StationError(
      'QUEUED_ELSEWHERE',
      'You already have tracks waiting in another station. A listener queues in one station at a time.',
      409,
    );
  }
}

/** A station's settings, for code outside this module that checks tracks against them. */
export function getSettingsFor(stationId: string, db: Database = getDatabase()) {
  return getSettings(stationId, db);
}

/** Refuses while a station is off air, which is the one thing every request path asks first. */
async function assertOnAir(stationId: string, db: Executor): Promise<void> {
  const [state] = await db
    .select({ onAir: stationState.onAir })
    .from(stationState)
    .where(eq(stationState.stationId, stationId));
  if (state && !state.onAir) {
    throw new StationError(
      'STATION_OFF_AIR',
      'This station is off air. Requests open again when it is back on air.',
      409,
    );
  }
}

/**
 * Takes a station off air or puts it back. Off air it refuses requests and
 * starts nothing new, but lets the track playing finish; back on air it picks
 * up the waiting queues where they were.
 */
export async function setOnAir(
  stationId: string,
  onAir: boolean,
  moderator: AuthenticatedUser,
  db: Database = getDatabase(),
): Promise<void> {
  await ensureStationExists(stationId, db);
  await db.transaction(async (transaction) => {
    await lockStation(stationId, transaction);
    await transaction
      .update(stationState)
      .set({ onAir, revision: sql`${stationState.revision} + 1`, updatedAt: new Date() })
      .where(eq(stationState.stationId, stationId));
    await transaction.insert(moderationActions).values({
      actorUserId: moderator.id,
      action: onAir ? 'go_on_air' : 'go_off_air',
      stationId,
      details: { stationId },
    });
  });
  if (onAir) await startNextTrack(stationId, db);
}

export async function enqueueMedia(
  stationId: string,
  url: string,
  user: AuthenticatedUser,
  db: Database = getDatabase(),
  {
    next = false,
    lookupCounted = false,
    below,
  }: QueuePlacement & {
    /** Set by a playlist job, which has already counted its lookups against the day. */
    lookupCounted?: boolean;
    /** Set by a playlist job adding next, in place of `next`: see `positionBelow`. */
    below?: BlockPlacement;
  } = {},
): Promise<{ id: string; provider: 'youtube' | 'soundcloud'; durationSeconds: number }> {
  await assertOnAir(stationId, db);
  const settings = await getSettings(stationId, db);
  const queueStation = await queueStationOf(user.id, db);
  if (queueStation !== null && queueStation !== stationId) {
    throw new StationError(
      'QUEUED_ELSEWHERE',
      'You already have tracks waiting in another station. A listener queues in one station at a time.',
      409,
    );
  }
  // A lookup that misses the cache costs the provider something; it is logged
  // for the quota monitor whether or not the track turns out playable.
  const uncached = !lookupCounted && (await cachedLinks([url], db)).size === 0;
  let metadata: MediaMetadata;
  try {
    metadata = await lookupMediaCached(url, settings.targetCountry, db);
  } finally {
    if (uncached) {
      await recordLookupUsage(
        user.id,
        { checks: 1, youtubeUnits: lookupKey(url)?.startsWith('youtube:') ? 1 : 0 },
        db,
      );
    }
  }
  await assertAdmissible(stationId, metadata, settings, db);
  await assertNotInOwnQueue(user.id, metadata, db);

  const storedMediaId = await storeMedia(metadata, db);

  // The top of their queue is one before the first; the bottom one after the last.
  const [{ nextPosition }] = below
    ? [{ nextPosition: await positionBelow(user.id, below, db) }]
    : await db
        .select({
          nextPosition: (next
            ? sql<number>`coalesce(min(${queueItems.position}), 1) - 1`
            : sql<number>`coalesce(max(${queueItems.position}), -1) + 1`
          ).mapWith(Number),
        })
        .from(queueItems)
        .where(and(eq(queueItems.requestedByUserId, user.id), eq(queueItems.status, 'queued')));

  const [item] = await db
    .insert(queueItems)
    .values({ stationId, mediaId: storedMediaId, requestedByUserId: user.id, position: nextPosition })
    .returning({ id: queueItems.id });
  if (!item) throw new StationError('QUEUE_FAILED', 'The request could not be queued.', 500);

  // Adding to their queue is not joining the rotation: that is Join queue.
  // Requesting here is tuning in here, so a playlist queued next lands here too.
  await db.update(users).set({ tunedStationId: stationId }).where(eq(users.id, user.id));
  await bumpRevision(stationId, db);
  await startNextTrack(stationId, db);
  return {
    id: item.id,
    provider: metadata.provider,
    durationSeconds: metadata.durationSeconds,
  };
}

/**
 * A second copy in one person's queue is never useful, so it is refused, and
 * the answer says where the first one is so the page can show it.
 */
async function assertNotInOwnQueue(
  userId: string,
  metadata: Pick<MediaMetadata, 'provider' | 'providerMediaId'>,
  db: Executor,
): Promise<void> {
  const waiting = await db
    .select({ id: queueItems.id, provider: media.provider, providerMediaId: media.providerMediaId })
    .from(queueItems)
    .innerJoin(media, eq(queueItems.mediaId, media.id))
    .where(and(eq(queueItems.requestedByUserId, userId), eq(queueItems.status, 'queued')))
    .orderBy(asc(queueItems.position), asc(queueItems.requestedAt));
  const index = waiting.findIndex(
    (row) => row.provider === metadata.provider && row.providerMediaId === metadata.providerMediaId,
  );
  if (index === -1) return;
  throw new StationError('ALREADY_IN_YOUR_QUEUE', `That track is already in your queue, at #${index + 1}.`, 409, {
    queueItemId: waiting[index].id,
  });
}

/** Where the next track of a block added at the top of someone's queue goes. */
export interface BlockPlacement {
  /** The block's track added just before this one, or null for its first. */
  after: string | null;
  /** How many of the block's tracks are still to come, this one included. */
  room: number;
}

/**
 * A block added next keeps its own order at the top of the queue: each track
 * goes just below the one before it. The first goes above the whole queue with
 * room left below it for the rest, so the block usually costs no renumbering;
 * a reorder while it is being added closes that room, and then the tracks under
 * the slot move down one. If the track before has left the queue (it played, or
 * was taken back), the next one starts again at the top.
 */
async function positionBelow(userId: string, { after, room }: BlockPlacement, db: Executor): Promise<number> {
  const mine = and(eq(queueItems.requestedByUserId, userId), eq(queueItems.status, 'queued'));
  const [previous] = after
    ? await db.select({ position: queueItems.position }).from(queueItems).where(and(mine, eq(queueItems.id, after)))
    : [];
  if (!previous) {
    const [{ top }] = await db
      .select({ top: sql<number>`coalesce(min(${queueItems.position}), 0)`.mapWith(Number) })
      .from(queueItems)
      .where(mine);
    return top - room;
  }
  const position = previous.position + 1;
  const [taken] = await db
    .select({ id: queueItems.id })
    .from(queueItems)
    .where(and(mine, eq(queueItems.position, position)))
    .limit(1);
  if (taken) {
    await db
      .update(queueItems)
      .set({ position: sql`${queueItems.position} + 1` })
      .where(and(mine, gte(queueItems.position, position)));
  }
  return position;
}

/**
 * What moving someone's waiting tracks into this station would do: the station they
 * are queued in now, and each track with the reason this station would refuse it,
 * or null when it would come along. Nothing changes; this is the question the
 * listener is asked before they confirm.
 */
export async function planQueueMove(
  stationId: string,
  user: AuthenticatedUser,
  db: Database = getDatabase(),
): Promise<QueueMovePlan> {
  const queueStation = await queueStationOf(user.id, db);
  if (queueStation === null || queueStation === stationId) return { from: null, tracks: [] };

  const [from] = await db
    .select({ slug: stations.slug, name: stations.name })
    .from(stations)
    .where(eq(stations.id, queueStation));
  const settings = await getSettings(stationId, db);
  const waiting = await db
    .select({
      id: queueItems.id,
      provider: media.provider,
      providerMediaId: media.providerMediaId,
      providerArtistId: media.providerArtistId,
      canonicalUrl: media.canonicalUrl,
      title: media.title,
      artist: media.artist,
      durationSeconds: media.durationSeconds,
      thumbnailUrl: media.thumbnailUrl,
    })
    .from(queueItems)
    .innerJoin(media, eq(queueItems.mediaId, media.id))
    .where(and(eq(queueItems.requestedByUserId, user.id), eq(queueItems.status, 'queued')))
    .orderBy(asc(queueItems.position), asc(queueItems.requestedAt));

  const tracks: QueueMovePlan['tracks'] = [];
  for (const { id, ...metadata } of waiting) {
    let refused: string | null = null;
    try {
      await assertAdmissible(stationId, metadata, settings, db);
    } catch (error) {
      if (!(error instanceof StationError)) throw error;
      refused = error.message;
    }
    tracks.push({ queueItemId: id, title: metadata.title, artist: metadata.artist, refused });
  }
  return { from: from ?? null, tracks };
}

/**
 * Moves someone's waiting tracks into this station, in their order, and tunes
 * them in. If they were in the old station's queue they take the back of this
 * one's; if not, they join when they choose to. A track this station refuses
 * is taken out of their queue with the reason as a notice, because a listener
 * queues in one station and the old one is no longer theirs. A track already
 * playing elsewhere finishes there.
 */
export async function moveQueue(
  stationId: string,
  user: AuthenticatedUser,
  db: Database = getDatabase(),
): Promise<QueueMovePlan> {
  await assertOnAir(stationId, db);
  const plan = await planQueueMove(stationId, user, db);
  const fromStationId = await queueStationOf(user.id, db);
  if (plan.from === null || fromStationId === null) return plan;

  await db.transaction(async (transaction) => {
    // Always the same order, so two moves in opposite directions cannot each
    // hold the lock the other is waiting for.
    for (const id of [fromStationId, stationId].sort()) await lockStation(id, transaction);
    const now = new Date();
    for (const track of plan.tracks) {
      await transaction
        .update(queueItems)
        .set(
          track.refused === null
            ? { stationId }
            : {
                status: 'removed',
                finishedAt: now,
                moderationReason: `Not taken to another station: ${track.refused}`,
                listenerNotice: `Left behind when your queue moved: ${track.refused}`,
              },
        )
        .where(and(eq(queueItems.id, track.queueItemId), eq(queueItems.status, 'queued')));
    }
    // Someone in the old station's queue is in this one's, at the back; someone
    // who was not stays out until they join.
    const [seat] = await transaction
      .select({ userId: stationSeats.userId })
      .from(stationSeats)
      .where(eq(stationSeats.userId, user.id));
    await leaveRotation(user.id, transaction);
    if (seat && plan.tracks.some((track) => track.refused === null)) {
      await joinRotation(user.id, stationId, transaction);
    }
    await transaction
      .update(users)
      .set({ tunedStationId: stationId })
      .where(eq(users.id, user.id));
    await bumpRevision(fromStationId, transaction);
    await bumpRevision(stationId, transaction);
  });
  await startNextTrack(stationId, db);
  return plan;
}

/**
 * Puts someone on this station to listen, without moving anything. Refused
 * while their tracks wait in another station: those have to come along, which
 * is the queue move's job, so nobody listens to one station with tracks
 * waiting in another.
 */
export async function tuneIn(
  stationId: string,
  user: Pick<AuthenticatedUser, 'id'>,
  db: Database = getDatabase(),
): Promise<void> {
  const queueStation = await queueStationOf(user.id, db);
  if (queueStation !== null && queueStation !== stationId) {
    throw new StationError(
      'QUEUED_ELSEWHERE',
      'You have tracks waiting in another station. Move them to tune in here.',
      409,
    );
  }
  await db.update(users).set({ tunedStationId: stationId }).where(eq(users.id, user.id));
}

/**
 * Takes the back of this station's rotation, so the top of the caller's own
 * queue plays on their turn. Adding tracks never does this; it is the
 * listener's own choice. Refused with nothing queued, because the rotation
 * plays from that queue and lets go of anyone whose queue runs out.
 */
export async function joinQueue(
  stationId: string,
  user: Pick<AuthenticatedUser, 'id'>,
  db: Database = getDatabase(),
): Promise<void> {
  const [waiting] = await db
    .select({ stationId: queueItems.stationId })
    .from(queueItems)
    .where(and(eq(queueItems.requestedByUserId, user.id), eq(queueItems.status, 'queued')))
    .limit(1);
  if (!waiting) {
    throw new StationError('QUEUE_EMPTY', 'Add a track to your queue first. The queue plays from it.', 409);
  }
  if (waiting.stationId !== stationId) {
    throw new StationError(
      'QUEUED_ELSEWHERE',
      'Your tracks are waiting in another station. Move them here to join this queue.',
      409,
    );
  }
  await db.transaction(async (transaction) => {
    await lockStation(stationId, transaction);
    await joinRotation(user.id, stationId, transaction);
    await transaction.update(users).set({ tunedStationId: stationId }).where(eq(users.id, user.id));
    await bumpRevision(stationId, transaction);
  });
  await startNextTrack(stationId, db);
}

/**
 * Steps out of this station's rotation. The listener keeps listening and keeps
 * their own queue, in order; a track of theirs already playing finishes.
 */
export async function leaveQueue(
  stationId: string,
  user: Pick<AuthenticatedUser, 'id'>,
  db: Database = getDatabase(),
): Promise<void> {
  await db.transaction(async (transaction) => {
    await lockStation(stationId, transaction);
    await transaction
      .delete(stationSeats)
      .where(and(eq(stationSeats.userId, user.id), eq(stationSeats.stationId, stationId)));
    await bumpRevision(stationId, transaction);
  });
}

const KICKED_NOTICE =
  'A moderator took you out of the queue. Your tracks are still in your queue; press Join queue to come back.';

/**
 * A moderator taking someone out of the rotation, as though they had pressed
 * Leave queue themselves: their own queue is untouched and nothing stops them
 * joining again. Named by one of their queue items, the row the moderator saw.
 */
export async function kickFromQueue(
  queueItemId: string,
  reason: string,
  moderator: AuthenticatedUser,
  db: Database = getDatabase(),
): Promise<void> {
  const [item] = await db
    .select({ stationId: queueItems.stationId, userId: queueItems.requestedByUserId })
    .from(queueItems)
    .where(eq(queueItems.id, queueItemId));
  if (!item) throw new StationError('QUEUE_ITEM_NOT_FOUND', 'That queue item does not exist.', 404);

  await db.transaction(async (transaction) => {
    await lockStation(item.stationId, transaction);
    const [seat] = await transaction
      .delete(stationSeats)
      .where(and(eq(stationSeats.userId, item.userId), eq(stationSeats.stationId, item.stationId)))
      .returning({ userId: stationSeats.userId });
    if (!seat) throw new StationError('NOT_IN_QUEUE', 'That listener is no longer in the queue.');
    await transaction.update(users).set({ queueNotice: KICKED_NOTICE }).where(eq(users.id, item.userId));
    await transaction.insert(moderationActions).values({
      actorUserId: moderator.id,
      action: 'kick_from_queue',
      queueItemId,
      stationId: item.stationId,
      details: { reason, userId: item.userId, stationId: item.stationId },
    });
    await bumpRevision(item.stationId, transaction);
  });
}

const AWAY_NOTICE = 'You were away, so you left the queue. Join again to get a turn.';

/**
 * In memory, which seat holders each station showed as away at the last sweep,
 * so a sweep moves the revision only when that changes.
 */
const awayAtLastSweep = new Map<string, string>();

/**
 * Run on an interval by the API process, not per request. Gives up the seat of
 * everyone away past their station's removal time, as though they had pressed
 * Leave queue (their own queue keeps its tracks, and `users.queue_notice` tells
 * them once), and moves the revision of each station whose away marks changed,
 * so the queue display and Glorp's revision poll catch up. A "Keep my spot?"
 * that ran out unanswered marks its seat holder away too, and gives up their
 * seat the same way once the removal time has passed since it ran out, page
 * open or not. Says which stations changed.
 */
export async function sweepAwaySeats(db: Database = getDatabase()): Promise<string[]> {
  const away = awayIn(await staleSeats(db));
  const prompts = await unansweredPrompts(db);
  const now = Date.now();
  const changed = new Set<string>();
  const left = new Set<string>();
  const key = ({ stationId, userId }: { stationId: string; userId: string }) => `${stationId}/${userId}`;

  /** Gives up one seat as Leave queue would, if `still` holds under the station lock. */
  const leave = async (seat: { stationId: string; userId: string }, still: ReturnType<typeof sql>) => {
    if (left.has(key(seat))) return;
    const gone = await db.transaction(async (transaction) => {
      await lockStation(seat.stationId, transaction);
      const [deleted] = await transaction
        .delete(stationSeats)
        .where(and(eq(stationSeats.userId, seat.userId), eq(stationSeats.stationId, seat.stationId), still))
        .returning({ userId: stationSeats.userId });
      if (!deleted) return false;
      await transaction.update(users).set({ queueNotice: AWAY_NOTICE }).where(eq(users.id, seat.userId));
      await bumpRevision(seat.stationId, transaction);
      return true;
    });
    if (gone) {
      left.add(key(seat));
      changed.add(seat.stationId);
    }
  };

  // Away (no page open): counted from when the site last saw them. Seen again
  // since the read above means they came back, and the seat stays.
  for (const seat of away.filter(({ dueForRemoval }) => dueForRemoval)) {
    await leave(
      seat,
      sql`exists (select 1 from ${users} join ${stationSettings} on ${stationSettings.stationId} = ${seat.stationId}
        where ${users.id} = ${seat.userId} and ${stationSettings.awayRemovalMinutes} > 0
        and ${users.lastSeenAt} < now() - make_interval(mins => ${stationSettings.awayRemovalMinutes}))`,
    );
  }
  // Passed over for not answering "Keep my spot?", page open or not: counted
  // from when the question ran out. Answered since, or active since the
  // question (chat included where it counts, read above), the seat stays.
  for (const prompt of prompts) {
    if (prompt.removalMinutes === 0 || prompt.expiresAt.getTime() > now - prompt.removalMinutes * 60_000) continue;
    await leave(
      prompt,
      sql`${stationSeats.stillHereAskedAt} is not null and exists (select 1 from ${users} join ${stationSettings}
        on ${stationSettings.stationId} = ${prompt.stationId}
        where ${users.id} = ${prompt.userId} and ${stationSettings.awayRemovalMinutes} > 0 and ${stationSettings.afkMinutes} > 0
        and ${users.lastActiveAt} < ${stationSeats.stillHereAskedAt}
        and ${stationSeats.stillHereAskedAt} < now() - make_interval(mins => ${stationSettings.stillHereAnswerMinutes} + ${stationSettings.awayRemovalMinutes}))`,
    );
  }

  const stillAway = new Map<string, Set<string>>();
  const mark = ({ stationId, userId }: { stationId: string; userId: string }) =>
    stillAway.set(stationId, (stillAway.get(stationId) ?? new Set()).add(userId));
  for (const seat of away) {
    if (!left.has(key(seat))) mark(seat);
  }
  for (const prompt of prompts) {
    if (prompt.expiresAt.getTime() <= now && !left.has(key(prompt))) mark(prompt);
  }
  for (const stationId of new Set([...awayAtLastSweep.keys(), ...stillAway.keys()])) {
    const marks = [...(stillAway.get(stationId) ?? [])].sort().join(',');
    if (marks === (awayAtLastSweep.get(stationId) ?? '')) continue;
    if (marks) awayAtLastSweep.set(stationId, marks);
    else awayAtLastSweep.delete(stationId);
    if (!changed.has(stationId)) {
      await bumpRevision(stationId, db);
      changed.add(stationId);
    }
  }
  return [...changed];
}

/** Whether someone holds a seat in a station's rotation, or in any when no station is named. */
export async function isInQueue(
  userId: string,
  stationId: string | null = null,
  db: Database = getDatabase(),
): Promise<boolean> {
  const [seat] = await db
    .select({ stationId: stationSeats.stationId })
    .from(stationSeats)
    .where(eq(stationSeats.userId, userId));
  return Boolean(seat) && (stationId === null || seat!.stationId === stationId);
}


export async function voteOnCurrentTrack(
  queueItemId: string,
  value: -1 | 0 | 1,
  user: AuthenticatedUser,
  eligibleVoterCount: number,
  db: Database = getDatabase(),
): Promise<void> {
  const [item] = await db
    .select({
      id: queueItems.id,
      stationId: queueItems.stationId,
      requestedByUserId: queueItems.requestedByUserId,
    })
    .from(queueItems)
    .where(and(eq(queueItems.id, queueItemId), eq(queueItems.status, 'playing')))
    .limit(1);
  if (!item) throw new StationError('NOT_PLAYING', 'Voting has closed for that track.');
  if (item.requestedByUserId === user.id) {
    throw new StationError('OWN_TRACK', 'You cannot vote on your own request.');
  }

  if (value === 0) {
    await db
      .delete(votes)
      .where(and(eq(votes.queueItemId, queueItemId), eq(votes.userId, user.id)));
  } else {
    await db
      .insert(votes)
      .values({ queueItemId, userId: user.id, value })
      .onConflictDoUpdate({
        target: [votes.queueItemId, votes.userId],
        set: { value, updatedAt: new Date() },
      });
  }
  await bumpRevision(item.stationId, db);

  if (value === -1 && (await downvotesForceSkip(item.stationId, queueItemId, eligibleVoterCount, db))) {
    await advanceCurrentTrack(item.stationId, { skippedBy: 'vote', userId: null }, 'Skipped by station vote.', queueItemId, db);
  }
}

/**
 * Whether the station has voted a track off. In ratio mode the bar moves with the
 * audience, and a station with nobody in it can never reach it.
 */
async function downvotesForceSkip(
  stationId: string,
  queueItemId: string,
  eligibleVoterCount: number,
  db: Database,
): Promise<boolean> {
  const settings = await getSettings(stationId, db);
  const [{ downvotes }] = await db
    .select({ downvotes: sql<number>`count(*)`.mapWith(Number) })
    .from(votes)
    .where(and(eq(votes.queueItemId, queueItemId), eq(votes.value, -1)));

  if (settings.skipMode === 'absolute') return downvotes >= settings.skipDownvotes;
  if (eligibleVoterCount < 1) return false;
  return (downvotes * 100) / eligibleVoterCount >= settings.skipRatioPercent;
}

/**
 * Gives each listed queue item the position of its place in the list, in one
 * statement however long the queue is. The ids are the caller's own, checked
 * before this is reached.
 */
async function renumberQueue(orderedIds: string[], db: Executor): Promise<void> {
  await db.execute(sql`
    update ${queueItems} set position = (placed.ordinality - 1)::integer
    from unnest(${`{${orderedIds.join(',')}}`}::uuid[]) with ordinality as placed(id, ordinality)
    where ${queueItems.id} = placed.id`);
}

/**
 * Moves some of the caller's own waiting tracks, as one block in their queue
 * order, to a place counted from the top of the rest of their queue: what one
 * row's move buttons or a drag of a selection put there. A place past the end
 * is the end. All or nothing: if any of them is not waiting in their queue,
 * nothing moves. Only their own queue moves: the rotation is seats, not
 * positions, so their turn stays where it was, and the top track is what plays
 * when it comes. Answers the station the queue is in.
 */
export async function moveMyTracks(
  queueItemIds: string[],
  to: number,
  user: AuthenticatedUser,
  db: Database = getDatabase(),
): Promise<string> {
  const moving = new Set(queueItemIds);
  return db.transaction(async (transaction) => {
    // Locked, so two moves at once each see the other's result.
    const mine = await transaction
      .select({ id: queueItems.id, stationId: queueItems.stationId })
      .from(queueItems)
      .where(and(eq(queueItems.requestedByUserId, user.id), eq(queueItems.status, 'queued')))
      .orderBy(asc(queueItems.position), asc(queueItems.requestedAt))
      .for('update');
    const ordered = mine.map(({ id }) => id);
    const block = ordered.filter((id) => moving.has(id));
    if (block.length !== moving.size) {
      throw new StationError(
        'NOT_YOUR_TRACK',
        moving.size === 1
          ? 'That track is not in your queue.'
          : 'Some of those tracks are not in your queue any more. Nothing was moved.',
        404,
      );
    }
    const rest = ordered.filter((id) => !moving.has(id));
    rest.splice(Math.min(to, rest.length), 0, ...block);
    if (rest.some((id, index) => id !== ordered[index])) await renumberQueue(rest, transaction);
    // One station at a time, so every track of theirs is in the same one.
    const stationId = mine[0]!.stationId;
    await bumpRevision(stationId, transaction);
    return stationId;
  });
}

/** Fisher–Yates over a copy, drawing from the operating system's random source. */
export function shuffled<T>(items: readonly T[], random: (max: number) => number = randomInt): T[] {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const other = random(index + 1);
    [result[index], result[other]] = [result[other]!, result[index]!];
  }
  return result;
}

/**
 * Puts the listener's own waiting tracks in a random order. Only what is
 * queued moves: a track of theirs already playing is the station's. Nothing
 * waiting is chosen ahead of time either, since the rotation takes the top of
 * their queue when their turn comes, so the new top is what plays next.
 * Answers the station the queue is in, or null when there was nothing to move.
 */
export async function shuffleMyQueue(
  user: AuthenticatedUser,
  db: Database = getDatabase(),
): Promise<string | null> {
  const mine = await db
    .select({ id: queueItems.id, stationId: queueItems.stationId })
    .from(queueItems)
    .where(and(eq(queueItems.requestedByUserId, user.id), eq(queueItems.status, 'queued')));
  if (mine.length < 2) return mine[0]?.stationId ?? null;
  await renumberQueue(shuffled(mine.map(({ id }) => id)), db);
  await bumpRevision(mine[0]!.stationId, db);
  return mine[0]!.stationId;
}

/**
 * The station queue: each seat holder's next track, in rotation order. That is
 * the top of their queue, or their first track within `limitSeconds` when the
 * top is longer, as the rotation will pick it (`nextQueuedRow`).
 */
function orderedStationQueueRows(
  activeRows: QueueRow[],
  currentQueueItemId: string | null,
  limitSeconds: number,
): QueueRow[] {
  const currentRow = activeRows.find(({ id }) => id === currentQueueItemId);
  const currentRequesterId = currentRow?.requestedBy.id;
  const seatOf = (row: QueueRow) =>
    row.requestedBy.id === currentRequesterId
      ? Number.MAX_SAFE_INTEGER
      : row.rotationSeq ?? Number.MAX_SAFE_INTEGER - 1;
  // Someone who left the station keeps their tracks, but out of its rotation.
  const queuedRows = activeRows
    .filter(({ status, rotationSeq }) => status === 'queued' && rotationSeq !== null)
    .sort(
      (left, right) =>
        seatOf(left) - seatOf(right) ||
        left.position - right.position ||
        left.requestedAt.getTime() - right.requestedAt.getTime(),
    );

  const next = new Map<string, QueueRow>();
  for (const row of queuedRows) {
    const held = next.get(row.requestedBy.id);
    if (!held || (held.media.durationSeconds > limitSeconds && row.media.durationSeconds <= limitSeconds)) {
      next.set(row.requestedBy.id, row);
    }
  }
  return [...next.values()];
}

/** Reorders the DJ rotation shown in the station queue without changing personal queues. */
export async function reorderStationQueue(
  stationId: string,
  orderedIds: string[],
  moderator: AuthenticatedUser,
  db: Database = getDatabase(),
): Promise<void> {
  await ensureStationExists(stationId, db);
  await db.transaction(async (transaction) => {
    await lockStation(stationId, transaction);
    const [state] = await transaction
      .select({ currentQueueItemId: stationState.currentQueueItemId })
      .from(stationState)
      .where(eq(stationState.stationId, stationId));
    const activeRows = await activeQueueRows(stationId, transaction);
    const { passed } = await passedOverSeatHolders(stationId, transaction);
    const limit = await currentDurationLimit(stationId, passed, transaction);
    const stationRows = orderedStationQueueRows(activeRows, state?.currentQueueItemId ?? null, limit.seconds);
    const byId = new Map(stationRows.map((row) => [row.id, row]));

    if (orderedIds.length !== stationRows.length || orderedIds.some((id) => !byId.has(id))) {
      throw new StationError('QUEUE_CHANGED', 'The station queue changed. Try the move again.', 409);
    }

    const currentRequesterId = activeRows.find(({ id }) => id === state?.currentQueueItemId)?.requestedBy.id;
    const currentRequesterRow = stationRows.find(({ requestedBy }) => requestedBy.id === currentRequesterId);
    if (currentRequesterRow && orderedIds.at(-1) !== currentRequesterRow.id) {
      throw new StationError(
        'CURRENT_DJ_LOCKED',
        "The current DJ's next turn must stay at the bottom until this track ends.",
      );
    }

    for (const id of orderedIds) {
      const row = byId.get(id)!;
      await transaction
        .update(stationSeats)
        .set({ seq: sql`nextval('dj_rotation_seq')` })
        .where(eq(stationSeats.userId, row.requestedBy.id));
    }
    await transaction.insert(moderationActions).values({
      actorUserId: moderator.id,
      action: 'reorder_station_queue',
      stationId,
      details: { orderedIds },
    });
    await bumpRevision(stationId, transaction);
  });
}

/** Admin action: drop everything a person has waiting and take them out of the rotation. */
export async function clearUserQueue(
  userId: string,
  reason: string,
  admin: AuthenticatedUser,
  db: Database = getDatabase(),
): Promise<number> {
  const cleared = await db
    .update(queueItems)
    .set({ status: 'removed', finishedAt: new Date(), moderationReason: reason })
    .where(and(eq(queueItems.requestedByUserId, userId), eq(queueItems.status, 'queued')))
    .returning({ id: queueItems.id, stationId: queueItems.stationId });

  await leaveRotation(userId, db);
  await db.insert(moderationActions).values({
    actorUserId: admin.id,
    action: 'clear_queue',
    details: { userId, reason, removed: cleared.length },
  });
  for (const stationId of new Set(cleared.map((item) => item.stationId))) await bumpRevision(stationId, db);
  return cleared.length;
}

export async function skipCurrentTrack(
  stationId: string,
  reason: string,
  moderator: AuthenticatedUser,
  db: Database = getDatabase(),
): Promise<void> {
  const [state] = await db
    .select({ currentQueueItemId: stationState.currentQueueItemId })
    .from(stationState)
    .where(eq(stationState.stationId, stationId));
  if (!state?.currentQueueItemId) throw new StationError('NOTHING_PLAYING', 'There is no track to skip.');

  await db.insert(moderationActions).values({
    actorUserId: moderator.id,
    action: 'skip',
    queueItemId: state.currentQueueItemId,
    stationId,
    details: { reason },
  });
  await advanceCurrentTrack(stationId, { skippedBy: 'moderator', userId: moderator.id }, reason, state.currentQueueItemId, db);
}

/**
 * The requester ends their own track early. It is the same skip a moderator
 * makes, so every listener's player, the queue and the history move on the
 * same way, but it is neither a vote nor a moderation action: nobody else's
 * say is needed, and nothing goes in the moderation log.
 *
 * Who asked for the track is read from the database, never from the client.
 * The skip names the track it means, so one that has already ended, or been
 * skipped by somebody else a moment earlier, is refused rather than taking the
 * next person's track with it. Answers the station the track played in.
 */
export async function skipOwnTrack(
  queueItemId: string,
  user: AuthenticatedUser,
  db: Database = getDatabase(),
): Promise<string> {
  const [item] = await db
    .select({
      stationId: queueItems.stationId,
      requestedByUserId: queueItems.requestedByUserId,
      status: queueItems.status,
    })
    .from(queueItems)
    .where(eq(queueItems.id, queueItemId));
  if (!item) throw new StationError('QUEUE_ITEM_NOT_FOUND', 'That queue item does not exist.', 404);
  if (item.requestedByUserId !== user.id) {
    throw new StationError('NOT_YOUR_TRACK', 'Only the person who requested a track can skip it this way.', 403);
  }
  const advanced =
    item.status === 'playing' &&
    (await advanceCurrentTrack(item.stationId, { skippedBy: 'requester', userId: user.id }, 'Skipped by the requester.', queueItemId, db));
  if (!advanced) throw new StationError('NOT_PLAYING', 'That track is no longer playing.', 409);
  return item.stationId;
}

export async function removeQueuedTrack(
  queueItemId: string,
  reason: string,
  admin: AuthenticatedUser,
  db: Database = getDatabase(),
): Promise<void> {
  const [removed] = await db
    .update(queueItems)
    .set({ status: 'removed', finishedAt: new Date(), moderationReason: reason })
    .where(and(eq(queueItems.id, queueItemId), eq(queueItems.status, 'queued')))
    .returning({
      id: queueItems.id,
      stationId: queueItems.stationId,
      requestedByUserId: queueItems.requestedByUserId,
    });
  if (!removed) throw new StationError('NOT_QUEUED', 'That track is no longer queued.');
  await leaveRotationIfEmpty(removed.requestedByUserId, db);
  await db.insert(moderationActions).values({
    actorUserId: admin.id,
    action: 'remove',
    queueItemId,
    stationId: removed.stationId,
    details: { reason },
  });
  await bumpRevision(removed.stationId, db);
}

/**
 * Clearing the notice is how it is marked read: the station only ever needs to
 * know whether it still owes this person an explanation.
 */
export async function dismissQueueNotice(
  queueItemId: string,
  owner: AuthenticatedUser,
  db: Database = getDatabase(),
): Promise<void> {
  const [cleared] = await db
    .update(queueItems)
    .set({ listenerNotice: null })
    .where(
      and(
        eq(queueItems.id, queueItemId),
        eq(queueItems.requestedByUserId, owner.id),
        isNotNull(queueItems.listenerNotice),
      ),
    )
    .returning({ id: queueItems.id });
  if (!cleared) {
    throw new StationError('NOTICE_NOT_FOUND', 'There is no unread notice of yours with that id.', 404);
  }
}

async function listMyNotices(userId: string, db: Database): Promise<QueueNotice[]> {
  const rows = await db
    .select({
      queueItemId: queueItems.id,
      message: queueItems.listenerNotice,
      removedAt: queueItems.finishedAt,
      title: media.title,
      artist: media.artist,
    })
    .from(queueItems)
    .innerJoin(media, eq(queueItems.mediaId, media.id))
    .where(and(eq(queueItems.requestedByUserId, userId), isNotNull(queueItems.listenerNotice)))
    .orderBy(desc(queueItems.finishedAt));

  return rows.map((row) => ({
    queueItemId: row.queueItemId,
    title: row.title,
    artist: row.artist,
    message: row.message ?? '',
    removedAt: (row.removedAt ?? new Date()).toISOString(),
  }));
}

/**
 * A listener taking back their own tracks before they play, one or a whole
 * selection at once. Unlike a moderator removal this records no moderation
 * action: there is nothing to answer for. The track they are currently playing
 * is not theirs to pull.
 *
 * All or nothing, in one transaction: if any id is not one of theirs still
 * waiting, nothing is taken out, so a stale selection never half-applies.
 * Answers the station the tracks were in, for its one broadcast.
 */
export async function withdrawQueuedTracks(
  queueItemIds: string[],
  owner: AuthenticatedUser,
  db: Database = getDatabase(),
): Promise<string> {
  const ids = [...new Set(queueItemIds)];
  return db.transaction(async (transaction) => {
    const withdrawn = await transaction
      .update(queueItems)
      .set({ status: 'removed', finishedAt: new Date() })
      .where(
        and(
          inArray(queueItems.id, ids),
          eq(queueItems.status, 'queued'),
          eq(queueItems.requestedByUserId, owner.id),
        ),
      )
      .returning({ stationId: queueItems.stationId });
    if (ids.length === 0 || withdrawn.length !== ids.length) {
      throw new StationError(
        'NOT_YOUR_QUEUED_TRACK',
        ids.length === 1
          ? 'That track is not one of yours waiting to play.'
          : 'Some of those tracks are not yours waiting to play any more. Nothing was taken out.',
        404,
      );
    }
    await leaveRotationIfEmpty(owner.id, transaction);
    // A listener queues in one station, so every track of theirs is in the same one.
    const stationId = withdrawn[0]!.stationId;
    await bumpRevision(stationId, transaction);
    return stationId;
  });
}

/** What is being blocked, however somebody arrived at it. */
interface BlockTarget {
  provider: MediaProvider;
  entryType: 'track' | 'artist';
  /** The id the entry is keyed by: one track, or everything by one artist. */
  providerId: string;
  /** What a reader sees on the list. */
  label: string;
  /** The row this came from, where the station has one. */
  mediaId?: string | null;
  /** The request this came from, where a request is what prompted it. */
  queueItemId?: string | null;
}

/**
 * The part of blocking that is the same whether a moderator blocked the track
 * playing now or an admin pasted a link: write the entry under every rule
 * named, each one the moderator may edit, drop everything already queued that
 * the entry now covers in every station enforcing those rules, and record what
 * was done. Those other stations' revisions are bumped here; the caller bumps
 * its own.
 */
async function applyBlock(
  stationId: string,
  target: BlockTarget,
  options: { ruleIds: string[]; note?: string | null; hidePlays?: boolean },
  moderator: AuthenticatedUser,
  db: Database,
): Promise<{ removed: number }> {
  if (options.ruleIds.length === 0) {
    throw new StationError('NO_RULE_GIVEN', 'Choose at least one rule to block this under.');
  }
  await assertCanEditRules(moderator, options.ruleIds, db);
  const enforcing = await stationsEnforcing(options.ruleIds, db);

  const blockingArtist = target.entryType === 'artist';
  for (const ruleId of options.ruleIds) {
    await addRuleEntry(
      ruleId,
      {
        provider: target.provider,
        entryType: target.entryType,
        providerId: target.providerId,
        label: target.label,
        note: options.note ?? null,
      },
      moderator,
      db,
    );
  }

  // Everything the new entry now covers, not only whatever prompted it.
  const covered = and(
    eq(media.provider, target.provider),
    blockingArtist
      ? eq(media.providerArtistId, target.providerId)
      : eq(media.providerMediaId, target.providerId),
  );
  const doomed = await db
    .select({ id: queueItems.id, requestedByUserId: queueItems.requestedByUserId })
    .from(queueItems)
    .innerJoin(media, eq(queueItems.mediaId, media.id))
    .where(
      and(inArray(queueItems.stationId, enforcing), eq(queueItems.status, 'queued'), covered),
    );
  if (doomed.length > 0) {
    await db
      .update(queueItems)
      .set({
        status: 'removed',
        finishedAt: new Date(),
        moderationReason: options.note ?? 'Blocked by a station rule.',
      })
      .where(inArray(queueItems.id, doomed.map(({ id }) => id)));
    for (const userId of new Set(doomed.map((item) => item.requestedByUserId))) {
      await leaveRotationIfEmpty(userId, db);
    }
  }
  for (const id of enforcing) {
    if (id !== stationId) await bumpRevision(id, db);
  }

  // What already played here, taken out of the history with it when asked. Only
  // this station's: the moderator answers for this one, even when the rule is
  // enforced elsewhere too. The ids go in the log so the hide can be undone.
  const hidden = options.hidePlays
    ? await db
        .update(queueItems)
        .set({ hiddenAt: new Date() })
        .where(
          and(
            eq(queueItems.stationId, stationId),
            inArray(queueItems.status, ['played', 'skipped']),
            isNull(queueItems.hiddenAt),
            inArray(queueItems.mediaId, db.select({ id: media.id }).from(media).where(covered)),
          ),
        )
        .returning({ id: queueItems.id })
    : [];

  await db.insert(moderationActions).values({
    actorUserId: moderator.id,
    action: blockingArtist ? 'block_artist' : 'block_track',
    queueItemId: target.queueItemId ?? null,
    stationId,
    mediaId: target.mediaId ?? null,
    details: {
      ruleIds: options.ruleIds,
      note: options.note ?? null,
      ...(hidden.length > 0 ? { hiddenPlayIds: hidden.map(({ id }) => id) } : {}),
    },
  });

  return { removed: doomed.length };
}

export async function blockQueueItemMedia(
  queueItemId: string,
  options: { ruleIds: string[]; entryType: 'track' | 'artist'; note?: string | null; hidePlays?: boolean },
  moderator: AuthenticatedUser,
  db: Database = getDatabase(),
): Promise<void> {
  const [item] = await db
    .select({
      stationId: queueItems.stationId,
      mediaId: media.id,
      provider: media.provider,
      providerMediaId: media.providerMediaId,
      providerArtistId: media.providerArtistId,
      title: media.title,
      artist: media.artist,
      status: queueItems.status,
    })
    .from(queueItems)
    .innerJoin(media, eq(queueItems.mediaId, media.id))
    .where(eq(queueItems.id, queueItemId))
    .limit(1);
  if (!item) throw new StationError('QUEUE_ITEM_NOT_FOUND', 'That queue item does not exist.', 404);

  const blockingArtist = options.entryType === 'artist';
  await applyBlock(
    item.stationId,
    {
      provider: item.provider,
      entryType: options.entryType,
      providerId: blockingArtist ? item.providerArtistId : item.providerMediaId,
      label: blockingArtist ? item.artist : item.title,
      mediaId: item.mediaId,
      queueItemId,
    },
    options,
    moderator,
    db,
  );

  if (item.status === 'playing') {
    await advanceCurrentTrack(item.stationId, { skippedBy: 'rule', userId: moderator.id }, 'Blocked by a station rule.', queueItemId, db);
  } else {
    await bumpRevision(item.stationId, db);
  }
}

/**
 * Blocking something nobody has requested yet.
 *
 * A link is read the same way a request is, so an admin can block a track, or
 * everything by whoever published it, before it ever reaches the station. Nothing
 * is added to `media` on the way: a track the station has never played does not
 * need a row here just to be refused, and the entry is keyed by the provider's
 * own id either way.
 *
 * On YouTube the artist is the channel; on SoundCloud it is the account that
 * uploaded the track. Both are what that provider hangs a catalogue off.
 */
export async function blockMediaByUrl(
  stationId: string,
  url: string,
  options: { ruleIds: string[]; entryType: 'track' | 'artist'; note?: string | null },
  admin: AuthenticatedUser,
  db: Database = getDatabase(),
): Promise<{ label: string; removed: number }> {
  const settings = await getSettings(stationId, db);
  const { metadata } = await inspectMediaCached(url, settings.targetCountry, db);
  const blockingArtist = options.entryType === 'artist';

  // A row only if the station happens to have one, so the log can point at it.
  const [known] = await db
    .select({ id: media.id })
    .from(media)
    .where(
      and(
        eq(media.provider, metadata.provider),
        eq(media.providerMediaId, metadata.providerMediaId),
      ),
    )
    .limit(1);

  const label = blockingArtist ? metadata.artist : metadata.title;
  const { removed } = await applyBlock(
    stationId,
    {
      provider: metadata.provider,
      entryType: options.entryType,
      providerId: blockingArtist ? metadata.providerArtistId : metadata.providerMediaId,
      label,
      mediaId: known?.id ?? null,
    },
    options,
    admin,
    db,
  );

  // The rule list is on the player, so the station hears about it even when no
  // queued track was covered.
  await bumpRevision(stationId, db);
  return { label, removed };
}

export type StationSettingsPatch = Partial<{
  description: string;
  maxDurationSeconds: number;
  shortestDurationSeconds: number;
  repeatCooldownSeconds: number;
  targetCountry: string;
  skipMode: 'absolute' | 'ratio';
  skipDownvotes: number;
  skipRatioPercent: number;
  revealRequester: boolean;
  headerLink: StationLink | null;
  awayGraceMinutes: number;
  awayRemovalMinutes: number;
  afkMinutes: number;
  stillHereAnswerMinutes: number;
  countChatActivity: boolean;
}>;

export async function updateStationSettings(
  stationId: string,
  patch: StationSettingsPatch,
  admin: AuthenticatedUser,
  db: Database = getDatabase(),
): Promise<void> {
  if (Object.keys(patch).length === 0) {
    throw new StationError('NO_SETTINGS_GIVEN', 'No settings were provided.');
  }
  // The link is checked here as well as at the route, so nothing that calls
  // this can store an address the header would refuse to show.
  const { headerLink, ...columns } = patch;
  const link = headerLink === undefined || headerLink === null ? headerLink : stationLinkSchema.parse(headerLink);
  if (patch.awayGraceMinutes !== undefined || patch.awayRemovalMinutes !== undefined) {
    const stored = await getSettings(stationId, db);
    const grace = patch.awayGraceMinutes ?? stored.awayGraceMinutes;
    const removal = patch.awayRemovalMinutes ?? stored.awayRemovalMinutes;
    if (grace < 1 || grace > QUEUE_TIMER_MAX_MINUTES) {
      throw new StationError('INVALID_AWAY_GRACE', `Someone counts as away after 1 to ${QUEUE_TIMER_MAX_MINUTES} minutes.`);
    }
    if (removal !== 0 && (removal < grace || removal > QUEUE_TIMER_MAX_MINUTES)) {
      throw new StationError(
        'INVALID_AWAY_REMOVAL',
        `Leaving the queue takes ${grace} to ${QUEUE_TIMER_MAX_MINUTES} minutes, no less than counting as away, or 0 for never.`,
      );
    }
  }
  if (patch.maxDurationSeconds !== undefined || patch.shortestDurationSeconds !== undefined) {
    const stored = await getSettings(stationId, db);
    const max = patch.maxDurationSeconds ?? stored.maxDurationSeconds;
    const shortest = patch.shortestDurationSeconds ?? stored.shortestDurationSeconds;
    if (shortest !== 0 && (shortest < 60 || shortest > max)) {
      throw new StationError(
        'INVALID_SHORTEST_DURATION',
        `The shortest limit is 1 minute to the station's limit of ${formatDuration(max)}, or 0 for off.`,
      );
    }
  }
  if (patch.afkMinutes !== undefined && patch.afkMinutes !== 0 && (patch.afkMinutes < 10 || patch.afkMinutes > QUEUE_TIMER_MAX_MINUTES)) {
    throw new StationError(
      'INVALID_AFK_MINUTES',
      `Asking "Keep my spot?" takes 10 to ${QUEUE_TIMER_MAX_MINUTES} idle minutes, or 0 for never.`,
    );
  }
  if (
    patch.stillHereAnswerMinutes !== undefined &&
    (patch.stillHereAnswerMinutes < 1 || patch.stillHereAnswerMinutes > QUEUE_TIMER_MAX_MINUTES)
  ) {
    throw new StationError(
      'INVALID_STILL_HERE_ANSWER',
      `There are 1 to ${QUEUE_TIMER_MAX_MINUTES} minutes to answer "Keep my spot?".`,
    );
  }
  await db
    .update(stationSettings)
    .set({
      ...columns,
      ...(link === undefined ? {} : { headerLinkLabel: link?.label ?? null, headerLinkUrl: link?.url ?? null }),
      updatedAt: new Date(),
      updatedByUserId: admin.id,
    })
    .where(eq(stationSettings.stationId, stationId));
  await db.insert(moderationActions).values({
    actorUserId: admin.id,
    action: 'update_settings',
    stationId,
    details: link === undefined ? patch : { ...patch, headerLink: link },
  });
  await bumpRevision(stationId, db);
}

async function queueWithVotes(
  rows: QueueRow[],
  currentUserId: string | undefined,
  db: Database,
): Promise<QueueItem[]> {
  if (rows.length === 0) return [];
  const itemIds = rows.map(({ id }) => id);
  const voteRows = await db
    .select({ queueItemId: votes.queueItemId, userId: votes.userId, value: votes.value })
    .from(votes)
    .where(inArray(votes.queueItemId, itemIds));

  return rows.map((row) => {
    const itemVotes = voteRows.filter(({ queueItemId }) => queueItemId === row.id);
    return {
      id: row.id,
      media: row.media,
      requestedBy: row.requestedBy,
      status: row.status,
      requestedAt: row.requestedAt.toISOString(),
      startedAt: row.startedAt?.toISOString() ?? null,
      upvotes: itemVotes.filter(({ value }) => value === 1).length,
      downvotes: itemVotes.filter(({ value }) => value === -1).length,
      myVote: (itemVotes.find(({ userId }) => userId === currentUserId)?.value ?? 0) as -1 | 0 | 1,
    };
  });
}

export async function getStationSnapshot(
  stationId: string,
  me: AuthenticatedUser | null,
  listeners: StationListeners,
  db: Database = getDatabase(),
): Promise<StationSnapshot> {
  await ensureStationExists(stationId, db);
  // Seeing the station is when an owed notice is read, so it is handed over
  // and cleared in the same statement.
  let queueNotice: string | null = null;
  if (me) {
    const result = await db.execute<{ queue_notice: string | null }>(sql`
      with old as (select queue_notice from users where id = ${me.id} for update)
      update users set last_seen_at = now(), queue_notice = null
      from old where users.id = ${me.id}
      returning old.queue_notice`);
    queueNotice = result.rows[0]?.queue_notice ?? null;
  }

  const [station, state, settings, activeRows, myQueueRows, stats, rules, myNotices, myStationRole, previous, passedOver] = await Promise.all([
    db
      .select({ slug: stations.slug, name: stations.name, owner: stationOwnerName() })
      .from(stations)
      .where(eq(stations.id, stationId))
      .then(([row]) => row),
    db
      .select({
        revision: stationState.revision,
        currentQueueItemId: stationState.currentQueueItemId,
        onAir: stationState.onAir,
      })
      .from(stationState)
      .where(eq(stationState.stationId, stationId))
      .then(([row]) => row),
    getSettings(stationId, db),
    activeQueueRows(stationId, db),
    // Their own queue wherever it waits: it is still theirs on a station they
    // are only looking at, and after they have left the one it is in.
    me
      ? selectQueueRows(db)
          .where(and(eq(queueItems.requestedByUserId, me.id), eq(queueItems.status, 'queued')))
          .orderBy(asc(queueItems.position), asc(queueItems.requestedAt))
          .then((rows) => rows.map(toQueueRow))
      : [],
    stationTopJammers(stationId, db),
    listActiveRules(stationId, db),
    me ? listMyNotices(me.id, db) : [],
    stationRoleOf(me, stationId, db),
    previousTrack(stationId, db),
    passedOverSeatHolders(stationId, db),
  ]);
  const myPrompt = me ? passedOver.prompts.find(({ userId }) => userId === me.id) : undefined;

  if (!station) throw new StationError('STATION_NOT_FOUND', 'That station does not exist.', 404);
  if (!state) throw new StationError('STATION_NOT_READY', 'The station has not been initialized.', 500);
  const currentRow = activeRows.find(({ id }) => id === state.currentQueueItemId) ?? null;

  // The station queue is one track per person: what each of them plays on their
  // next turn, in the order the station will reach them.
  const limit = await currentDurationLimit(stationId, passedOver.passed, db);
  const stationQueueRows = orderedStationQueueRows(activeRows, state.currentQueueItemId, limit.seconds);

  const hydrated = await queueWithVotes(
    [...(currentRow ? [currentRow] : []), ...stationQueueRows, ...myQueueRows],
    me?.id,
    db,
  );
  const byId = new Map(hydrated.map((item) => [item.id, item]));
  const current = currentRow ? byId.get(currentRow.id) ?? null : null;

  /**
   * With the requester hidden, votes are cast on the track alone. The name
   * comes back as the track runs out, and the station's mods and owners always
   * see it.
   */
  const secondsLeft =
    current?.startedAt && current.media.durationSeconds
      ? (new Date(current.startedAt).getTime() + current.media.durationSeconds * 1_000 - Date.now()) /
        1_000
      : Number.POSITIVE_INFINITY;
  const privileged = myStationRole !== null;
  const censor = !settings.revealRequester && !privileged;
  const hide = <T extends { id: string; requestedBy: StationUser | null }>(item: T, reveal: boolean): T =>
    censor && !reveal && item.requestedBy?.id !== me?.id ? { ...item, requestedBy: null } : item;

  return {
    station,
    serverTime: new Date().toISOString(),
    revision: state.revision,
    onAir: state.onAir,
    listenerCount: listeners.count,
    listeners,
    settings,
    durationLimit: limit,
    me: toStationUser(me),
    myStationRole,
    tunedStation: me ? await tunedStationOf(me, db) : null,
    inQueue: me ? await isInQueue(me.id, stationId, db) : false,
    queueNotice,
    addingJob: me ? queueJobFor(me.id) : null,
    editableRuleIds: myStationRole === null ? [] : await editableRules(me, rules, db),
    current: current ? hide(current, secondsLeft <= REVEAL_REQUESTER_WITHIN_SECONDS) : null,
    previous,
    currentGenres: current
      ? nowPlayingGenres(
          { provider: current.media.provider, providerMediaId: current.media.providerMediaId },
          current.media.title,
          current.media.artist,
          db,
        )
      : null,
    queue: stationQueueRows.map((row) => ({
      ...hide(byId.get(row.id)!, false),
      away: passedOver.marked.has(row.requestedBy.id),
    })),
    stillHere: myPrompt ? { expiresAt: myPrompt.expiresAt.toISOString() } : null,
    myQueue: myQueueRows.map((row) => byId.get(row.id)!),
    myNotices,
    selectorStats: stats,
    rules,
  };
}

/**
 * The track this station played last and how it ended. One indexed read
 * (`queue_items_station_finished_index`). A requester's name is shown after
 * their track has ended, as the station shows it in its last seconds anyway.
 */
export async function previousTrack(stationId: string, db: Database = getDatabase()): Promise<PreviousTrack | null> {
  const [row] = await db
    .select({
      id: queueItems.id,
      title: media.title,
      artist: media.artist,
      status: queueItems.status,
      finishedAt: queueItems.finishedAt,
      skippedBy: queueItems.skippedBy,
      by: users.username,
    })
    .from(queueItems)
    .innerJoin(media, eq(queueItems.mediaId, media.id))
    .leftJoin(users, eq(users.id, queueItems.skippedByUserId))
    .where(
      and(eq(queueItems.stationId, stationId), inArray(queueItems.status, ['played', 'skipped']), isNull(queueItems.hiddenAt)),
    )
    .orderBy(sql`${queueItems.finishedAt} desc nulls last`)
    .limit(1);
  if (!row || !row.finishedAt) return null;
  const skipped = row.status === 'skipped';
  return {
    id: row.id,
    title: row.title,
    artist: row.artist,
    finishedAt: row.finishedAt.toISOString(),
    endedBy: skipped ? 'skipped' : 'finished',
    skip: skipped && row.skippedBy ? { kind: row.skippedBy, by: row.skippedBy === 'vote' ? null : row.by ?? null } : null,
  };
}

/** The rules here that someone who moderates this station may block under. */
/**
 * The blocklists a moderator can block something under in one station, for a
 * page outside the station (the history) that has no snapshot to read them from.
 */
export async function blockRulesFor(
  me: AuthenticatedUser,
  stationId: string,
  db: Database = getDatabase(),
): Promise<PublicRule[]> {
  const rules = await listActiveRules(stationId, db);
  const editable = new Set(await editableRules(me, rules, db));
  return rules.filter((rule) => editable.has(rule.id));
}

async function editableRules(
  me: AuthenticatedUser | null,
  rules: PublicRule[],
  db: Database,
): Promise<string[]> {
  if (!me) return [];
  const editable: string[] = [];
  for (const rule of rules) {
    if (rule.enforcement === 'blocklist' && (await canEditRule(me, rule.id, db))) editable.push(rule.id);
  }
  return editable;
}

/** The public view of a signed-in listener: no Destiny tokens, roles, or features. */
export function toStationUser(user: AuthenticatedUser | null): StationUser | null {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    avatarUrl: user.avatarUrl,
    flair: user.flair,
    topEmote: user.topEmote,
    role: user.role,
    team: user.team,
  };
}

export async function currentRevision(
  stationId: string,
  db: Database = getDatabase(),
): Promise<number> {
  await ensureStationExists(stationId, db);
  const [state] = await db
    .select({ revision: stationState.revision })
    .from(stationState)
    .where(eq(stationState.stationId, stationId));
  return state?.revision ?? 0;
}
