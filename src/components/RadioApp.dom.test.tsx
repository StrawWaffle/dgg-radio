// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueueItem, StationQueueEntry, StationSnapshot } from '../shared/contracts';
import RadioApp from './RadioApp';

const API = 'http://api.test';

const current = {
  id: '11111111-1111-4111-8111-111111111111',
  media: {
    id: '22222222-2222-4222-8222-222222222222',
    provider: 'youtube',
    providerMediaId: 'abc',
    providerArtistId: null,
    canonicalUrl: 'https://www.youtube.com/watch?v=abc',
    title: 'Playing Now',
    artist: 'Someone',
    durationSeconds: 200,
    thumbnailUrl: null,
  },
  requestedBy: null,
  startedAt: new Date().toISOString(),
  upvotes: 0,
  downvotes: 0,
  myVote: 0,
} as unknown as QueueItem;

const listener = {
  id: '33333333-3333-4333-8333-333333333333',
  username: 'Alice',
  avatarUrl: null,
  role: 'listener',
  team: null,
  flair: null,
  topEmote: null,
} as const;
/** Who the station API says is asking, and which station they are on. */
let session: { me: typeof listener | null; tuned: string | null; inQueue: boolean } = {
  me: null,
  tuned: null,
  inQueue: false,
};
/** Changes to the station snapshot for one test. */
let station: Partial<StationSnapshot> = {};
/** What /api/stations lists. */
let stationList: { slug: string; name: string }[] = [];
/** What /api/playlists answers; signed out unless a test says otherwise. */
let playlists: unknown = null;

function snapshot(slug: string, name: string): StationSnapshot {
  return {
    station: { slug, name, owner: null },
    serverTime: new Date().toISOString(),
    revision: 1,
    onAir: true,
    listenerCount: 3,
    listeners: { count: 3, site: 3, stream: 0, nicks: [], watching: [] },
    settings: {
      description: '',
      maxDurationSeconds: 600,
      shortestDurationSeconds: 0,
      repeatCooldownSeconds: 300,
      targetCountry: 'US',
      skipMode: 'absolute',
      skipDownvotes: 3,
      skipRatioPercent: 50,
      revealRequester: true,
      headerLink: null,
      awayGraceMinutes: 5,
      awayRemovalMinutes: 30,
      afkMinutes: 60,
      stillHereAnswerMinutes: 2,
      countChatActivity: false,
    },
    durationLimit: { seconds: 600, people: 0 },
    me: session.me,
    myStationRole: null,
    tunedStation: session.tuned ? { slug: session.tuned, name: 'DGG Radio' } : null,
    inQueue: session.inQueue,
    queueNotice: null,
    addingJob: null,
    current,
    currentGenres: null,
    previous: null,
    queue: [],
    stillHere: null,
    myQueue: [],
    myNotices: [],
    rules: [],
    editableRuleIds: [],
    selectorStats: [],
    ...station,
  };
}

class FakeSocket {
  static OPEN = 1;
  static opened: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  send(data: string) {
    this.sent.push(data);
  }
  onopen: (() => void) | null = null;
  onmessage: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  closed = false;
  readonly url: string;
  constructor(url: URL | string) {
    this.url = String(url);
    FakeSocket.opened.push(this);
  }
  close() {
    this.closed = true;
  }
}

const open = () => FakeSocket.opened.filter((socket) => !socket.closed);
/** What the API does with "Keep my spot": the next snapshot has no question. */
function answerStillHere() {
  station = { ...station, stillHere: null };
}

beforeEach(() => {
  session = { me: null, tuned: null, inQueue: false };
  station = {};
  playlists = null;
  stationList = [];
  FakeSocket.opened = [];
  window.localStorage.clear();
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('scrollTo', vi.fn());
  // The queue column measures the room below it; jsdom lays nothing out.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/queue/still-here')) {
        answerStillHere();
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ok: true }) } as Response);
      }
      if (url.endsWith('/queue/seat')) {
        session = { ...session, inQueue: init?.method === 'PUT' };
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ok: true }) } as Response);
      }
      if (url.includes('/api/playlists') && playlists) {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(playlists) } as Response);
      }
      if (url.includes('/api/playlists')) {
        return Promise.resolve({
          ok: false,
          status: 401,
          json: () => Promise.resolve({ error: { code: 'UNAUTHENTICATED', message: 'Sign in.' } }),
        } as Response);
      }
      const station = /\/api\/stations\/([a-z0-9-]+)$/.exec(url)?.[1];
      const body = station
        ? snapshot(station, station === 'main' ? 'DGG Radio' : 'Late Night')
        : url.endsWith('/api/stations')
          ? { stations: stationList }
          : url.endsWith('/api/me')
            ? { me: null, listenerCount: 0 }
            : { entries: [], total: 0 };
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as Response);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function player(): HTMLElement {
  return screen.getByRole('region', { name: 'Now playing' });
}

describe('moving between the listener pages', () => {
  it('keeps the same player and the same connection from the station to history and back', async () => {
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    await screen.findByText('Playing Now');
    const panel = player();
    expect(panel.classList.contains('player-compact')).toBe(false);
    expect(open()).toHaveLength(1);

    fireEvent.click(screen.getByRole('link', { name: 'History' }));
    expect(window.location.pathname).toBe('/history');
    expect(document.title).toBe('History · DGG Radio');
    await waitFor(() => expect(player().classList.contains('player-compact')).toBe(true));
    expect(player()).toBe(panel);
    expect(open()).toHaveLength(1);
    expect(FakeSocket.opened).toHaveLength(1);

    fireEvent.click(screen.getByRole('link', { name: 'Stats' }));
    expect(window.location.pathname).toBe('/stats');
    expect(player()).toBe(panel);

    await act(async () => {
      window.history.back();
      await new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
    });
    expect(window.location.pathname).toBe('/history');
    expect(player()).toBe(panel);

    fireEvent.click(screen.getByRole('link', { name: 'Listen' }));
    await waitFor(() => expect(player().classList.contains('player-compact')).toBe(false));
    expect(player()).toBe(panel);
    expect(FakeSocket.opened).toHaveLength(1);
  });

  it('keeps playing the station it was on while browsing, and starts a deep link on the last one opened', async () => {
    window.history.replaceState(null, '', '/s/late-night');
    render(<RadioApp apiUrl={API} pagePath="/s/" />);
    await screen.findByRole('heading', { name: 'Late Night' });
    expect(open()[0]?.url).toContain('station=late-night');

    fireEvent.click(screen.getByRole('link', { name: 'Playlists' }));
    await screen.findByRole('link', { name: 'Late Night' });
    expect(open()).toHaveLength(1);
    expect(open()[0]?.url).toContain('station=late-night');
    expect(screen.getByRole('link', { name: 'Listen' }).getAttribute('href')).toBe('/s/late-night');

    cleanup();
    window.history.replaceState(null, '', '/history');
    render(<RadioApp apiUrl={API} pagePath="/history" />);
    await waitFor(() => expect(open()[0]?.url).toContain('station=late-night'));
  });

  it('leaves admin to an ordinary page load', async () => {
    window.history.replaceState(null, '', '/history');
    render(<RadioApp apiUrl={API} pagePath="/history" />);
    const link = document.createElement('a');
    link.href = '/admin';
    document.body.append(link);
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    link.addEventListener('click', (clicked) => clicked.preventDefault(), { once: true });
    link.dispatchEvent(event);
    // The shell did not take it: the address is unchanged by anything but the browser.
    expect(window.location.pathname).toBe('/history');
    link.remove();
  });

  it('points the station footer at the Glorp page, which the shell shows with the player still on', async () => {
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    await screen.findByText('Playing Now');
    const link = screen.getByRole('link', { name: 'How it works →' });
    expect(link.getAttribute('href')).toMatch(/\/glorp$/);
    expect(link.closest('footer')?.textContent).toContain('a community userscript not made by destiny.gg');

    fireEvent.click(link);
    await screen.findByRole('heading', { name: 'DGG Radio in destiny.gg chat' });
    expect(window.location.pathname).toMatch(/\/glorp$/);
    expect(screen.queryByRole('link', { name: 'How it works →' })).toBeNull();
  });

  it('offers a signed-in listener "Show me as listening", on until turned off, and tells the socket when it is off', async () => {
    session = { me: listener, tuned: 'main', inQueue: false };
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    const box = await screen.findByRole('checkbox', { name: /Show me as listening/ });
    expect((box as HTMLInputElement).checked).toBe(true);
    expect(box.closest('label')?.textContent).toContain(
      'Other people see your name as listening, here and in destiny.gg chat with the Glorp userscript.',
    );

    const socket = open()[0]!;
    socket.readyState = FakeSocket.OPEN;
    socket.onopen?.();
    // Not playing yet: the page says so.
    expect(socket.sent.map((m) => JSON.parse(m))).toEqual([{ type: 'presence', listening: false }]);

    fireEvent.click(box);
    expect((box as HTMLInputElement).checked).toBe(false);
    expect(window.localStorage.getItem('dgg-radio:show-listening')).toBe('off');
  });

  it('shows no listening switch to someone signed out', async () => {
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    await screen.findByText('Playing Now');
    expect(screen.queryByRole('checkbox', { name: /Show me as listening/ })).toBeNull();
  });

  it('joins and leaves the queue from one toggle while the music keeps playing', async () => {
    session = { me: listener, tuned: 'main', inQueue: false };
    station = {
      myQueue: [
        { ...current, id: '88888888-8888-4888-8888-888888888888', media: { ...current.media, title: 'Mine Waiting' } } as unknown as QueueItem,
      ],
    };
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    await screen.findByText('Playing Now');
    const panel = player();

    const toggle = await screen.findByRole('button', { name: 'Join queue' });
    expect(screen.getByText(/you are not in the queue/)).toBeDefined();
    fireEvent.click(toggle);
    await screen.findByRole('button', { name: 'Leave queue' });
    expect(screen.getByText(/you are in the queue/)).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Leave queue' }));
    await screen.findByRole('button', { name: 'Join queue' });

    // Still listening the whole time: one player, one connection.
    expect(player()).toBe(panel);
    expect(screen.getByText('Playing Now')).toBeDefined();
    expect(FakeSocket.opened).toHaveLength(1);
    expect(open()).toHaveLength(1);
  });

  it('cannot join with an empty queue', async () => {
    session = { me: listener, tuned: 'main', inQueue: false };
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    const toggle = await screen.findByRole('button', { name: 'Join queue' });
    expect((toggle as HTMLButtonElement).disabled).toBe(true);
    expect(toggle.getAttribute('title')).toMatch(/Add a track to your queue first/);
  });

  it('tells a listener once that a moderator took them out of the queue', async () => {
    session = { me: listener, tuned: 'main', inQueue: false };
    station = { queueNotice: 'A moderator took you out of the queue.' };
    window.history.replaceState(null, '', '/history');
    render(<RadioApp apiUrl={API} pagePath="/history" />);
    expect(await screen.findByText('A moderator took you out of the queue.')).toBeDefined();
  });
});

describe('voting and liking under the player', () => {
  const LIKED = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

  it('marks your vote and Liked as pressed, with words as well as colour', async () => {
    session = { me: listener, tuned: 'main', inQueue: false };
    station = { current: { ...current, myVote: 1, upvotes: 3, downvotes: 1 } as unknown as QueueItem };
    playlists = {
      playlists: [{ id: LIKED, name: 'Liked', builtIn: true, trackCount: 1, updatedAt: new Date().toISOString() }],
      memberships: { [current.media.id]: [LIKED] },
    };
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);

    const up = await screen.findByRole('button', { name: /^Up 3$/ });
    expect(up.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: /^Down 1$/ }).getAttribute('aria-pressed')).toBe('false');
    const like = await screen.findByRole('button', { name: `Unlike ${current.media.title}` });
    expect(like.getAttribute('aria-pressed')).toBe('true');
    expect(like.textContent).toContain('Liked');
    expect(screen.getByRole('button', { name: `Save ${current.media.title} to a playlist` })).toBeDefined();
  });

  it("keeps the vote row to Up, Down and Like, with the moderators' tools above the queue", async () => {
    session = { me: listener, tuned: 'main', inQueue: false };
    station = { myStationRole: 'mod' };
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);

    const tools = await screen.findByRole('toolbar', { name: 'Moderator tools' });
    expect(tools.closest('.queue-column')).not.toBeNull();
    expect(tools.textContent).toContain('Block');
    expect(tools.textContent).toContain('Skip');
    expect(tools.textContent).toContain('Go off air');
    expect(document.querySelector('.now-controls')!.textContent).not.toContain('Block');
  });

  it("shows no moderators' tools to a listener", async () => {
    session = { me: listener, tuned: 'main', inQueue: false };
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    await screen.findByText('Playing Now');
    expect(screen.queryByRole('toolbar', { name: 'Moderator tools' })).toBeNull();
  });

  it('shows the same three, disabled, to someone signed out', async () => {
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    await screen.findByText('Sign in to vote');
    for (const name of [/^Up \d+$/, /^Down \d+$/, /^Like$/]) {
      expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
    }
  });
});

describe('shuffling your queue', () => {
  const waiting = (id: string, title: string) =>
    ({ ...current, id, media: { ...current.media, id: `${id.slice(0, -1)}9`, title } }) as unknown as QueueItem;

  it('offers the shuffle only with two or more tracks waiting', async () => {
    session = { me: listener, tuned: 'main', inQueue: false };
    station = { myQueue: [waiting('a1111111-1111-4111-8111-111111111111', 'Only One')] };
    window.history.replaceState(null, '', '/');
    const { unmount } = render(<RadioApp apiUrl={API} pagePath="/" />);
    await screen.findByText('Only One');
    expect(screen.queryByRole('button', { name: 'Shuffle your queue' })).toBeNull();
    unmount();

    station = {
      myQueue: [
        waiting('a1111111-1111-4111-8111-111111111111', 'First Waiting'),
        waiting('b2222222-2222-4222-8222-222222222222', 'Second Waiting'),
      ],
    };
    render(<RadioApp apiUrl={API} pagePath="/" />);
    expect(await screen.findByRole('button', { name: 'Shuffle your queue' })).toBeDefined();
  });
});

describe('arranging the station page', () => {
  it('folds the queue and sizes the video with CSS alone, and remembers both', async () => {
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    await screen.findByText('Playing Now');
    const panel = player();
    const grid = panel.parentElement!;
    const stage = panel.querySelector('.player-embed');

    fireEvent.click(screen.getByRole('button', { name: 'Fold Up next away' }));
    // Signed out there is only "Up next", so folding it folds the whole column.
    expect(grid.classList.contains('queue-collapsed')).toBe(true);
    expect(document.getElementById('up-next-body')!.hidden).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Large video' }));
    expect(grid.classList.contains('video-large')).toBe(true);
    expect(player()).toBe(panel);
    expect(panel.querySelector('.player-embed')).toBe(stage);
    expect(JSON.parse(window.localStorage.getItem('dgg-radio:station-layout')!)).toEqual({
      videoSize: 'large',
      upNextCollapsed: true,
      myQueueCollapsed: false,
    });

    cleanup();
    render(<RadioApp apiUrl={API} pagePath="/" />);
    await screen.findByText('Playing Now');
    expect(player().parentElement!.className).toContain('video-large');
    expect(screen.getByRole('button', { name: 'Show Up next' })).toBeDefined();
  });

  it('folds "Up next" and your own queue separately', async () => {
    session = { me: listener, tuned: 'main', inQueue: false };
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    await screen.findByText('Playing Now');
    const grid = player().parentElement!;

    fireEvent.click(await screen.findByRole('button', { name: 'Fold your queue away' }));
    expect(document.getElementById('my-queue-body')!.hidden).toBe(true);
    expect(document.getElementById('up-next-body')!.hidden).toBe(false);
    expect(grid.classList.contains('queue-collapsed')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Fold Up next away' }));
    expect(grid.classList.contains('queue-collapsed')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Show your queue' }));
    expect(document.getElementById('my-queue-body')!.hidden).toBe(false);
    expect(document.getElementById('up-next-body')!.hidden).toBe(true);
    expect(grid.classList.contains('queue-collapsed')).toBe(false);
  });
});

describe('the queue while someone is playing', () => {
  const person = (id: string, username: string) => ({ ...listener, id, username });
  const track = (id: string, title: string, by: ReturnType<typeof person>, away = false) =>
    ({ ...current, id, media: { ...current.media, id: `${id.slice(0, -1)}9`, title }, requestedBy: by, away }) as unknown as StationQueueEntry;

  it("marks the playing listener's next track and shows where newcomers join", async () => {
    const bob = person('44444444-4444-4444-8444-444444444444', 'Bob');
    const carol = person('55555555-5555-4555-8555-555555555555', 'Carol');
    station = {
      current: { ...current, requestedBy: bob } as unknown as QueueItem,
      queue: [
        track('66666666-6666-4666-8666-666666666666', 'Carol Song', carol),
        track('77777777-7777-4777-8777-777777777777', 'Bob Next', bob),
      ],
    };
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    const bobRow = (await screen.findByText('Bob Next')).closest('li')!;
    expect(bobRow.textContent).toContain('Bob is playing now, so their next track waits');
    expect(bobRow.previousElementSibling?.textContent).toBe('New listeners join here');
    expect(bobRow.querySelector('button[title="Move to top"]')).toBeNull();
    const carolRow = screen.getByText('Carol Song').closest('li')!;
    expect(carolRow.textContent).not.toContain('playing now');
    expect(screen.getAllByText('New listeners join here')).toHaveLength(1);
  });

  it('marks a requester who is away, and nobody else', async () => {
    const bob = person('44444444-4444-4444-8444-444444444444', 'Bob');
    const carol = person('55555555-5555-4555-8555-555555555555', 'Carol');
    station = {
      queue: [
        track('66666666-6666-4666-8666-666666666666', 'Carol Song', carol, true),
        track('77777777-7777-4777-8777-777777777777', 'Bob Song', bob),
      ],
    };
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    const carolRow = (await screen.findByText('Carol Song')).closest('li')!;
    expect(carolRow.querySelector('.queue-away')?.textContent).toBe('away');
    expect(screen.getByText('Bob Song').closest('li')!.querySelector('.queue-away')).toBeNull();
  });
});

describe('Keep my spot?', () => {
  const openStation = async () => {
    session = { me: listener, tuned: 'main', inQueue: true };
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    await screen.findByText('Playing Now');
  };

  it('asks with the seconds left, and answering sends it and closes it', async () => {
    station = { stillHere: { expiresAt: new Date(Date.now() + 95_000).toISOString() } };
    await openStation();
    const prompt = await screen.findByRole('status');
    expect(prompt.textContent).toContain("It's almost your turn. Want to keep your spot?");
    expect(prompt.textContent).toMatch(/9[45] s left/);

    fireEvent.click(within(prompt).getByRole('button', { name: 'Keep my spot' }));
    await waitFor(() => expect(screen.queryByText(/keep your spot/)).toBeNull());
    const answered = vi
      .mocked(fetch)
      .mock.calls.find(([input]) => String(input).endsWith('/api/stations/main/queue/still-here'));
    expect(answered?.[1]?.method).toBe('POST');
  });

  it('still offers the spot after the time ran out and the turn was passed over', async () => {
    station = { stillHere: { expiresAt: new Date(Date.now() - 5_000).toISOString() } };
    await openStation();
    const prompt = await screen.findByText(/your turn is being passed over/);
    expect(prompt.textContent).not.toContain('s left');
    expect(screen.getByRole('button', { name: 'Keep my spot' })).toBeTruthy();
  });

  it('asks nothing of someone with no question open', async () => {
    await openStation();
    expect(screen.queryByRole('button', { name: 'Keep my spot' })).toBeNull();
  });

  it('says chatting counts only where the station counts it', async () => {
    await openStation();
    expect(screen.queryByText('Chatting in destiny.gg counts as being here')).toBeNull();
    cleanup();
    station = { settings: { ...snapshot('main', 'DGG Radio').settings, countChatActivity: true } };
    await openStation();
    expect(await screen.findByText('Chatting in destiny.gg counts as being here')).toBeTruthy();
  });
});

describe('the station header link', () => {
  it('shows the station link as plain text that opens in a new tab', async () => {
    station = {
      settings: {
        ...snapshot('main', 'DGG Radio').settings,
        headerLink: { label: '<b>Puzzle</b> night', url: 'https://example.com/puzzle' },
      },
    };
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    const link = await screen.findByRole('link', { name: '<b>Puzzle</b> night' });
    expect(link.getAttribute('href')).toBe('https://example.com/puzzle');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(link.querySelector('b')).toBeNull();
  });

  it('shows nothing when the station has no link', async () => {
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    await screen.findByText('Playing Now');
    expect(document.querySelector('.station-header-link')).toBeNull();
  });
});

describe('skipping your own song', () => {
  it('offers the requester alone a skip, and sends it for the track playing', async () => {
    session = { me: listener, tuned: 'main', inQueue: false };
    station = { current: { ...current, requestedBy: listener } as unknown as QueueItem };
    vi.stubGlobal('confirm', vi.fn(() => true));
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Skip my song' }));
    await waitFor(() =>
      expect(vi.mocked(fetch)).toHaveBeenCalledWith(
        `${API}/api/queue/${current.id}/skip`,
        expect.objectContaining({ method: 'POST' }),
      ),
    );
  });

  it('shows no skip for somebody else\'s track, or signed out', async () => {
    session = { me: listener, tuned: 'main', inQueue: false };
    station = { current: { ...current, requestedBy: { ...listener, id: '44444444-4444-4444-8444-444444444444', username: 'Bob' } } as unknown as QueueItem };
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    await screen.findByText('Playing Now');
    await screen.findByRole('button', { name: 'Join queue' });
    expect(screen.queryByRole('button', { name: 'Skip my song' })).toBeNull();

    cleanup();
    session = { me: null, tuned: null, inQueue: false };
    station = { current: { ...current, requestedBy: listener } as unknown as QueueItem };
    render(<RadioApp apiUrl={API} pagePath="/" />);
    await screen.findByText('Sign in to vote');
    expect(screen.queryByRole('button', { name: 'Skip my song' })).toBeNull();
  });
});

describe("the station's length limit", () => {
  it('shows the limit by the request box and in the station info', async () => {
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    expect(await screen.findByText('Up to 10:00 per track')).toBeDefined();
    expect(screen.getByText('Tracks can be up to 10:00 long.')).toBeDefined();
  });

  it('marks search results over the limit and will not add them', async () => {
    session = { me: listener, tuned: 'main', inQueue: false };
    const base = vi.mocked(fetch).getMockImplementation()!;
    const result = (title: string, durationSeconds: number, regions: object | null = {}) => ({
      provider: 'youtube',
      url: `https://www.youtube.com/watch?v=${title.replaceAll(' ', '')}`,
      title,
      artist: 'Made-up Band',
      durationSeconds,
      thumbnailUrl: null,
      quality: null,
      regions,
    });
    vi.mocked(fetch).mockImplementation((input, init) =>
      String(input).includes('/api/search?')
        ? Promise.resolve({
            ok: true,
            status: 200,
            json: () =>
              Promise.resolve({
                results: [
                  result('Short Song', 600),
                  result('Whole Album', 4_932),
                  result('Region Song', 200, { blocked: ['US'] }),
                  result('Unknown Song', 200, null),
                ],
                youtube: 'ok',
              }),
          } as Response)
        : base(input, init),
    );
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Search YouTube + SoundCloud' }));
    fireEvent.change(screen.getByLabelText('Search YouTube or SoundCloud by title or artist'), {
      target: { value: 'album' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));

    const long = (await screen.findByText('Whole Album')).closest('li')!;
    const short = screen.getByText('Short Song').closest('li')!;
    expect(long.textContent).toContain('over the 10:00 limit');
    expect(within(long).getByRole('button', { name: 'Add' }).hasAttribute('disabled')).toBe(true);
    expect(within(long).getByRole('button', { name: 'Add Whole Album next' }).hasAttribute('disabled')).toBe(true);
    expect(short.textContent).not.toContain('limit');
    expect(within(short).getByRole('button', { name: 'Add' }).hasAttribute('disabled')).toBe(false);

    // Blocked where the station plays from (US here): shown, marked, and can't be added.
    const region = screen.getByText('Region Song').closest('li')!;
    expect(within(region).getByRole('button', { name: '! not in US' })).toBeTruthy();
    expect(within(region).getByRole('button', { name: 'Add' }).hasAttribute('disabled')).toBe(true);
    // Countries unknown (YouTube didn't answer): the server still checks when it's added.
    const unknown = screen.getByText('Unknown Song').closest('li')!;
    expect(within(unknown).getByRole('button', { name: 'Add' }).hasAttribute('disabled')).toBe(false);
  });
});

describe('the request form across a reload', () => {
  it('opens on the last way of requesting and the last provider chosen', async () => {
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Search YouTube + SoundCloud' }));
    fireEvent.click(await screen.findByRole('button', { name: 'SoundCloud' }));

    cleanup();
    render(<RadioApp apiUrl={API} pagePath="/" />);
    const tab = await screen.findByRole('tab', { name: 'Search YouTube + SoundCloud' });
    await waitFor(() => expect(tab.getAttribute('aria-selected')).toBe('true'));
    expect(screen.getByRole('button', { name: 'SoundCloud' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('falls back to the defaults for values that are no longer choices', async () => {
    window.localStorage.setItem('dgg-radio:request-form', JSON.stringify({ mode: 'radio', provider: 'vimeo' }));
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    const tab = await screen.findByRole('tab', { name: 'Paste a link' });
    expect(tab.getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('tab', { name: 'Search YouTube + SoundCloud' }));
    expect(screen.getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('uses the defaults when storage refuses', async () => {
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    try {
      window.history.replaceState(null, '', '/');
      render(<RadioApp apiUrl={API} pagePath="/" />);
      const tab = await screen.findByRole('tab', { name: 'Paste a link' });
      expect(tab.getAttribute('aria-selected')).toBe('true');
      fireEvent.click(screen.getByRole('tab', { name: 'Search YouTube + SoundCloud' }));
      expect(screen.getByRole('tab', { name: 'Search YouTube + SoundCloud' }).getAttribute('aria-selected')).toBe('true');
    } finally {
      getItem.mockRestore();
      setItem.mockRestore();
    }
  });
});

describe('the playlist job message', () => {
  const finished = {
    id: '55555555-5555-4555-8555-555555555555',
    label: 'the playlist',
    total: 57,
    done: 57,
    added: 55,
    skipped: [{ title: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', reason: 'That video cannot play in the radio player.' }],
    state: 'done',
    message: 'Added 55 of 57 from the playlist. 2 could not go in.',
  } as const;

  it('tells the server when dismissed, and stays gone after a reload', async () => {
    session = { me: listener, tuned: 'main', inQueue: false };
    station = { addingJob: { ...finished, skipped: [...finished.skipped] } };
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    expect(await screen.findByText(finished.message)).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(finished.message)).toBeNull();
    await waitFor(() =>
      expect(vi.mocked(fetch)).toHaveBeenCalledWith(
        `${API}/api/queue/job/${finished.id}`,
        expect.objectContaining({ method: 'DELETE' }),
      ),
    );

    // The server has forgotten it, so the next page load has nothing to show.
    station = { addingJob: null };
    cleanup();
    render(<RadioApp apiUrl={API} pagePath="/" />);
    await screen.findByText('Playing Now');
    expect(screen.queryByText(finished.message)).toBeNull();
  });
});

describe('controlled from Glorp on destiny.gg', () => {
  const DGG = 'https://www.destiny.gg';
  const opener = { postMessage: vi.fn(), closed: false };
  const send = (data: unknown, origin = DGG) =>
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data, origin, source: opener as unknown as Window }));
    });
  const lastState = () =>
    opener.postMessage.mock.calls
      .filter(([message, origin]) => message.type === 'dgg-radio:state' && origin === DGG)
      .at(-1)?.[0];

  beforeEach(() => {
    opener.postMessage.mockClear();
    opener.closed = false;
    Object.defineProperty(window, 'opener', { value: opener, configurable: true, writable: true });
  });
  afterEach(() => {
    Object.defineProperty(window, 'opener', { value: null, configurable: true, writable: true });
  });

  it('says hello, reports the track, and shows Connected to Glorp once destiny.gg answers', async () => {
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    await screen.findByText('Playing Now');
    expect(opener.postMessage).toHaveBeenCalledWith({ type: 'dgg-radio:hello', version: 1 }, DGG);
    await waitFor(() =>
      expect(lastState()).toMatchObject({
        state: 'paused',
        station: { slug: 'main', name: 'DGG Radio' },
        track: { title: 'Playing Now', provider: 'youtube', mine: false },
        canSkip: false,
      }),
    );
    expect(screen.queryByText('Connected to Glorp')).toBeNull();

    send({ type: 'dgg-radio:get-state', version: 1 });
    expect(screen.getByText('Connected to Glorp')).toBeDefined();
  });

  it('tunes to another station on set-station, keeping the player, and ignores one that does not exist', async () => {
    stationList = [{ slug: 'main', name: 'DGG Radio' }, { slug: 'late-night', name: 'Late Night' }];
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    await screen.findByText('Playing Now');
    const before = player();

    send({ type: 'dgg-radio:set-station', version: 1, slug: 'nowhere' });
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledWith(`${API}/api/stations`, expect.anything()));
    expect(window.location.pathname).toBe('/');

    send({ type: 'dgg-radio:set-station', version: 1, slug: 'late-night' });
    await waitFor(() => expect(window.location.pathname).toBe('/s/late-night'));
    await waitFor(() => expect(lastState()).toMatchObject({ station: { slug: 'late-night', name: 'Late Night' } }));
    expect(player()).toBe(before);
    // No reload: one app, one socket on the new station.
    expect(open().map((socket) => new URL(socket.url).searchParams.get('station'))).toEqual(['late-night']);
  });

  it('turns the station player up and down', async () => {
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    await screen.findByText('Playing Now');
    send({ type: 'dgg-radio:set-volume', version: 1, volume: 0.15 });
    const volume = within(player()).getByRole('slider', { name: 'Volume' }) as HTMLInputElement;
    expect(volume.value).toBe('15');
    expect(lastState()).toMatchObject({ volume: 0.15, muted: false });
  });

  it("takes commands from DGG Radio's own player card, which opened this tab from another site's iframe", async () => {
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    await screen.findByText('Playing Now');
    send({ type: 'dgg-radio:set-volume', version: 1, volume: 0.15 }, window.location.origin);
    expect((within(player()).getByRole('slider', { name: 'Volume' }) as HTMLInputElement).value).toBe('15');
    expect(screen.getByText('Connected to the player')).toBeDefined();
    expect(screen.queryByText('Connected to Glorp')).toBeNull();
  });

  it('ignores another site', async () => {
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    await screen.findByText('Playing Now');
    send({ type: 'dgg-radio:set-volume', version: 1, volume: 0.15 }, 'https://evil.example');
    expect((within(player()).getByRole('slider', { name: 'Volume' }) as HTMLInputElement).value).toBe('70');
    expect(screen.queryByText('Connected to Glorp')).toBeNull();
  });

  it("skips the listener's own song through the page's endpoint, without asking again", async () => {
    session = { me: listener, tuned: 'main', inQueue: false };
    station = { current: { ...current, requestedBy: listener } as unknown as QueueItem };
    const confirm = vi.fn(() => true);
    vi.stubGlobal('confirm', confirm);
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    await screen.findByRole('button', { name: 'Skip my song' });
    await waitFor(() => expect(lastState()).toMatchObject({ canSkip: true, track: { mine: true } }));

    send({ type: 'dgg-radio:skip-mine', version: 1 });
    await waitFor(() =>
      expect(vi.mocked(fetch)).toHaveBeenCalledWith(
        `${API}/api/queue/${current.id}/skip`,
        expect.objectContaining({ method: 'POST' }),
      ),
    );
    await waitFor(() =>
      expect(opener.postMessage).toHaveBeenCalledWith({ type: 'dgg-radio:skip-result', version: 1, ok: true, error: null }, DGG),
    );
    expect(confirm).not.toHaveBeenCalled();
  });

  it("refuses to skip somebody else's song", async () => {
    session = { me: listener, tuned: 'main', inQueue: false };
    window.history.replaceState(null, '', '/');
    render(<RadioApp apiUrl={API} pagePath="/" />);
    await screen.findByText('Playing Now');
    send({ type: 'dgg-radio:skip-mine', version: 1 });
    await waitFor(() =>
      expect(opener.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'dgg-radio:skip-result', ok: false }),
        DGG,
      ),
    );
    expect(vi.mocked(fetch)).not.toHaveBeenCalledWith(expect.stringContaining('/skip'), expect.anything());
  });
});
