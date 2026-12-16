import { and, desc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { AuthenticatedUser } from './auth';
import { getDatabase, type Database } from './db/client';
import { legacyPlays, media, moderationActions, queueItems, stations, users } from './db/schema';
import { bumpRevision, StationError } from './station';
import type { ModerationEntry, ModerationLog } from '../shared/contracts';

/** Blocking records the media directly; skipping and removing reach it through the queue item. */
const queuedMedia = alias(media, 'queued_media');
const blockedMedia = alias(media, 'blocked_media');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A reason is written under different keys depending on what was done, and a
 * blocked track carries a note rather than a reason. The log reads better with
 * one field for "why", so it is picked out here and the rest of the record is
 * handed over untouched.
 */
function reasonFrom(details: Record<string, unknown>): string | null {
  for (const key of ['reason', 'note']) {
    const value = details[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return null;
}

/** Clearing a queue names its target by id, which is no use to read. */
function targetId(details: Record<string, unknown>): string | null {
  const value = details.userId;
  return typeof value === 'string' && UUID.test(value) ? value : null;
}

/**
 * The plays an action took out of the history, which is what undoing it brings
 * back: the one play a hide named, or the ones a block hid along with it. An
 * archived play is named by QueUp's id instead.
 */
function hiddenBy(action: string, queueItemId: string | null, details: Record<string, unknown>) {
  if (action === 'hide_play' && queueItemId) return { plays: [queueItemId], archive: [] };
  if (action === 'hide_archive_play' && typeof details.sourceId === 'string') {
    return { plays: [], archive: [details.sourceId] };
  }
  const ids = details.hiddenPlayIds;
  const plays = Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string' && UUID.test(id)) : [];
  return { plays, archive: [] };
}

/**
 * The log, newest first: the whole site's for an admin, or one station's for
 * that station's mods (`stationId`).
 */
export async function getModerationLog(
  limit = 100,
  db: Database = getDatabase(),
  stationId: string | null = null,
): Promise<ModerationLog> {
  const rows = await db
    .select({
      id: moderationActions.id,
      action: moderationActions.action,
      queueItemId: moderationActions.queueItemId,
      details: moderationActions.details,
      createdAt: moderationActions.createdAt,
      actor: users.username,
      stationSlug: stations.slug,
      stationName: stations.name,
      queuedTitle: queuedMedia.title,
      queuedArtist: queuedMedia.artist,
      blockedTitle: blockedMedia.title,
      blockedArtist: blockedMedia.artist,
    })
    .from(moderationActions)
    .innerJoin(users, eq(moderationActions.actorUserId, users.id))
    .leftJoin(stations, eq(moderationActions.stationId, stations.id))
    .leftJoin(queueItems, eq(moderationActions.queueItemId, queueItems.id))
    .leftJoin(queuedMedia, eq(queueItems.mediaId, queuedMedia.id))
    .leftJoin(blockedMedia, eq(moderationActions.mediaId, blockedMedia.id))
    .where(stationId === null ? undefined : eq(moderationActions.stationId, stationId))
    .orderBy(desc(moderationActions.createdAt))
    .limit(limit);

  // Which of the plays these actions hid are hidden still, asked once for the page.
  const named = rows.map((row) => hiddenBy(row.action, row.queueItemId, row.details));
  const playIds = [...new Set(named.flatMap(({ plays }) => plays))];
  const sourceIds = [...new Set(named.flatMap(({ archive }) => archive))];
  const [stillHidden, stillHiddenArchive] = await Promise.all([
    playIds.length
      ? db
          .select({ id: queueItems.id })
          .from(queueItems)
          .where(and(inArray(queueItems.id, playIds), isNotNull(queueItems.hiddenAt)))
      : [],
    sourceIds.length
      ? db
          .select({ id: legacyPlays.sourceId })
          .from(legacyPlays)
          .where(and(inArray(legacyPlays.sourceId, sourceIds), isNotNull(legacyPlays.hiddenAt)))
      : [],
  ]);
  const hiddenNow = new Set([...stillHidden, ...stillHiddenArchive].map(({ id }) => id));

  // One lookup for every target on the page, rather than a join through JSON
  // that a value of the wrong shape would break.
  const targetIds = [...new Set(rows.map((row) => targetId(row.details)).filter((id) => id !== null))];
  const targets = targetIds.length
    ? await db
        .select({ id: users.id, username: users.username })
        .from(users)
        .where(inArray(users.id, targetIds))
    : [];
  const usernames = new Map(targets.map(({ id, username }) => [id, username]));

  const entries: ModerationEntry[] = rows.map((row, index) => {
    // An archived play has no media row; its hide carries the title itself.
    const archivedTitle = typeof row.details.title === 'string' ? row.details.title : null;
    const title = row.queuedTitle ?? row.blockedTitle ?? archivedTitle;
    const artist = row.queuedArtist ?? row.blockedArtist;
    const target = targetId(row.details);
    const { plays, archive } = named[index]!;
    return {
      id: row.id,
      actor: row.actor,
      action: row.action,
      station: row.stationSlug && row.stationName ? { slug: row.stationSlug, name: row.stationName } : null,
      hiddenPlays: [...plays, ...archive].filter((id) => hiddenNow.has(id)).length,
      track: title ? { title, artist: artist ?? '' } : null,
      target: target ? usernames.get(target) ?? null : null,
      reason: reasonFrom(row.details),
      details: row.details,
      createdAt: row.createdAt.toISOString(),
    };
  });

  return { capturedAt: new Date().toISOString(), entries };
}

/**
 * Takes one finished play out of the history after the fact: it stops counting
 * in the history, the stats, the track's page and the requester's profile. The
 * row and its votes stay, so undoing it from the log gives back what was there.
 */
export async function hidePlay(
  queueItemId: string,
  reason: string,
  moderator: AuthenticatedUser,
  db: Database = getDatabase(),
): Promise<void> {
  const [item] = await db
    .select({ stationId: queueItems.stationId, mediaId: queueItems.mediaId, status: queueItems.status })
    .from(queueItems)
    .where(eq(queueItems.id, queueItemId));
  if (!item) throw new StationError('QUEUE_ITEM_NOT_FOUND', 'That queue item does not exist.', 404);
  if (item.status !== 'played' && item.status !== 'skipped') {
    throw new StationError('NOT_A_PLAY', 'Only a track that has finished playing can be hidden.', 409);
  }
  const [hidden] = await db
    .update(queueItems)
    .set({ hiddenAt: new Date() })
    .where(and(eq(queueItems.id, queueItemId), isNull(queueItems.hiddenAt)))
    .returning({ id: queueItems.id });
  if (!hidden) throw new StationError('ALREADY_HIDDEN', 'That play is already hidden.', 409);

  await db.insert(moderationActions).values({
    actorUserId: moderator.id,
    action: 'hide_play',
    queueItemId,
    mediaId: item.mediaId,
    stationId: item.stationId,
    details: { reason },
  });
  // The station's own page shows its top jammers and the track before this one.
  await bumpRevision(item.stationId, db);
}

/** The same for a play in the QueUp archive, which only a site admin looks after. */
export async function hideArchivePlay(
  sourceId: string,
  reason: string,
  admin: AuthenticatedUser,
  db: Database = getDatabase(),
): Promise<void> {
  const [play] = await db
    .select({ title: legacyPlays.title, hiddenAt: legacyPlays.hiddenAt })
    .from(legacyPlays)
    .where(eq(legacyPlays.sourceId, sourceId));
  if (!play) throw new StationError('LEGACY_PLAY_NOT_FOUND', 'That archived track is not there.', 404);
  if (play.hiddenAt) throw new StationError('ALREADY_HIDDEN', 'That play is already hidden.', 409);
  await db.update(legacyPlays).set({ hiddenAt: new Date() }).where(eq(legacyPlays.sourceId, sourceId));
  await db.insert(moderationActions).values({
    actorUserId: admin.id,
    action: 'hide_archive_play',
    details: { reason, sourceId, title: play.title },
  });
}

/** The station a log entry belongs to, or null for a site-wide one, which only admins may act on. */
export async function stationOfModerationEntry(
  entryId: string,
  db: Database = getDatabase(),
): Promise<string | null> {
  const [entry] = await db
    .select({ stationId: moderationActions.stationId })
    .from(moderationActions)
    .where(eq(moderationActions.id, entryId));
  if (!entry) throw new StationError('MODERATION_ENTRY_NOT_FOUND', 'That log entry does not exist.', 404);
  return entry.stationId;
}

/**
 * Brings back the plays one log entry hid that are hidden still: a single hide,
 * or the plays a block hid with it. Logged itself, pointing at the entry it undid.
 */
export async function unhidePlays(
  entryId: string,
  moderator: AuthenticatedUser,
  db: Database = getDatabase(),
): Promise<number> {
  const [entry] = await db
    .select({
      action: moderationActions.action,
      queueItemId: moderationActions.queueItemId,
      stationId: moderationActions.stationId,
      details: moderationActions.details,
    })
    .from(moderationActions)
    .where(eq(moderationActions.id, entryId));
  if (!entry) throw new StationError('MODERATION_ENTRY_NOT_FOUND', 'That log entry does not exist.', 404);

  const { plays, archive } = hiddenBy(entry.action, entry.queueItemId, entry.details);
  const restored = [
    ...(plays.length
      ? await db
          .update(queueItems)
          .set({ hiddenAt: null })
          .where(and(inArray(queueItems.id, plays), isNotNull(queueItems.hiddenAt)))
          .returning({ id: queueItems.id })
      : []),
    ...(archive.length
      ? await db
          .update(legacyPlays)
          .set({ hiddenAt: null })
          .where(and(inArray(legacyPlays.sourceId, archive), isNotNull(legacyPlays.hiddenAt)))
          .returning({ id: legacyPlays.sourceId })
      : []),
  ];
  if (restored.length === 0) {
    throw new StationError('NOTHING_HIDDEN', 'Nothing that entry hid is hidden any more.', 409);
  }

  await db.insert(moderationActions).values({
    actorUserId: moderator.id,
    action: 'unhide_plays',
    stationId: entry.stationId,
    details: { undid: entryId, restored: restored.length },
  });
  if (entry.stationId) await bumpRevision(entry.stationId, db);
  return restored.length;
}
