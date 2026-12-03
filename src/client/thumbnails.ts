/**
 * A track's picture at the size of a list row. The stored thumbnail is the
 * largest the provider has (YouTube's is 1280 × 720, about 100 KB), right for
 * the player's stage; a row shows it 40 to 60 pixels wide, so it asks for the
 * provider's small one instead: YouTube's 320 × 180, SoundCloud's 300 × 300.
 * Any other address is left as it is.
 */
export function smallThumbnail(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (/^i\d?\.ytimg\.com$/.test(parsed.hostname)) {
    const id = youTubeId(parsed);
    return id ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : url;
  }
  if (/\.sndcdn\.com$/.test(parsed.hostname)) {
    return url.replace(/-(?:t500x500|original|crop|t\d+x\d+)\.(jpg|png)$/, '-t300x300.$1');
  }
  return url;
}

function youTubeId(url: URL): string | null {
  return /^\/vi(?:_webp)?\/([A-Za-z0-9_-]{6,20})\//.exec(url.pathname)?.[1] ?? null;
}

/** Up to this wide (CSS pixels), the player's stage is a phone's or a small frame's. */
const NARROW_STAGE = '(max-width: 700px)';

/**
 * The picture behind the player while the video loads (and the page's largest
 * paint). On a narrow screen YouTube's 480 × 360 picture is plenty: its black
 * bars fall outside the stage, which covers 16 : 9 of it. Every video has it,
 * unlike the in-between sizes. Wider screens keep the stored 1280 × 720 one.
 */
export function stageThumbnail(url: string, narrow = isNarrowScreen()): string {
  if (!narrow) return url;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (!/^i\d?\.ytimg\.com$/.test(parsed.hostname)) return url;
  const id = youTubeId(parsed);
  return id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : url;
}

function isNarrowScreen(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(NARROW_STAGE).matches;
}
