import { describe, expect, it } from 'vitest';
import { appPathOf, routeFor } from './routes';

describe('which listener page a path is', () => {
  it('serves the station, its siblings and the pages behind a shell', () => {
    expect(routeFor('/')).toEqual({ view: 'station', slug: 'main' });
    expect(routeFor('/player')).toEqual({ view: 'station', slug: 'main' });
    expect(routeFor('/s/late-night')).toEqual({ view: 'station', slug: 'late-night' });
    expect(routeFor('/history/')).toEqual({ view: 'history' });
    expect(routeFor('/stats')).toEqual({ view: 'stats' });
    expect(routeFor('/stations')).toEqual({ view: 'stations' });
    expect(routeFor('/playlists')).toEqual({ view: 'playlists' });
    expect(routeFor('/playlists/import')).toEqual({ view: 'import' });
    expect(routeFor('/glorp')).toEqual({ view: 'glorp' });
    expect(routeFor('/profile/Alice')).toEqual({ view: 'profile' });
    expect(routeFor('/track/youtube/abc')).toEqual({ view: 'track' });
    expect(routeFor('/artist/soundcloud/someone')).toEqual({ view: 'artist' });
  });

  it('leaves admin, the embeds and sign-in to ordinary page loads', () => {
    expect(routeFor('/admin')).toBeNull();
    expect(routeFor('/embed/player')).toBeNull();
    expect(routeFor('/auth/callback')).toBeNull();
    expect(routeFor('/profile/a/b')).toBeNull();
    expect(routeFor('/queup-export-playlists.js')).toBeNull();
    expect(routeFor('/youtube-music-export-playlists.js')).toBeNull();
  });

  it('only takes links on this site', () => {
    expect(appPathOf(new URL('https://radio.test/history?page=2'), 'https://radio.test')).toBe('/history');
    expect(appPathOf(new URL('https://elsewhere.test/history'), 'https://radio.test')).toBeNull();
  });
});
