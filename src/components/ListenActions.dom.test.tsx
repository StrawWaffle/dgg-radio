// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueueItem, StationUser } from '../shared/contracts';
import ListenActions from './ListenActions';

const me = { id: 'user-1', username: 'Listener' } as StationUser;

function item(myVote: -1 | 0 | 1 = 0): QueueItem {
  return {
    id: 'queue-1',
    media: { id: 'media-1', title: 'Live Track', artist: 'Live Artist' },
    upvotes: 3,
    downvotes: 1,
    myVote,
  } as unknown as QueueItem;
}

const fetchMock = vi.fn();
const voteBodies = () =>
  fetchMock.mock.calls
    .filter(([url]) => String(url).endsWith('/api/queue/queue-1/vote'))
    .map(([, init]) => JSON.parse(init.body as string));

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string) => {
    if (url.endsWith('/vote')) return new Response(JSON.stringify({ ok: true }), { status: 200 });
    // The playlist library: no playlists yet.
    return new Response(JSON.stringify({ playlists: [], memberships: {} }), { status: 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('voting and saving in the listen embed', () => {
  it('votes, takes the same vote back, and reloads the station', async () => {
    const refresh = vi.fn(async () => {});
    const { rerender } = render(<ListenActions apiUrl="https://api.test" current={item()} me={me} refresh={refresh} />);

    fireEvent.click(screen.getByRole('button', { name: 'Upvote, 3' }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(voteBodies()).toEqual([{ value: 1 }]);
    expect(fetchMock.mock.calls.find(([url]) => String(url).endsWith('/vote'))?.[1]).toMatchObject({
      method: 'POST',
      credentials: 'include',
    });

    rerender(<ListenActions apiUrl="https://api.test" current={item(1)} me={me} refresh={refresh} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Upvote, 3' })).not.toHaveProperty('disabled', true));
    fireEvent.click(screen.getByRole('button', { name: 'Upvote, 3' }));
    await waitFor(() => expect(voteBodies()).toEqual([{ value: 1 }, { value: 0 }]));
  });

  it("says why a vote didn't count", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith('/vote')
        ? new Response(JSON.stringify({ error: { code: 'OWN_TRACK', message: 'You cannot vote on your own request.' } }), {
            status: 400,
          })
        : new Response(JSON.stringify({ playlists: [], memberships: {} }), { status: 200 }),
    );
    render(<ListenActions apiUrl="https://api.test" current={item()} me={me} refresh={async () => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Downvote, 1' }));
    expect(await screen.findByText('You cannot vote on your own request.')).toBeDefined();
  });

  it('shows the counts and a way to sign in to a listener who is signed out', () => {
    render(<ListenActions apiUrl="https://api.test" current={item()} me={null} refresh={async () => {}} />);
    expect(screen.getByRole('button', { name: 'Upvote, 3' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('link', { name: 'Sign in to vote and save' }).getAttribute('href')).toBe(
      'https://api.test/api/auth/login',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
