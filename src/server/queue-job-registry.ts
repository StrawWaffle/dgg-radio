import type { QueueJobProgress } from '../shared/contracts';

/**
 * The playlist jobs this process is running or has finished, one per listener
 * (queue-jobs.ts). Apart from the runner so the station snapshot can read it
 * without importing what the runner imports.
 */
export interface Job extends QueueJobProgress {
  userId: string;
  stationId: string;
}

export const jobs = new Map<string, Job>();

/** The listener's latest job, running or finished, for their station snapshot. */
export function queueJobFor(userId: string): QueueJobProgress | null {
  const job = jobs.get(userId);
  if (!job) return null;
  const { userId: _user, stationId: _station, ...progress } = job;
  return { ...progress, skipped: [...progress.skipped] };
}
