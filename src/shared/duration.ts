/** A length in seconds as m:ss, the way tracks and the station's limit show it. */
export function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}

/**
 * The longest track a station plays now. With a shortest limit set (above 0),
 * the station's limit is shared among the people in its queue, in whole
 * minutes, and never drops below that shortest limit: alone you get it all,
 * and with a full queue nobody waits long between turns. 0 turns that off and
 * the station's limit always applies.
 */
export function durationLimit(maxSeconds: number, shortestSeconds: number, people: number): number {
  if (shortestSeconds <= 0) return maxSeconds;
  const shared = Math.floor(maxSeconds / Math.max(1, people) / 60) * 60;
  return Math.min(maxSeconds, Math.max(shortestSeconds, shared));
}

/** Why a track over the station's limit for now waits: for a tooltip or a screen reader. */
export function waitingNote(limit: { seconds: number; people: number }): string {
  return `Longer than the ${formatDuration(limit.seconds)} limit while ${limit.people} people are in the queue, so it waits until the queue is smaller. Shorter tracks in the same queue play first.`;
}
