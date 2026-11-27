import type { SearchProvider, YouTubeSearchStatus } from '../shared/contracts';

/** The search route for a query, and for one provider when the listener chose one. */
export function searchPath(query: string, provider: SearchProvider): string {
  const params = new URLSearchParams({ q: query });
  if (provider !== 'all') params.set('provider', provider);
  return `/api/search?${params}`;
}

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
