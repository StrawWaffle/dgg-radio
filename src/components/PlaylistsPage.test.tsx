// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  PlaylistDetail,
  PlaylistLibrary,
  PlaylistSaveResult,
  QueupImportResult,
} from '../shared/contracts';
import PlaylistsPage from './PlaylistsPage';
import { ToastProvider } from './Toasts';

const API = 'http://api.test';

const driving = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  name: 'Driving', builtIn: false,
  trackCount: 2,
  updatedAt: '2026-08-29T12:00:00.000Z',
};

function mediaRow(id: string, title: string) {
  return {
    id,
    provider: 'youtube' as const,
    providerMediaId: id.slice(0, 8),
    providerArtistId: `channel-${id.slice(0, 8)}`,
    canonicalUrl: `https://www.youtube.com/watch?v=${id.slice(0, 8)}`,
    title,
    artist: 'Someone',
    durationSeconds: 200,
    thumbnailUrl: null,
  };
}

const kept = mediaRow('11111111-1111-4111-8111-111111111111', 'I Think About You');
const recent = mediaRow('22222222-2222-4222-8222-222222222222', 'Played An Hour Ago');

const detail: PlaylistDetail = {
  ...driving,
  offset: 0,
  tracks: [
    { media: kept, position: 0, addedAt: '2026-08-29T12:00:00.000Z' },
    { media: recent, position: 1, addedAt: '2026-08-29T12:01:00.000Z' },
  ],
};

/** The queue route asks first when the add would use a lot of the day's allowance. */
let queueAnswers: unknown[] = [];
let queueUrls: string[] = [];
/** The playlist the page is shown, and every address it asked for it at. */
let detailAnswer: PlaylistDetail = detail;
let detailUrls: string[] = [];

const library: PlaylistLibrary = {
  playlists: [driving],
  memberships: { [kept.id]: [driving.id], [recent.id]: [driving.id] },
};

const importResult: PlaylistSaveResult = {
  attempted: 5,
  saved: 2,
  duplicates: 2,
  skipped: [{ title: 'A private video', reason: 'That YouTube video is unavailable.' }],
};

const queupResult: QueupImportResult = {
  playlists: [
    { name: 'Driving', created: false, attempted: 4, saved: 2, duplicates: 1, skipped: [] },
    {
      name: 'Late night',
      created: true,
      attempted: 2,
      saved: 1,
      duplicates: 0,
      skipped: [{ title: 'A private video', reason: 'That YouTube video is unavailable.' }],
    },
  ],
};

let queueCalls = 0;
let importedFile: unknown = null;
let savedUrl: string | null = null;
let saveResponse: PlaylistSaveResult = importResult;

/** Every request that changed something, with its body. */
let writes: { url: string; method: string; body: unknown }[] = [];

function route(url: string, method: string, body?: BodyInit | null) {
  if (method !== 'GET') writes.push({ url, method, body: body ? JSON.parse(String(body)) : undefined });
  if (url.endsWith('/api/stations/main')) return { status: 200, body: { listenerCount: 0, me: null } };
  if (url.endsWith('/api/playlists/import') && method === 'POST') {
    importedFile = JSON.parse(String(body));
    return { status: 200, body: queupResult };
  }
  if (url.endsWith(`/api/playlists/${driving.id}/tracks`) && method === 'POST') {
    savedUrl = JSON.parse(String(body)).url;
    return { status: 201, body: saveResponse };
  }
  if (url.includes('/api/playlists?') || url.endsWith('/api/playlists')) return { status: 200, body: library };
  if (url.includes(`/api/stations/main/playlists/${driving.id}/queue`) && method === 'POST') {
    queueCalls += 1;
    queueUrls.push(url);
    return { status: 200, body: queueAnswers.shift() ?? { status: 'started', total: 2 } };
  }
  if (url.includes(`/api/playlists/${driving.id}?`)) {
    detailUrls.push(url);
    return { status: 200, body: detailAnswer };
  }
  return { status: 200, body: { ok: true } };
}

beforeEach(() => {
  writes = [];
  queueCalls = 0;
  queueAnswers = [];
  queueUrls = [];
  detailAnswer = detail;
  detailUrls = [];
  importedFile = null;
  savedUrl = null;
  saveResponse = importResult;
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const next = route(String(input), init?.method ?? 'GET', init?.body);
      return Promise.resolve({
        ok: next.status < 400,
        status: next.status,
        json: () => Promise.resolve(next.body),
      } as Response);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('PlaylistsPage', () => {
  it('reads a long playlist a page at a time', async () => {
    detailAnswer = { ...detail, trackCount: 450 };
    render(<PlaylistsPage apiUrl={API} />, { wrapper: ToastProvider });

    const more = await screen.findByRole('button', { name: 'Show 200 more of 450' });
    expect(detailUrls.at(-1)).toMatch(/\?limit=200$/);
    fireEvent.click(more);
    await waitFor(() => expect(detailUrls.at(-1)).toMatch(/\?limit=400$/));
  });


  it('asks before an add that would use a large part of the day, and goes ahead on yes', async () => {
    queueAnswers = [{ status: 'confirm' }, { status: 'started', total: 2 }];
    const confirm = vi.fn((_message: string) => true);
    vi.stubGlobal('confirm', confirm);
    render(<PlaylistsPage apiUrl={API} />, { wrapper: ToastProvider });

    fireEvent.click(await screen.findByRole('button', { name: /Add playlist to queue/i }));
    await waitFor(() => expect(queueCalls).toBe(2));
    expect(confirm.mock.calls[0]?.[0]).toBe("This playlist will use a large part of today's adding allowance. Add it anyway?");
    expect(queueUrls[1]).toMatch(/\?confirm=1$/);

    // The playlist itself is untouched.
    const titles = screen.getAllByRole('link').map((node) => node.textContent);
    expect(titles).toContain(kept.title);
    expect(titles).toContain(recent.title);
  });

  it('adds nothing when the listener says no', async () => {
    queueAnswers = [{ status: 'confirm' }];
    vi.stubGlobal('confirm', vi.fn(() => false));
    render(<PlaylistsPage apiUrl={API} />, { wrapper: ToastProvider });

    fireEvent.click(await screen.findByRole('button', { name: /Add playlist to queue/i }));
    await waitFor(() => expect(queueCalls).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(queueCalls).toBe(1);
  });

  it('reports what a pasted provider playlist saved and skipped', async () => {
    render(<PlaylistsPage apiUrl={API} />, { wrapper: ToastProvider });

    const box = await screen.findByLabelText('Track or playlist link');
    fireEvent.change(box, { target: { value: 'https://youtube.com/playlist?list=PL123&si=abc' } });
    fireEvent.click(screen.getByRole('button', { name: /^Add$/ }));

    const summary = await screen.findByText(`Saved 2 of 5 tracks to "${driving.name}".`);
    const report = summary.closest('.playlist-report')!;
    expect(report.textContent).toContain('2 were already in this playlist.');
    expect(report.textContent).toContain('A private video');
    expect(report.textContent).toContain('That YouTube video is unavailable.');
    expect(savedUrl).toBe('https://youtube.com/playlist?list=PL123&si=abc');
  });

  // A provider playlist holding one track also reports `attempted: 1`, so the
  // outcome decides whether there is anything to explain, not the count.
  it('explains a single track that was skipped instead of claiming it saved', async () => {
    saveResponse = {
      attempted: 1,
      saved: 0,
      duplicates: 0,
      skipped: [{ title: 'A private video', reason: 'That YouTube video is unavailable.' }],
    };
    render(<PlaylistsPage apiUrl={API} />, { wrapper: ToastProvider });

    const box = await screen.findByLabelText('Track or playlist link');
    fireEvent.change(box, { target: { value: 'https://youtube.com/playlist?list=PLone' } });
    fireEvent.click(screen.getByRole('button', { name: /^Add$/ }));

    const summary = await screen.findByText(`Saved 0 of 1 tracks to "${driving.name}".`);
    expect(summary.closest('.playlist-report')!.textContent).toContain(
      'That YouTube video is unavailable.',
    );
    expect(screen.queryByText(`That track is already in "${driving.name}".`)).toBeNull();
  });


  it('sends a chosen QueUp export and reports what each playlist took', async () => {
    render(<PlaylistsPage apiUrl={API} />, { wrapper: ToastProvider });

    const exported = {
      source: 'queup',
      kind: 'playlists',
      playlists: [
        { name: 'Driving', tracks: [{ provider: 'youtube', providerMediaId: 'aaaaaaaaaaa', title: 'A Track' }] },
      ],
    };
    const input = document.querySelector<HTMLInputElement>('.playlist-import-file input')!;
    fireEvent.change(input, {
      target: {
        files: [new File([JSON.stringify(exported)], 'queup-playlists.json', { type: 'application/json' })],
      },
    });

    const report = await screen.findByText('Late night');
    expect(report.closest('.playlist-import-result')!.textContent).toContain(
      'A private video: That YouTube video is unavailable.',
    );
    expect(screen.getByText(/2 added to the playlist you had/)).toBeDefined();
    await waitFor(() => expect(importedFile).toEqual(exported));
  });

  it('takes the export dropped anywhere on the import panel', async () => {
    render(<PlaylistsPage apiUrl={API} />, { wrapper: ToastProvider });

    const exported = {
      source: 'queup',
      kind: 'playlists',
      playlists: [
        { name: 'Driving', tracks: [{ provider: 'youtube', providerMediaId: 'aaaaaaaaaaa', title: 'A Track' }] },
      ],
    };
    const panel = document.querySelector<HTMLElement>('.playlist-import')!;

    fireEvent.dragOver(panel);
    expect(panel.className).toContain('is-dragging');

    fireEvent.drop(panel, {
      dataTransfer: {
        files: [new File([JSON.stringify(exported)], 'queup-playlists.json', { type: 'application/json' })],
      },
    });

    await waitFor(() => expect(importedFile).toEqual(exported));
    expect(panel.className).not.toContain('is-dragging');
  });

  it('refuses a file that is not the export, without asking the server', async () => {
    render(<PlaylistsPage apiUrl={API} />, { wrapper: ToastProvider });

    const input = document.querySelector<HTMLInputElement>('.playlist-import-file input')!;
    fireEvent.change(input, {
      target: { files: [new File(['not json at all'], 'notes.txt', { type: 'text/plain' })] },
    });

    expect((await screen.findByText(/That file is not JSON/)).textContent).toContain(
      'Use the file the QueUp snippet saved.',
    );
    expect(importedFile).toBeNull();
  });

  it('offers sign-in instead of a library when the viewer is signed out', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const signedOut = String(input).includes('/api/playlists');
        return Promise.resolve({
          ok: !signedOut,
          status: signedOut ? 401 : 200,
          json: () => Promise.resolve(signedOut ? { error: { code: 'UNAUTHENTICATED', message: 'Sign in.' } } : { listenerCount: 0, me: null }),
        } as Response);
      }),
    );

    render(<PlaylistsPage apiUrl={API} />, { wrapper: ToastProvider });

    await waitFor(() => expect(screen.getByText('Sign in with Destiny to keep private playlists.')).toBeDefined());
    expect(screen.queryByRole('button', { name: /Add playlist to queue/i })).toBeNull();
  });
});

describe('selecting tracks of a playlist', () => {
  const third = mediaRow('33333333-3333-4333-8333-333333333333', 'Third Of Three');
  const three: PlaylistDetail = {
    ...detail,
    trackCount: 3,
    tracks: [...detail.tracks, { media: third, position: 2, addedAt: '2026-08-29T12:02:00.000Z' }],
  };
  const row = (title: string) => screen.getByRole('link', { name: title }).closest('li')!;
  const selected = () =>
    [...document.querySelectorAll<HTMLElement>('.playlist-track-list .row-selected')].map(
      (li) => li.querySelector('a')!.textContent,
    );

  beforeEach(() => {
    detailAnswer = three;
  });

  it('selects by clicking rows, with Ctrl and Shift for more, and Escape clears it', async () => {
    render(<PlaylistsPage apiUrl={API} />, { wrapper: ToastProvider });
    await screen.findByRole('link', { name: third.title });
    expect(screen.queryByRole('toolbar', { name: 'Selected tracks' })).toBeNull();

    fireEvent.click(row(kept.title));
    fireEvent.click(row(third.title), { shiftKey: true });
    expect(selected()).toEqual([kept.title, recent.title, third.title]);
    fireEvent.click(row(recent.title), { ctrlKey: true });
    expect(selected()).toEqual([kept.title, third.title]);
    expect(screen.getByRole('toolbar', { name: 'Selected tracks' }).textContent).toContain('2 selected');

    // The row's own buttons stay theirs.
    fireEvent.click(screen.getByRole('button', { name: `Add ${recent.title} to your queue` }));
    expect(selected()).toEqual([kept.title, third.title]);

    fireEvent.keyDown(screen.getByRole('checkbox', { name: `Select ${kept.title}` }), { key: 'Escape' });
    expect(selected()).toEqual([]);
    expect(screen.queryByRole('toolbar', { name: 'Selected tracks' })).toBeNull();
  });

  it("selects from the keyboard with each row's checkbox", async () => {
    render(<PlaylistsPage apiUrl={API} />, { wrapper: ToastProvider });
    fireEvent.click(await screen.findByRole('checkbox', { name: `Select ${recent.title}` }));
    fireEvent.click(screen.getByRole('checkbox', { name: `Select ${third.title}` }));
    expect(selected()).toEqual([recent.title, third.title]);
  });

  it('removes the selection in one request, in playlist order, once confirmed', async () => {
    const confirm = vi.fn((_message: string) => true);
    vi.stubGlobal('confirm', confirm);
    render(<PlaylistsPage apiUrl={API} />, { wrapper: ToastProvider });
    await screen.findByRole('link', { name: third.title });

    fireEvent.click(row(third.title));
    fireEvent.click(row(kept.title), { ctrlKey: true });
    fireEvent.click(screen.getByRole('button', { name: 'Remove selected' }));

    expect(confirm).toHaveBeenCalledWith(`Remove 2 tracks from "${driving.name}"?`);
    await waitFor(() =>
      expect(writes).toContainEqual({
        url: `${API}/api/playlists/${driving.id}/tracks/remove`,
        method: 'POST',
        body: { mediaIds: [kept.id, third.id] },
      }),
    );
    await waitFor(() => expect(selected()).toEqual([]));
  });

  it('adds the selection to the queue as one job, and moves it to the bottom', async () => {
    render(<PlaylistsPage apiUrl={API} />, { wrapper: ToastProvider });
    await screen.findByRole('link', { name: third.title });

    fireEvent.click(row(kept.title));
    fireEvent.click(row(recent.title), { shiftKey: true });
    fireEvent.click(screen.getByRole('button', { name: 'Move to bottom' }));
    await waitFor(() =>
      expect(writes).toContainEqual({
        url: `${API}/api/playlists/${driving.id}/order`,
        method: 'PATCH',
        body: { mediaIds: [kept.id, recent.id], to: 3 },
      }),
    );
    // A move keeps the selection, so it can go on to the queue.
    expect(selected()).toEqual([kept.title, recent.title]);

    await waitFor(() => expect(screen.getByRole('button', { name: 'Add to queue' })).toHaveProperty('disabled', false));
    fireEvent.click(screen.getByRole('button', { name: 'Add to queue' }));
    await waitFor(() => expect(queueCalls).toBe(1));
    expect(writes.at(-1)).toEqual({
      url: `${API}/api/stations/main/playlists/${driving.id}/queue`,
      method: 'POST',
      body: { mediaIds: [kept.id, recent.id] },
    });
    await waitFor(() => expect(selected()).toEqual([]));
  });

  it("sends a row's own move as a place in the list", async () => {
    render(<PlaylistsPage apiUrl={API} />, { wrapper: ToastProvider });
    fireEvent.click(await screen.findByRole('button', { name: `Move ${third.title} up` }));
    await waitFor(() =>
      expect(writes).toContainEqual({
        url: `${API}/api/playlists/${driving.id}/order`,
        method: 'PATCH',
        body: { mediaIds: [third.id], to: 1 },
      }),
    );
    expect(screen.getByRole('button', { name: `Move ${third.title}: drag, or press Space and use the arrow keys` })).toBeDefined();
  });
});
