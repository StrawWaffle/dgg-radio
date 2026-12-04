// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlaylistLibrary, PlaylistImportResult } from '../shared/contracts';
import ImportPage from './ImportPage';
import { ToastProvider } from './Toasts';

const API = 'http://api.test';

const library: PlaylistLibrary = {
  playlists: [
    { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Driving', builtIn: false, trackCount: 2, updatedAt: '2026-08-29T12:00:00.000Z' },
  ],
  memberships: {},
};

const exported = {
  source: 'youtube-music',
  kind: 'playlists',
  exportedAt: '2026-12-04T12:00:00.000Z',
  playlists: [
    {
      id: 'PL1',
      name: 'Driving',
      about: 'Playlist • You',
      tracks: [{ provider: 'youtube', providerMediaId: 'aaaaaaaaaaa', title: 'Someone – A Track', artists: 'Someone' }],
      unavailable: [{ title: 'Me – My own upload' }],
    },
    {
      id: 'LM',
      name: 'Liked Music',
      tracks: [{ provider: 'youtube', providerMediaId: 'bbbbbbbbbbb', title: 'Someone – Another' }],
      unavailable: [],
    },
  ],
};

const answer: PlaylistImportResult = {
  playlists: [{ name: 'Driving', created: false, attempted: 1, saved: 1, duplicates: 0, skipped: [] }],
};

let sent: unknown[] = [];
/** Answers for the import route, in order; a number is a refusal with that Retry-After. */
let importAnswers: Array<PlaylistImportResult | number> = [];

beforeEach(() => {
  sent = [];
  importAnswers = [answer];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/playlists/import')) {
        sent.push(JSON.parse(String(init?.body)));
        const next = importAnswers.shift() ?? answer;
        const refused = typeof next === 'number';
        return Promise.resolve({
          ok: !refused,
          status: refused ? 429 : 200,
          headers: new Headers(refused ? { 'Retry-After': String(next) } : {}),
          json: () => Promise.resolve(refused ? { error: { code: 'RATE_LIMITED', message: 'Slow down.' } } : next),
        } as Response);
      }
      const body = url.includes('/api/playlists') ? library : { listenerCount: 0, me: null };
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as Response);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function choose(contents: string, name = 'youtube-music-playlists.json') {
  const input = document.querySelector<HTMLInputElement>('.playlist-import-file input')!;
  fireEvent.change(input, { target: { files: [new File([contents], name, { type: 'application/json' })] } });
}

describe('ImportPage', () => {
  it('lists the playlists in the file, sends the chosen ones and reports what came across', async () => {
    render(<ImportPage apiUrl={API} />, { wrapper: ToastProvider });
    choose(JSON.stringify(exported));

    expect(await screen.findByText('2 playlists from YouTube Music')).toBeDefined();
    await waitFor(() => expect(screen.getByText(/adds to your playlist of that name/)).toBeDefined());

    fireEvent.click(screen.getByRole('checkbox', { name: /Liked Music/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Import 1 playlist (1 tracks)' }));

    const result = await screen.findByRole('region', { name: 'Import result' });
    expect(result.textContent).toContain('1 added to the playlist you had, 1 skipped');
    expect(result.textContent).toContain('Me – My own upload: No YouTube video');
    expect(sent).toEqual([
      {
        source: 'youtube-music',
        playlists: [{ name: 'Driving', tracks: [{ provider: 'youtube', providerMediaId: 'aaaaaaaaaaa', title: 'Someone – A Track' }] }],
      },
    ]);
  });

  it('takes the file dropped on the panel', async () => {
    render(<ImportPage apiUrl={API} />, { wrapper: ToastProvider });
    const panel = document.querySelector<HTMLElement>('.playlist-import')!;

    fireEvent.dragOver(panel);
    expect(panel.className).toContain('is-dragging');
    fireEvent.drop(panel, {
      dataTransfer: { files: [new File([JSON.stringify({ ...exported, source: 'queup' })], 'queup-playlists.json')] },
    });

    expect(await screen.findByText('2 playlists from QueUp')).toBeDefined();
    expect(panel.className).not.toContain('is-dragging');
  });

  it('waits out the station refusing too many imports and carries on', async () => {
    importAnswers = [1, answer];
    render(<ImportPage apiUrl={API} />, { wrapper: ToastProvider });
    choose(JSON.stringify(exported));
    fireEvent.click(await screen.findByRole('button', { name: 'Import 2 playlists (2 tracks)' }));

    expect(await screen.findByText(/Carrying on in 1 s/)).toBeDefined();
    await screen.findByRole('region', { name: 'Import result' }, { timeout: 3000 });
    expect(sent).toHaveLength(2);
  });

  it('refuses a file that is not an export, without asking the server', async () => {
    render(<ImportPage apiUrl={API} />, { wrapper: ToastProvider });

    choose('not json at all', 'notes.txt');
    expect(await screen.findByText(/That file is not JSON/)).toBeDefined();

    choose(JSON.stringify({ source: 'spotify', kind: 'playlists', playlists: [] }));
    expect(await screen.findByText(/not one the snippets save/)).toBeDefined();
    expect(sent).toEqual([]);
  });
});
