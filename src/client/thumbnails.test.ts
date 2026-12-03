import { describe, expect, it } from 'vitest';
import { smallThumbnail, stageThumbnail } from './thumbnails';

describe("a track's picture for a list row", () => {
  it("asks YouTube for its 320 × 180 picture, whatever size was stored", () => {
    expect(smallThumbnail('https://i.ytimg.com/vi/abcDEF_-123/maxresdefault.jpg')).toBe('https://i.ytimg.com/vi/abcDEF_-123/mqdefault.jpg');
    expect(smallThumbnail('https://i.ytimg.com/vi/8SZIvzdxcnE/hq720.jpg?sqp=xyz&rs=abc')).toBe('https://i.ytimg.com/vi/8SZIvzdxcnE/mqdefault.jpg');
    expect(smallThumbnail('https://i9.ytimg.com/vi_webp/8SZIvzdxcnE/sddefault.webp')).toBe('https://i.ytimg.com/vi/8SZIvzdxcnE/mqdefault.jpg');
  });

  it("asks SoundCloud for its 300 × 300 artwork", () => {
    expect(smallThumbnail('https://i1.sndcdn.com/artworks-abc123-xyz-t500x500.jpg')).toBe('https://i1.sndcdn.com/artworks-abc123-xyz-t300x300.jpg');
    expect(smallThumbnail('https://i1.sndcdn.com/avatars-abc-original.png')).toBe('https://i1.sndcdn.com/avatars-abc-t300x300.png');
  });

  it('leaves anything else alone', () => {
    expect(smallThumbnail('https://example.test/a.jpg')).toBe('https://example.test/a.jpg');
    expect(smallThumbnail('https://i.ytimg.com/an/odd/path.jpg')).toBe('https://i.ytimg.com/an/odd/path.jpg');
    expect(smallThumbnail('not a url')).toBe('not a url');
  });
});

describe("the picture behind the player", () => {
  const big = 'https://i.ytimg.com/vi/abcDEF_-123/maxresdefault.jpg';
  it("is YouTube's 480 × 360 one on a narrow screen", () => {
    expect(stageThumbnail(big, true)).toBe('https://i.ytimg.com/vi/abcDEF_-123/hqdefault.jpg');
  });
  it('stays the stored one on a wide screen, and for anything not YouTube', () => {
    expect(stageThumbnail(big, false)).toBe(big);
    expect(stageThumbnail('https://i1.sndcdn.com/artworks-a-t500x500.jpg', true)).toBe('https://i1.sndcdn.com/artworks-a-t500x500.jpg');
  });
});
