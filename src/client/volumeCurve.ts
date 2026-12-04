/**
 * The volume slider follows loudness rather than the raw level. YouTube and
 * SoundCloud both take a level that is linear in amplitude (50 plays at half
 * the amplitude, only 6 dB down), which leaves the quiet end, where the radio
 * sits beside a stream, squeezed into the slider's bottom fifth. Every
 * controller goes through this: the station's slider, the listen embed's, and
 * the volume a framing page or Glorp's card sends.
 *
 * On unless the listener switches it off with the button by the slider; the
 * choice is kept in this browser.
 */
const STORAGE_KEY = 'dgg-radio:volume-curve';

export function readVolumeCurve(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function writeVolumeCurve(on: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, on ? 'on' : 'off');
  } catch {
    // Only for this visit.
  }
}

/**
 * A slider position, 0 to 100, as the level to hand a provider, 0 to 100: the
 * square of the slider, so half way is 12 dB down and a fifth of the way 28.
 * A first try spread the slider evenly over 40 dB (half way 20 dB down), which
 * suited a listener under a stream but left one who listens louder only the
 * top third. Whole numbers only, and never below 1 short of silence: YouTube's
 * volume is a whole number, and an unmuted YouTube player at 0 plays at 5,
 * louder than the step above it.
 */
export function curvedVolume(volume: number): number {
  if (volume <= 0) return 0;
  return Math.max(1, Math.round((Math.min(100, volume) / 100) ** 2 * 100));
}
