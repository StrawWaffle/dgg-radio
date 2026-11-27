import { describe, expect, it } from 'vitest';
import { youtubeSearchNote } from './search';

describe('youtubeSearchNote', () => {
  it('explains an empty YouTube answer and a failed one, and stays quiet otherwise', () => {
    expect(youtubeSearchNote('ok', 'Paste the link.')).toBeNull();
    expect(youtubeSearchNote('empty', 'Use Paste a link instead.')).toBe(
      "YouTube showed nothing for this search. It hides results for some words unless you're signed in. Use Paste a link instead.",
    );
    expect(youtubeSearchNote('failed', 'Use Paste a link instead.')).toBe(
      "YouTube search didn't answer just now. Try again, or use Paste a link instead.",
    );
  });
});
