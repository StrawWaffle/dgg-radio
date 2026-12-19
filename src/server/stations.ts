import { and, asc, eq, sql } from 'drizzle-orm';
import type { OwnedStation, StationListing, StationModerator, StationRole, StationStaff } from '../shared/contracts';
import { getAdminUserIds, getEnv } from './env';
import type { AuthenticatedUser } from './auth';
import { getDatabase, type Database } from './db/client';
import {
  media,
  moderationActions,
  queueItems,
  stationMembers,
  stations,
  stationSeats,
  stationSettings,
  stationState,
  streamWatch,
  users,
} from './db/schema';

/**
 * The station at `/`. Its id is fixed by the migration that created `stations`, so
 * the main station can be named without a lookup.
 */
export const MAIN_STATION_ID = '00000000-0000-4000-8000-000000000001';

/** Either the pool or an open transaction on it. */
type Executor = Database | Parameters<Parameters<Database['transaction']>[0]>[0];

export class StationAccessError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400,
  ) {
    super(message);
    this.name = 'StationAccessError';
  }
}

/**
 * What a user may do in a station. A site admin acts as an owner everywhere,
 * without a membership row, so the station cannot be locked away from them.
 */
export async function stationRoleOf(
  user: Pick<AuthenticatedUser, 'id' | 'role'> | null,
  stationId: string,
  db: Database = getDatabase(),
): Promise<StationRole | null> {
  if (!user) return null;
  if (user.role === 'admin') return 'owner';
  const [member] = await db
    .select({ role: stationMembers.role })
    .from(stationMembers)
    .where(and(eq(stationMembers.stationId, stationId), eq(stationMembers.userId, user.id)));
  return member?.role ?? null;
}

/** Owners and mods both moderate. */
export function canModerateStation(role: StationRole | null): boolean {
  return role !== null;
}

/** Owners and co-owners change the station itself: its settings, rules and OBS sources. */
export function canEditStation(role: StationRole | null): boolean {
  return role === 'owner' || role === 'coowner';
}

/** Only an owner decides who is in charge (co-owners, mods, rule editors, sharing) and deletes it. */
export function canManageStation(role: StationRole | null): boolean {
  return role === 'owner';
}

/** A station by its slug, with what a page needs to name it, or null. */
export async function findStationBySlug(
  slug: string,
  db: Database = getDatabase(),
): Promise<{ id: string; slug: string; name: string } | null> {
  const [station] = await db
    .select({ id: stations.id, slug: stations.slug, name: stations.name })
    .from(stations)
    .where(eq(stations.slug, slug.toLowerCase()));
  return station ?? null;
}

export async function findStationIdBySlug(
  slug: string,
  db: Database = getDatabase(),
): Promise<string | null> {
  const [station] = await db
    .select({ id: stations.id })
    .from(stations)
    .where(eq(stations.slug, slug.toLowerCase()));
  return station?.id ?? null;
}

/**
 * A station's revision by its slug, or null when there is no such station. It
 * moves whenever anything a station page shows changes, so a client that
 * cannot hold the socket (the Glorp userscript in destiny.gg chat) polls this
 * and loads the full snapshot only when it moves. One indexed read, no writes:
 * unlike the snapshot it is cheap enough for every chat tab to ask often.
 */
export async function stationRevisionBySlug(
  slug: string,
  db: Database = getDatabase(),
): Promise<{ stationId: string; revision: number } | null> {
  const [row] = await db
    .select({ stationId: stations.id, revision: stationState.revision })
    .from(stations)
    .leftJoin(stationState, eq(stationState.stationId, stations.id))
    .where(eq(stations.slug, slug.toLowerCase()));
  if (!row) return null;
  // A station whose state row is not written yet has never changed.
  return { stationId: row.stationId, revision: row.revision ?? 0 };
}

/** The station someone is tuned to, or the main one when they have never tuned anywhere. */
export async function tunedStationOf(
  user: Pick<AuthenticatedUser, 'id'>,
  db: Database = getDatabase(),
): Promise<OwnedStation> {
  const [row] = await db
    .select({ slug: stations.slug, name: stations.name })
    .from(users)
    .innerJoin(
      stations,
      eq(stations.id, sql`coalesce(${users.tunedStationId}, ${MAIN_STATION_ID}::uuid)`),
    )
    .where(eq(users.id, user.id));
  return row ?? { slug: 'main', name: 'dggJams' };
}

/**
 * How many stations one person may own. The schema allows any number; this is the
 * only thing to change when owners may run more than one.
 */
export const MAX_STATIONS_PER_OWNER = 1;

/**
 * Not for a new station: `main` is the station at `/`, and `all` is what the
 * history and stats pages call every station (`?station=all`).
 */
const RESERVED_SLUGS = new Set(['main', 'all']);

/**
 * The username of whoever owns a station, for a listing or a header to name them:
 * the first owner when there are several, null for the main station, which has none.
 */
export function stationOwnerName() {
  // Spelled out with table names: drizzle leaves columns bare in a select from
  // one table, where `id` and `role` would bind to the wrong table. For a select
  // whose rows are `stations`.
  return sql<string | null>`(
    select owner_user.username from station_members owner_member
    join users owner_user on owner_user.id = owner_member.user_id
    where owner_member.station_id = stations.id and owner_member.role = 'owner'
    order by owner_member.created_at
    limit 1
  )`;
}

/** Every station, the main one first and the rest by age, with who runs it, what it is playing and where it streams. */
export async function listStations(
  db: Database = getDatabase(),
): Promise<(Omit<StationListing, 'listenerCount' | 'site' | 'stream'> & { id: string })[]> {
  const rows = await db
    .select({
      id: stations.id,
      slug: stations.slug,
      name: stations.name,
      owner: stationOwnerName(),
      onAir: stationState.onAir,
      title: media.title,
      artist: media.artist,
      streamPlatform: streamWatch.platform,
      streamChannel: streamWatch.channel,
    })
    .from(stations)
    .leftJoin(stationState, eq(stationState.stationId, stations.id))
    .leftJoin(streamWatch, eq(streamWatch.stationId, stations.id))
    .leftJoin(queueItems, eq(queueItems.id, stationState.currentQueueItemId))
    .leftJoin(media, eq(media.id, queueItems.mediaId))
    .orderBy(sql`${stations.id} <> ${MAIN_STATION_ID}`, asc(stations.createdAt));
  return rows.map((row) => ({
    id: row.id,
    slug: row.slug,
    name: row.name,
    owner: row.owner,
    // A station whose state row is not written yet has never been taken off air.
    onAir: row.onAir ?? true,
    nowPlaying: row.title === null ? null : { title: row.title, artist: row.artist ?? '' },
    streamChannel:
      row.streamPlatform && row.streamChannel ? { platform: row.streamPlatform, id: row.streamChannel } : null,
  }));
}

/**
 * How many stations someone made themselves, which is what the one-station
 * limit counts. A station a site admin made them an owner of (the main one)
 * does not use it up.
 */
async function createdStationCount(userId: string, db: Executor): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int`.mapWith(Number) })
    .from(stationMembers)
    .where(
      and(
        eq(stationMembers.userId, userId),
        eq(stationMembers.role, 'owner'),
        eq(stationMembers.addedByUserId, userId),
      ),
    );
  return row?.count ?? 0;
}

/** The stations a user owns, for the header to link them to. */
export async function ownedStations(
  userId: string,
  db: Executor = getDatabase(),
): Promise<OwnedStation[]> {
  return db
    .select({ slug: stations.slug, name: stations.name })
    .from(stationMembers)
    .innerJoin(stations, eq(stations.id, stationMembers.stationId))
    .where(and(eq(stationMembers.userId, userId), eq(stationMembers.role, 'owner')))
    .orderBy(asc(stations.createdAt));
}

/**
 * What the header needs to offer someone a station: the ones they own, and
 * whether they may make one. Also every station they moderate, so a page
 * outside a station (the history, a profile) knows where to offer mod tools.
 */
export async function stationAccessOf(
  user: Pick<AuthenticatedUser, 'id' | 'role'>,
  db: Database = getDatabase(),
): Promise<{ owned: OwnedStation[]; canCreate: boolean; moderated: OwnedStation[] }> {
  const [row] = await db
    .select({ canCreateStations: users.canCreateStations })
    .from(users)
    .where(eq(users.id, user.id));
  const [owned, created, moderated] = await Promise.all([
    ownedStations(user.id, db),
    createdStationCount(user.id, db),
    db
      .select({ slug: stations.slug, name: stations.name })
      .from(stationMembers)
      .innerJoin(stations, eq(stations.id, stationMembers.stationId))
      .where(eq(stationMembers.userId, user.id))
      .orderBy(asc(stations.createdAt)),
  ]);
  const allowed = user.role === 'admin' || Boolean(row?.canCreateStations);
  return { owned, canCreate: allowed && created < MAX_STATIONS_PER_OWNER, moderated };
}

/**
 * A new station, owned by whoever made it. Only someone a site admin has
 * whitelisted may, and only up to `MAX_STATIONS_PER_OWNER`. The station starts with
 * the default settings, no rules, and no stream.
 */
export async function createStation(
  input: { slug: string; name: string },
  owner: AuthenticatedUser,
  db: Database = getDatabase(),
): Promise<OwnedStation> {
  const slug = input.slug.trim().toLowerCase();
  const name = input.name.trim();
  if (RESERVED_SLUGS.has(slug)) {
    throw new StationAccessError('STATION_EXISTS', 'That name is taken.', 409);
  }

  return db.transaction(async (transaction) => {
    const [creator] = await transaction
      .select({ canCreateStations: users.canCreateStations })
      .from(users)
      .where(eq(users.id, owner.id));
    if (!creator?.canCreateStations && owner.role !== 'admin') {
      throw new StationAccessError(
        'STATION_CREATOR_REQUIRED',
        'Creating a station needs a site admin to allow it first.',
        403,
      );
    }
    // Serialised per owner, so two tabs cannot both slip under the limit.
    const lockKey = `station-owner:${owner.id}`;
    await transaction.execute(sql`select pg_advisory_xact_lock(hashtext(${lockKey}))`);
    if ((await createdStationCount(owner.id, transaction)) >= MAX_STATIONS_PER_OWNER) {
      throw new StationAccessError('STATION_LIMIT', 'You already own a station.', 409);
    }

    const [station] = await transaction
      .insert(stations)
      .values({ slug, name })
      .onConflictDoNothing()
      .returning({ id: stations.id, slug: stations.slug, name: stations.name });
    if (!station) throw new StationAccessError('STATION_EXISTS', 'That name is taken.', 409);

    await transaction.insert(stationSettings).values({ stationId: station.id });
    await transaction.insert(stationState).values({ stationId: station.id });
    await transaction.insert(streamWatch).values({ stationId: station.id });
    await transaction
      .insert(stationMembers)
      .values({ stationId: station.id, userId: owner.id, role: 'owner', addedByUserId: owner.id });
    // A new owner is tuned in to their station, so a playlist queued straight
    // after creating it lands there. Not while tracks wait somewhere else:
    // those would have to move, and that is theirs to choose.
    const [seat] = await transaction
      .select({ stationId: stationSeats.stationId })
      .from(stationSeats)
      .where(eq(stationSeats.userId, owner.id));
    if (!seat) {
      await transaction
        .update(users)
        .set({ tunedStationId: station.id })
        .where(eq(users.id, owner.id));
    }
    return { slug: station.slug, name: station.name };
  });
}

/**
 * Deletes a station and everything that is only its own: its queue and history,
 * settings, rules, moderators, seats, and OBS sources. Listeners tuned to it fall
 * back to the main station, and the moderation log keeps its rows. The main
 * station is the site itself and cannot go.
 */
export async function deleteStation(stationId: string, db: Database = getDatabase()): Promise<void> {
  if (stationId === MAIN_STATION_ID) {
    throw new StationAccessError('MAIN_STATION', 'The main station cannot be deleted.', 409);
  }
  await db.delete(stations).where(eq(stations.id, stationId));
}

/** Who runs a station, owners first. */
export async function listStationModerators(
  stationId: string,
  db: Database = getDatabase(),
): Promise<StationModerator[]> {
  return db
    .select({ id: users.id, username: users.username, role: stationMembers.role })
    .from(stationMembers)
    .innerJoin(users, eq(users.id, stationMembers.userId))
    .where(eq(stationMembers.stationId, stationId))
    .orderBy(asc(stationMembers.role), asc(users.username));
}

/**
 * Who a listener can message about a station: its owner and mods, then the
 * site admins who are not already among them. Public, so only what a name in
 * the station's own lists shows. Whoever runs the site (a root admin) is listed
 * apart, as `developer`, even when they also hold a role here: they take
 * problems with the site and ideas for it, not moderation.
 */
export async function listStationStaff(
  stationId: string,
  db: Database = getDatabase(),
): Promise<StationStaff[]> {
  const person = {
    id: users.id,
    username: users.username,
    avatarUrl: users.avatarUrl,
    role: users.role,
    team: users.team,
    flair: users.flair,
    topEmote: users.topEmote,
  };
  const [members, admins] = await Promise.all([
    db
      .select({ user: person, stationRole: stationMembers.role })
      .from(stationMembers)
      .innerJoin(users, eq(users.id, stationMembers.userId))
      .where(eq(stationMembers.stationId, stationId))
      .orderBy(asc(stationMembers.role), asc(users.username)),
    db
      .select({ ...person, dggUserId: users.dggUserId })
      .from(users)
      .where(eq(users.role, 'admin'))
      .orderBy(asc(users.username)),
  ]);
  const roots = getAdminUserIds(getEnv());
  const people = admins.map(({ dggUserId, ...user }) => ({ user, root: roots.has(dggUserId) }));
  const developers = people.filter(({ root }) => root).map(({ user }) => user);
  const apart = new Set(developers.map(({ id }) => id));
  const listed = new Set(members.map(({ user }) => user.id));
  return [
    ...members
      .filter(({ user }) => !apart.has(user.id))
      .map(({ user, stationRole }) => ({ user, role: stationRole })),
    ...people
      .filter(({ user, root }) => !root && !listed.has(user.id))
      .map(({ user }) => ({ user, role: 'admin' as const })),
    ...developers.map((user) => ({ user, role: 'developer' as const })),
  ];
}

/**
 * Adds or removes one of a station's moderators. An owner's row is left alone:
 * ownership changes hands some other way, never by unticking a box.
 */
export async function setStationModerator(
  stationId: string,
  username: string,
  role: 'coowner' | 'mod' | null,
  actor: AuthenticatedUser,
  db: Database = getDatabase(),
): Promise<void> {
  // Somebody becomes known to the station by signing in once, so a name nobody
  // has signed in with yet cannot be made a moderator.
  const [target] = await db
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(${users.username}) = lower(${username.trim()})`)
    .limit(1);
  if (!target) {
    throw new StationAccessError(
      'USER_NOT_FOUND',
      'Nobody by that name has signed in to the radio yet.',
      404,
    );
  }
  const userId = target.id;

  const [current] = await db
    .select({ role: stationMembers.role })
    .from(stationMembers)
    .where(and(eq(stationMembers.stationId, stationId), eq(stationMembers.userId, userId)));
  if (current?.role === 'owner') {
    throw new StationAccessError('STATION_OWNER', 'That user owns this station.', 409);
  }

  if (role) {
    // Also how a mod becomes a co-owner and back.
    await db
      .insert(stationMembers)
      .values({ stationId, userId, role, addedByUserId: actor.id })
      .onConflictDoUpdate({
        target: [stationMembers.stationId, stationMembers.userId],
        set: { role, addedByUserId: actor.id },
      });
  } else {
    await db
      .delete(stationMembers)
      .where(and(eq(stationMembers.stationId, stationId), eq(stationMembers.userId, userId)));
  }
}

/**
 * Makes someone an owner of a station, or takes that away. Only a site admin
 * does this: it is how a station without an owner of its own (the main one)
 * gets the people who run it, and how a station changes hands. A mod made an
 * owner stops being only a mod; an owner taken off leaves the station's list.
 */
export async function setStationOwner(
  stationId: string,
  username: string,
  owner: boolean,
  admin: AuthenticatedUser,
  db: Database = getDatabase(),
): Promise<void> {
  const [target] = await db
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(${users.username}) = lower(${username.trim()})`)
    .limit(1);
  if (!target) {
    throw new StationAccessError('USER_NOT_FOUND', 'Nobody by that name has signed in to the radio yet.', 404);
  }

  if (owner) {
    await db
      .insert(stationMembers)
      .values({ stationId, userId: target.id, role: 'owner', addedByUserId: admin.id })
      .onConflictDoUpdate({
        target: [stationMembers.stationId, stationMembers.userId],
        set: { role: 'owner', addedByUserId: admin.id },
      });
  } else {
    const [removed] = await db
      .delete(stationMembers)
      .where(
        and(
          eq(stationMembers.stationId, stationId),
          eq(stationMembers.userId, target.id),
          eq(stationMembers.role, 'owner'),
        ),
      )
      .returning({ userId: stationMembers.userId });
    if (!removed) throw new StationAccessError('NOT_AN_OWNER', 'That user does not own this station.', 409);
  }

  await db.insert(moderationActions).values({
    actorUserId: admin.id,
    action: owner ? 'add_station_owner' : 'remove_station_owner',
    stationId,
    details: { userId: target.id },
  });
}
