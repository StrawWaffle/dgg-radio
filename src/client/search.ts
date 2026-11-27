import type { YouTubeSearchStatus } from '../shared/contracts';

/**
 * A line under the search results when YouTube's half came back with nothing.
 * `paste` says where a link can go instead on this page.
 */
export function youtubeSearchNote(status: YouTubeSearchStatus, paste: string): string | null {
  if (status === 'empty') {
    return `YouTube showed nothing for this search. It hides results for some words unless you're signed in. ${paste}`;
  }
  if (status === 'failed') return `YouTube search didn't answer just now. Try again, or ${paste.charAt(0).toLowerCase()}${paste.slice(1)}`;
  return null;
}
