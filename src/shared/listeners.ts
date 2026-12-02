import type { StationListeners } from './contracts';

/** "a, b and c", or the first few and how many more. */
function names(list: readonly string[], max = 12): string {
  const shown = list.slice(0, max);
  const rest = list.length - shown.length;
  if (rest > 0) return `${shown.join(', ')} and ${rest} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : (shown[0] ?? '');
}

/**
 * Who is with a station, in full, for a tooltip: everyone, then the station
 * page and the stream apart, with the names that are public.
 */
export function listenersSummary(listeners: StationListeners, stationName: string): string {
  const { count, site, stream, nicks, watching } = listeners;
  const lines = [`${count} with ${stationName}`];
  const unnamed = Math.max(0, site - nicks.length);
  let onSite = `${site} on the site`;
  if (nicks.length > 0) onSite += `: ${names(nicks)}`;
  if (unnamed > 0) {
    onSite += `${nicks.length > 0 ? ', and ' : ': '}${unnamed} not named (signed out, paused, or not shown as listening)`;
  }
  lines.push(onSite);
  if (watching.length > 0) {
    const both = watching.length - stream;
    lines.push(
      `${stream} watching its stream in destiny.gg chat: ${names(watching)}` +
        (both > 0 ? ` (${both} of them also on the site, counted once)` : ''),
    );
  } else {
    lines.push('Nobody watching its stream in destiny.gg chat');
  }
  return lines.join('\n');
}
