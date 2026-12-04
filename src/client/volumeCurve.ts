/**
 * The volume slider follows loudness rather than the raw level. YouTube and
 * SoundCloud both take a level that is linear in amplitude (50 plays at half
 * the amplitude, only 6 dB down), which leaves the quiet end, where the radio
 * sits beside a stream, squeezed into the slider's bottom fifth. Every
 * controller goes through this: the station's slider, the listen embed's, and
 * the volume a framing page or Glorp's card sends.
 */

/** How far down the slider's quiet end is, above silence, in decibels. */
export const VOLUME_CURVE_RANGE_DB = 40;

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
