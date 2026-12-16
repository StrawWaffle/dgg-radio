// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  HistoryEntry,
  ArchiveStats,
  LegacyHistoryPage,
  PlaylistLibrary,
  StationMedia,
  StationUser,
  UserProfile,
} from '../shared/contracts';
import CommunityPage from './CommunityPage';
import { ToastProvider } from './Toasts';

const API = 'http://api.test';

const listener: StationUser = {
  id: '11111111-1111-4111-8111-111111111111',
  username: 'Alice',
  avatarUrl: null,
  role: 'listener',
  team: null,
  flair: null,
  topEmote: null,
};

const track: StationMedia = {
  id: '22222222-2222-4222-8222-222222222222',
  provider: 'youtube',
  providerMediaId: 'profile1',
  providerArtistId: 'channel-profile1',
  canonicalUrl: 'https://www.youtube.com/watch?v=profile1',
  title: 'Profile History Track',
  artist: 'The Requester',
  durationSeconds: 185,
  thumbnailUrl: null,
};

const profile: UserProfile = {
  user: listener,
  joinedAt: '2026-08-01T12:00:00.000Z',
  lastSeenAt: '2026-08-30T12:00:00.000Z',
  isSelf: true,
  chatCheckedAt: null,
  stats: {
    requests: 1,
    plays: 1,
    played: 1,
    skipped: 0,
    upvotes: 2,
    downvotes: 0,
    score: 2,
    averageVotesPerPlay: 2,
    averageScorePerPlay: 2,
  },
  history: [
    {
      id: '33333333-3333-4333-8333-333333333333',
      station: { slug: 'main', name: 'dggJams' },
      media: track,
      genres: null,
      requestedBy: listener,
      status: 'played',
      requestedAt: '2026-08-30T11:55:00.000Z',
      startedAt: '2026-08-30T12:00:00.000Z',
      finishedAt: '2026-08-30T12:03:05.000Z',
      upvotes: 2,
      downvotes: 0,
    },
  ],
};

const library: PlaylistLibrary = {
  playlists: [
    {
      id: '44444444-4444-4444-8444-444444444444',
      name: 'Saved tracks', builtIn: false,
      trackCount: 0,
      updatedAt: '2026-08-30T12:00:00.000Z',
    },
  ],
  memberships: {},
};

let playlistStatus = 200;
/** The media row an archived track resolves to the first time it is saved. */
const resolvedMediaId = '66666666-6666-4666-8666-666666666666';
/** What `/api/history/legacy` answers. Empty by default, as an un-imported station is. */
let legacyPage: LegacyHistoryPage = { entries: [], total: 0 };
/** What `/api/archive/stats` answers. */
const archiveStats: ArchiveStats = {
  totals: { plays: 62_729, tracks: 42_344, people: 1_090, since: '2024-10-20T08:03:40.000Z' },
  tracks: [],
  jammers: [{ requesterName: 'queup-top', plays: 5, upvotes: 9, downvotes: 1, score: 8 }],
  genres: { genres: [], coverage: { labelledTracks: 0, tracks: 0 } },
  period: { year: null, month: null },
  periods: [{ year: 2025, months: [1] }],
};
const stationHistory: HistoryEntry[] = [
  { ...profile.history[0]!, id: '55555555-5555-4555-8555-555555555555' },
];

beforeEach(() => {
  playlistStatus = 200;
  legacyPage = { entries: [], total: 0 };
  window.history.replaceState({}, '', '/profile/Alice');
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      const playlistRequest = url.includes('/api/playlists');
      const body = url.endsWith('/api/me')
        ? { me: listener, listenerCount: 1, tunedStation: { slug: 'main', name: 'DGG Radio' }, inQueue: false, stations: { owned: [], canCreate: false, moderated: [] } }
        : url.endsWith('/api/stations')
          ? { stations: [] }
        : url.includes('/api/archive/stats')
          ? archiveStats
        : url.includes('/api/history/legacy')
          ? legacyPage
          : url.includes('/api/history')
            ? { entries: stationHistory, total: stationHistory.length }
            : url.includes('/legacy/')
              ? { mediaId: resolvedMediaId, saved: true }
              : playlistRequest
                ? playlistStatus === 200
                  ? library
                  : { error: { code: 'PLAYLIST_LOAD_FAILED', message: 'The playlist library could not be loaded.' } }
                : profile;
      // The stats page's answer isn't stood in for: it says it couldn't read them.
      if (url.includes('/api/stats')) return Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve(null) } as Response);
      return Promise.resolve({
        ok: !playlistRequest || playlistStatus === 200,
        status: playlistRequest ? playlistStatus : 200,
        json: () => Promise.resolve(body),
      } as Response);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('profile history', () => {
  it('lets a signed-in listener save a track to a playlist', async () => {
    render(<CommunityPage apiUrl={API} view="profile" />, { wrapper: ToastProvider });

    expect(
      await screen.findByRole('button', { name: `Save ${track.title} to a playlist` }),
    ).toBeDefined();
  });

  it('explains when playlist saving is unavailable on a profile', async () => {
    playlistStatus = 500;

    render(<CommunityPage apiUrl={API} view="profile" />, { wrapper: ToastProvider });

    expect((await screen.findByRole('alert')).textContent).toContain(
      'The playlist library could not be loaded. Saving to a playlist is unavailable.',
    );
  });
});


describe('which station the history and stats are about', () => {
  const asked = (path: string) =>
    vi.mocked(fetch).mock.calls.map(([input]) => String(input)).filter((url) => url.includes(path));

  it('opens on the station you are tuned to, and asks for nothing before it is known', async () => {
    window.history.replaceState({}, '', '/history');
    render(<CommunityPage apiUrl={API} view="history" />, { wrapper: ToastProvider });

    await screen.findByText(track.title);
    const history = asked('/api/history?');
    expect(history.length).toBeGreaterThan(0);
    expect(history.every((url) => url.includes('station=main'))).toBe(true);
    // One list, one station: no column saying which.
    expect(screen.queryByRole('columnheader', { name: 'Station' })).toBeNull();
  });

  it('shows every station for station=all, each play with its station, and keeps it in the link', async () => {
    window.history.replaceState({}, '', '/history?station=all');
    render(<CommunityPage apiUrl={API} view="history" />, { wrapper: ToastProvider });

    await screen.findByText(track.title);
    expect(asked('/api/history?').every((url) => !url.includes('station='))).toBe(true);
    expect(screen.getByRole('columnheader', { name: 'Station' })).toBeDefined();
    expect(screen.getByRole('link', { name: 'dggJams' }).getAttribute('href')).toBe('/');
    fireEvent.change(screen.getByRole('textbox', { name: 'Search the history' }), { target: { value: 'snow' } });
    fireEvent.click(screen.getByRole('button', { name: /Search/ }));
    await waitFor(() => expect(window.location.search).toContain('q=snow'));
    expect(window.location.search).toContain('station=all');
  });

  it('opens the stats on the station you are tuned to as well', async () => {
    window.history.replaceState({}, '', '/stats');
    render(<CommunityPage apiUrl={API} view="stats" />, { wrapper: ToastProvider });

    await waitFor(() => expect(asked('/api/stats?').length).toBeGreaterThan(0));
    expect(asked('/api/stats?').every((url) => url.includes('station=main'))).toBe(true);
  });
});

describe('the QueUp page', () => {
  const play = (id: string, title: string) => ({
    id,
    provider: 'youtube' as const,
    providerMediaId: id,
    title,
    canonicalUrl: `https://www.youtube.com/watch?v=${id}`,
    durationSeconds: 200,
    thumbnailUrl: null,
    mediaId: null,
    genres: null,
    requesterName: 'queup-name',
    playedAt: '2025-06-01T12:00:00.000Z',
    upvotes: 3,
    downvotes: 1,
    skipped: false,
  });
  const asked = (path: string) =>
    vi.mocked(fetch).mock.calls.map(([input]) => String(input)).filter((url) => url.includes(path));

  beforeEach(() => {
    window.history.replaceState({}, '', '/queup?section=history');
  });

  it('is not on the history page: that one is the stations here, with a link to it', async () => {
    window.history.replaceState({}, '', '/history');
    render(<CommunityPage apiUrl={API} view="history" />, { wrapper: ToastProvider });

    await screen.findByText(track.title);
    expect(screen.queryByRole('tab')).toBeNull();
    expect(asked('/api/history/legacy')).toEqual([]);
    expect(screen.getByRole('link', { name: 'Before, on QueUp' }).getAttribute('href')).toBe('/queup?section=history');
  });

  it('opens on its overview, with the archive\'s own totals, and asks for no history until that tab', async () => {
    window.history.replaceState({}, '', '/queup');
    render(<CommunityPage apiUrl={API} view="queup" />, { wrapper: ToastProvider });

    expect(await screen.findByRole('heading', { name: 'DGG Radio on QueUp' })).toBeDefined();
    expect(await screen.findByText('62,729')).toBeDefined();
    expect(asked('/api/archive/stats').length).toBeGreaterThan(0);
    expect(asked('/api/history/legacy')).toEqual([]);

    fireEvent.click(screen.getByRole('tab', { name: 'Requesters' }));
    expect(screen.getByText('queup-top')).toBeDefined();
    fireEvent.click(screen.getByRole('tab', { name: 'History' }));
    await waitFor(() => expect(asked('/api/history/legacy').length).toBeGreaterThan(0));
    expect(window.location.search).toBe('?section=history');
  });

  it('numbers the pages of its history, and asks for the one that was clicked', async () => {
    legacyPage = { entries: [play('archived001', 'An Archived Track')], total: 120 };

    render(<CommunityPage apiUrl={API} view="queup" />, { wrapper: ToastProvider });

    // 120 archived plays at 50 a page.
    expect(await screen.findByRole('button', { name: 'Page 3' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Page 4' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Page 2' }));

    await waitFor(() => expect(asked('/api/history/legacy?limit=50&page=2').length).toBeGreaterThan(0));
    await waitFor(() => expect(window.location.search).toBe('?section=history&page=2'));
  });

  it('opens on the search and page a shared link names', async () => {
    window.history.replaceState({}, '', '/queup?section=history&q=archived&page=2');
    legacyPage = { entries: [play('archived001', 'An Archived Track')], total: 120 };

    render(<CommunityPage apiUrl={API} view="queup" />, { wrapper: ToastProvider });

    await waitFor(() => expect(asked('/api/history/legacy?limit=50&page=2&q=archived').length).toBeGreaterThan(0));
    expect(screen.getByLabelText<HTMLInputElement>('Search the history').value).toBe('archived');
  });

  it('falls back to the last page a search actually reaches', async () => {
    window.history.replaceState({}, '', '/queup?section=history&page=40');
    legacyPage = { entries: [play('archived001', 'An Archived Track')], total: 120 };

    render(<CommunityPage apiUrl={API} view="queup" />, { wrapper: ToastProvider });

    // 120 plays is three pages, so page 40 is nobody's page.
    await waitFor(() => expect(window.location.search).toBe('?section=history&page=3'));
  });

  it('requests an archived track through the station you are tuned to', async () => {
    legacyPage = { entries: [play('archived001', 'An Archived Track')], total: 1 };

    render(<CommunityPage apiUrl={API} view="queup" />, { wrapper: ToastProvider });

    fireEvent.click(await screen.findByRole('button', { name: 'Add An Archived Track to your queue' }));
    await screen.findByText('Added "An Archived Track" to your queue. It plays once you Join queue on DGG Radio.');

    const queued = vi
      .mocked(fetch)
      .mock.calls.filter(([, init]) => init?.method === 'POST')
      .map(([input]) => String(input));
    expect(queued).toEqual([`${API}/api/stations/main/queue/legacy/archived001`]);
  });

  it('narrows its history to a genre somebody clicked, and keeps it in the link', async () => {
    legacyPage = {
      entries: [
        {
          ...play('archived001', 'An Archived Track'),
          genres: {
            entries: [
              {
                source: 'discogs',
                level: 'master',
                genres: ['Rock'],
                styles: ['Indie Rock'],
                url: 'https://www.discogs.com/master/1',
                ambiguous: false,
              },
            ],
            corroborated: false,
            artistLevelOnly: false,
          },
        },
      ],
      total: 1,
    };

    render(<CommunityPage apiUrl={API} view="queup" />, { wrapper: ToastProvider });

    // A style is offered the same way a genre is: the distinction is Discogs'.
    fireEvent.click(await screen.findByRole('button', { name: 'Indie Rock' }));

    await waitFor(() => expect(window.location.search).toBe('?section=history&genre=Indie+Rock'));
    expect(asked('genre=Indie+Rock').length).toBeGreaterThan(0);
  });

  it('saves an archived track by its archive id, because it has no media row yet', async () => {
    legacyPage = { entries: [play('archived001', 'An Archived Track')], total: 1 };

    render(<CommunityPage apiUrl={API} view="queup" />, { wrapper: ToastProvider });

    fireEvent.click(await screen.findByRole('button', { name: 'Save An Archived Track to a playlist' }));
    fireEvent.click(await screen.findByRole('checkbox'));

    await waitFor(() => {
      const saves = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'PUT');
      expect(saves).toHaveLength(1);
      expect(String(saves[0]![0])).toContain('/legacy/archived001');
    });
  });
});
