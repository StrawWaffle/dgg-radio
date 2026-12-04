/**
 * Experimental, off unless a browser opts in: the volume slider follows
 * loudness instead of the raw level. The providers take a level that is linear
 * in amplitude, so half way is only 6 dB down and the quiet end the radio needs
 * beside a stream is squeezed into the slider's bottom fifth.
 *
 * Opening any page with `?volume-curve=on` turns it on for this browser, and
 * `?volume-curve=off` turns it back off. It is kept here rather than read from
 * the URL each time, because the station tab is also opened and reloaded by
 * links that carry no such parameter (Glorp's Listen, a restored session).
 */
const STORAGE_KEY = 'dgg-radio:volume-curve';
const PARAM = 'volume-curve';

/** How far down the slider's quiet end is, above silence, in decibels. */
export const VOLUME_CURVE_RANGE_DB = 40;

export function volumeCurveEnabled(search = window.location.search): boolean {
  const asked = new URLSearchParams(search).get(PARAM);
  try {
    if (asked === 'on' || asked === 'off') window.localStorage.setItem(STORAGE_KEY, asked);
    return window.localStorage.getItem(STORAGE_KEY) === 'on';
  } catch {
    // No storage: the parameter still holds for this page.
    return asked === 'on';
  }
}

/**
 * A slider position, 0 to 100, as the level to hand a provider, 0 to 100:
 * 100 is full, every step below is an equal fraction of the range in decibels,
 * and 0 is silence. Whole numbers only, and never below 1 short of silence:
 * YouTube's volume is a whole number, and an unmuted YouTube player at 0 plays
 * at 5, louder than the step above it.
 */
export function curvedVolume(volume: number): number {
  if (volume <= 0) return 0;
  const decibels = ((Math.min(100, volume) - 100) / 100) * VOLUME_CURVE_RANGE_DB;
  return Math.max(1, Math.round(100 * 10 ** (decibels / 20)));
}
