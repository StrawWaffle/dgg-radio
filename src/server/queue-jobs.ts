import { and, eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { MAX_PLAYLIST_TRACKS, type QueueJobProgress, type QueueJobStart } from '../shared/contracts';
import { jobs, queueJobFor, type Job } from './queue-job-registry';
import type { AuthenticatedUser } from './auth';
import { getDatabase, type Database } from './db/client';
import { media, queueItems } from './db/schema';
import { checksUsedToday, DAILY_CHECKS, recordLookupUsage } from './lookup-usage';
import { cachedLinks, lookupKey, lookupManyCached, warmYouTubeLookups } from './media-cache';
import { assertCanQueueHere, enqueueMedia, getSettingsFor, StationError } from './station';
import { stationRoleOf } from './stations';
import { getEnv } from './env';
import { listPlaylistTrackUrls, parsePlaylistUrl } from './media';

/**
 * Adding a whole playlist to someone's queue, in the background.
 *
 * One click queues all of it, up to the playlist cap. The job works through it
 * fifty tracks at a time: lookups first, in one batch (one YouTube unit per
 * fifty), then each track through the station's ordinary request path, so the
 * tracks appear in the listener's queue as they are checked. Tracks already in
 * their queue or playing are left out before anything is asked.
 *
 * Added next, the tracks go to the top of the queue instead, in the
 * playlist's order (`positionBelow` in station.ts).
 *
 * Track checks that miss the cache count against a daily allowance per person
 * (lookup-usage.ts); when it runs out the job stops and says to come back
 * tomorrow.
 *
 * Jobs live in this process. The API is a single instance, so that is enough;
 * a restart loses the running job, but nothing it already added, and adding
 * the playlist again picks up where it stopped, because what is already queued
 * is skipped for free.
 */

const BATCH = 50;
/** How many skipped tracks a job remembers to show. */
const SKIPPED_SHOWN = 20;

/** What to add: the links in order, and the YouTube units it took to list them. */
export interface QueueJobSource {
  label: string;
  urls: string[];
  listingUnits: number;
}

/**
 * Whether a job would use a large part of what the listener has left today.
 * Half of what is left is the line: past it the listener is asked first, and
 * nothing about the numbers is shown to them.
 */
/** A YouTube playlist or SoundCloud set as something to add, up to the playlist cap. */
export async function providerPlaylistSource(url: string): Promise<QueueJobSource> {
  const parsed = parsePlaylistUrl(url);
  const urls = await listPlaylistTrackUrls(parsed, { youtubeApiKey: getEnv().YOUTUBE_API_KEY }, MAX_PLAYLIST_TRACKS);
  if (urls.length === 0) throw new StationError('PLAYLIST_EMPTY', 'That playlist has no playable tracks.');
  return {
    label: 'the playlist',
    urls,
    // playlistItems costs a unit for every page of fifty; a SoundCloud set costs none.
    listingUnits: parsed.provider === 'youtube' ? Math.ceil(urls.length / BATCH) : 0,
  };
}

export function needsConfirmation(newChecks: number, remaining: number): boolean {
  return newChecks > 0 && newChecks >= remaining / 2;
}

async function allowanceFor(user: AuthenticatedUser, stationId: string, db: Database): Promise<number> {
  if (user.role === 'admin') return DAILY_CHECKS.moderator;
  return (await stationRoleOf(user, stationId, db)) ? DAILY_CHECKS.moderator : DAILY_CHECKS.listener;
}

/** Keys of what the listener already has queued or playing, anywhere. */
async function alreadyQueued(userId: string, db: Database): Promise<Set<string>> {
  const rows = await db
    .select({ canonicalUrl: media.canonicalUrl })
    .from(queueItems)
    .innerJoin(media, eq(media.id, queueItems.mediaId))
    .where(and(eq(queueItems.requestedByUserId, userId), inArray(queueItems.status, ['queued', 'playing'])));
  return new Set(rows.map((row) => lookupKey(row.canonicalUrl)).filter((key): key is string => key !== null));
}

export async function startQueueJob(
  stationId: string,
  user: AuthenticatedUser,
  source: QueueJobSource,
  {
    confirmed = false,
    next = false,
    notify,
    db = getDatabase(),
  }: { confirmed?: boolean; next?: boolean; notify: (stationId: string) => void; db?: Database },
): Promise<QueueJobStart> {
  if (jobs.get(user.id)?.state === 'running') {
    throw new StationError('QUEUE_JOB_RUNNING', 'Your last playlist is still being added. Wait for it to finish.', 409);
  }
  await assertCanQueueHere(stationId, user.id, db);
  if (source.listingUnits > 0) await recordLookupUsage(user.id, { checks: 0, youtubeUnits: source.listingUnits }, db);

  // Each track once, and none that is already waiting or playing for them.
  const queued = await alreadyQueued(user.id, db);
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const url of source.urls) {
    const key = lookupKey(url) ?? url;
    if (seen.has(key) || queued.has(key)) continue;
    seen.add(key);
    urls.push(url);
    if (urls.length >= MAX_PLAYLIST_TRACKS) break;
  }
  if (urls.length === 0) {
    return { status: 'nothing', message: 'Those tracks are all in your queue already.' };
  }

  const allowance = await allowanceFor(user, stationId, db);
  if (!confirmed) {
    const cached = await cachedLinks(urls, db);
    const remaining = allowance - (await checksUsedToday(user.id, db));
    if (needsConfirmation(urls.length - cached.size, remaining)) return { status: 'confirm' };
  }

  const job: Job = {
    id: randomUUID(),
    userId: user.id,
    stationId,
    label: source.label,
    total: urls.length,
    done: 0,
    added: 0,
    skipped: [],
    state: 'running',
    message: null,
  };
  jobs.set(user.id, job);
  void runQueueJob(job, urls, user, allowance, next, notify, db).catch((error: unknown) => {
    job.state = 'failed';
    job.message = `Added ${job.added}. Adding the rest failed: ${error instanceof Error ? error.message : 'something broke'}.`;
    notify(stationId);
  });
  return { status: 'started', total: urls.length };
}

async function runQueueJob(
  job: Job,
  urls: string[],
  user: AuthenticatedUser,
  allowance: number,
  next: boolean,
  notify: (stationId: string) => void,
  db: Database,
): Promise<void> {
  const { targetCountry } = await getSettingsFor(job.stationId, db);
  const skip = (title: string, reason: string) => {
    if (job.skipped.length < SKIPPED_SHOWN) job.skipped.push({ title, reason });
  };
  // Added next, each track goes just below the last one this job added.
  let after: string | null = null;

  for (let start = 0; start < urls.length; start += BATCH) {
    let batch = urls.slice(start, start + BATCH);

    // New checks cost the allowance; the batch stops at the first one it can't pay for.
    const cached = await cachedLinks(batch, db);
    let left = allowance - (await checksUsedToday(user.id, db));
    let cut = batch.length;
    for (const [index, url] of batch.entries()) {
      if (cached.has(url)) continue;
      if (left <= 0) {
        cut = index;
        break;
      }
      left -= 1;
    }
    const outOfAllowance = cut < batch.length;
    batch = batch.slice(0, cut);

    const uncached = batch.filter((url) => !cached.has(url));
    const uncachedYouTube = uncached.filter((url) => lookupKey(url)?.startsWith('youtube:'));
    await warmYouTubeLookups(uncachedYouTube, db);
    const resolved = await lookupManyCached(batch, targetCountry, db);
    await recordLookupUsage(
      user.id,
      // One videos.list call per fifty YouTube links, then nothing per track.
      { checks: uncached.length, youtubeUnits: Math.ceil(uncachedYouTube.length / BATCH) },
      db,
    );

    for (const url of batch) {
      const found = resolved.get(url);
      if (!found || found instanceof Error) {
        skip(url, found?.message ?? 'Could not be read.');
      } else {
        try {
          const below = next ? { after, room: job.total - job.done } : undefined;
          const { id } = await enqueueMedia(job.stationId, url, user, db, { lookupCounted: true, below });
          after = id;
          job.added += 1;
        } catch (error) {
          skip(found.title, error instanceof Error ? error.message : 'Could not be queued.');
        }
      }
      job.done += 1;
    }
    notify(job.stationId);

    if (outOfAllowance) {
      job.state = 'stopped';
      job.message = `Added ${job.added}. You can add the rest tomorrow.`;
      notify(job.stationId);
      return;
    }
  }

  job.state = 'done';
  const missed = job.total - job.added;
  job.message = `Added ${job.added} of ${job.total} from ${job.label}.${missed > 0 ? ` ${missed} could not go in.` : ''}`;
  notify(job.stationId);
}

/**
 * The listener has read what came of their job, so it is forgotten. Jobs live
 * in this process and only a finished one shows a Dismiss, so forgetting it is
 * all a dismissal needs: every device's next snapshot has no job to show. A
 * running job, or an id that is no longer their latest, is left alone.
 */
export function dismissQueueJob(userId: string, jobId: string): void {
  const job = jobs.get(userId);
  if (job?.id === jobId && job.state !== 'running') jobs.delete(userId);
}

/** For tests: forget every job. */
export function clearQueueJobs(): void {
  jobs.clear();
}

/** For tests: wait for a listener's running job to finish. */
export async function settledQueueJob(userId: string): Promise<QueueJobProgress | null> {
  for (let tries = 0; tries < 1_200 && jobs.get(userId)?.state === 'running'; tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return queueJobFor(userId);
}
