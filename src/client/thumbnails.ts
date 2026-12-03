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
    const id = /^\/vi(?:_webp)?\/([A-Za-z0-9_-]{6,20})\//.exec(parsed.pathname)?.[1];
    return id ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : url;
  }
  if (/\.sndcdn\.com$/.test(parsed.hostname)) {
    return url.replace(/-(?:t500x500|original|crop|t\d+x\d+)\.(jpg|png)$/, '-t300x300.$1');
  }
  return url;
}
