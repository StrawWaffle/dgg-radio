// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { faviconFor, showTeamFavicon } from './favicon';

describe('the favicon by team', () => {
  it('is YAM by default and pepeJAM for team PEPE', () => {
    expect(faviconFor(null)).toBe('/emotes/YAM.png');
    expect(faviconFor('yee')).toBe('/emotes/YAM.png');
    expect(faviconFor('pepe')).toBe('/emotes/pepeJAM.png');
  });

  it('swaps the page icon, and back', () => {
    document.head.innerHTML = '<link rel="icon" type="image/png" href="/emotes/YAM.png">';
    showTeamFavicon('pepe');
    expect(document.querySelector('link[rel="icon"]')!.getAttribute('href')).toBe('/emotes/pepeJAM.png');
    showTeamFavicon(null);
    expect(document.querySelector('link[rel="icon"]')!.getAttribute('href')).toBe('/emotes/YAM.png');
  });
});
