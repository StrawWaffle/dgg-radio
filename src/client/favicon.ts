import type { Team } from '../shared/contracts';
import { sitePath } from './paths';

/** YAM for everyone, and pepeJAM for a listener on team PEPE. The header logo keeps both. */
export function faviconFor(team: Team | null | undefined): string {
  return sitePath(team === 'pepe' ? '/emotes/pepeJAM.png' : '/emotes/YAM.png');
}

/**
 * Points the page's icon at the listener's team. Swapped once the snapshot
 * says who is signed in; the prerendered page starts on the default.
 */
export function showTeamFavicon(team: Team | null | undefined): void {
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  const href = faviconFor(team);
  if (link && link.getAttribute('href') !== href) link.setAttribute('href', href);
}
