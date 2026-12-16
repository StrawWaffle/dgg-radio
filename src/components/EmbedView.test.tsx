import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StationSnapshot } from '../shared/contracts';
import EmbedView from './EmbedView';

const state = vi.hoisted(() => ({ station: null as StationSnapshot | null }));

vi.mock('./useStationSnapshot', () => ({
  useStationSnapshot: () => ({ station: state.station, error: null }),
}));

function stationSnapshot(): StationSnapshot {
  const startedAt = new Date('2026-08-28T12:00:00.000Z').toISOString();
  const requester = {
    id: '33333333-3333-4333-8333-333333333333',
    username: 'Requester',
    avatarUrl: null,
    role: 'listener' as const,
    team: null,
    flair: null,
    topEmote: null,
  };
  return {
    station: { slug: 'main', name: 'DGG Radio', owner: null },
    serverTime: new Date('2026-08-28T12:00:30.000Z').toISOString(),
    revision: 1,
    onAir: true,
    listenerCount: 1,
    listeners: { count: 1, site: 1, stream: 0, nicks: [], watching: [] },
    settings: {
      description: '',
      maxDurationSeconds: 1_800,
      shortestDurationSeconds: 0,
      repeatCooldownSeconds: 5_400,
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
    durationLimit: { seconds: 1_800, people: 0 },
    me: null,
    myStationRole: null,
    tunedStation: null,
    inQueue: false,
    queueNotice: null,
    addingJob: null,
    editableRuleIds: [],
    current: {
      id: '11111111-1111-4111-8111-111111111111',
      media: {
        id: '22222222-2222-4222-8222-222222222222',
        provider: 'youtube',
        providerMediaId: 'M7lc1UVf-VE',
        providerArtistId: 'channel-M7lc1UVf-VE',
        canonicalUrl: 'https://www.youtube.com/watch?v=M7lc1UVf-VE',
        title: 'YouTube IFrame API Demo',
        artist: 'YouTube Developers',
        durationSeconds: 120,
        thumbnailUrl: 'https://i.ytimg.com/vi/M7lc1UVf-VE/hqdefault.jpg',
      },
      requestedBy: requester,
      status: 'playing',
      requestedAt: startedAt,
      startedAt,
      upvotes: 4,
      downvotes: 2,
      myVote: 0,
    },
    queue: [
      {
        id: '44444444-4444-4444-8444-444444444444',
        media: {
          id: '55555555-5555-4555-8555-555555555555',
          provider: 'soundcloud',
          providerMediaId: '555555',
          providerArtistId: 'channel-555555',
          canonicalUrl: 'https://soundcloud.com/artist/next-track',
          title: 'Next track',
          artist: 'Queue artist',
          durationSeconds: 245,
          thumbnailUrl: null,
        },
        requestedBy: requester,
        status: 'queued',
        requestedAt: startedAt,
        startedAt: null,
        upvotes: 0,
        downvotes: 0,
        myVote: 0,
        away: false,
      },
    ],
    stillHere: null,
    myQueue: [],
    myNotices: [],
    rules: [],
    selectorStats: [],
    currentGenres: null,
    previous: null,
  };
}

describe('OBS embeds', () => {
  beforeEach(() => {
    state.station = stationSnapshot();
  });

  it('renders only the provider mount in player mode', () => {
    const html = renderToStaticMarkup(
      createElement(EmbedView, { apiUrl: 'https://api.example.com', mode: 'player' }),
    );

    expect(html).toContain('embed-media-youtube');
    expect(html).not.toContain('YouTube IFrame API Demo');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('<input');
  });

  it('renders artwork and track text without a media player in playing mode', () => {
    const html = renderToStaticMarkup(
      createElement(EmbedView, { apiUrl: 'https://api.example.com', mode: 'playing' }),
    );

    expect(html).toContain('YouTube IFrame API Demo');
    expect(html).toContain('YouTube Developers');
    expect(html).toContain('<span class="embed-playing-meta">Requested by Requester</span>');
    expect(html).toContain('<span class="embed-vote embed-vote-up">▲ 4</span>');
    expect(html).toContain('<span class="embed-vote embed-vote-down">▼ 2</span>');
    expect(html).toContain('embed-progress-fill');
    expect(html).toContain('0:00 / 2:00');
    expect(html).toContain('hqdefault.jpg');
    expect(html).not.toContain('embed-media-provider');
    expect(html).not.toContain('<iframe');
  });

  it('keeps vote counts of zero in the plain text colour', () => {
    state.station = { ...stationSnapshot(), current: { ...stationSnapshot().current!, upvotes: 0, downvotes: 0 } };
    const html = renderToStaticMarkup(
      createElement(EmbedView, { apiUrl: 'https://api.example.com', mode: 'playing' }),
    );

    expect(html).toContain('<span class="embed-vote">▲ 0</span>');
    expect(html).toContain('<span class="embed-vote">▼ 0</span>');
  });

  it('renders the upcoming station queue without controls', () => {
    const html = renderToStaticMarkup(
      createElement(EmbedView, { apiUrl: 'https://api.example.com', mode: 'queue' }),
    );

    expect(html).toContain('Next track');
    expect(html).toContain('embed-scrolling-text embed-queue-title');
    expect(html).toContain('Queue artist · 4:05');
    expect(html).toContain('Requested by Requester');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('<input');
  });

  it('renders an empty transparent overlay when the station is idle', () => {
    state.station = { ...stationSnapshot(), current: null };

    const html = renderToStaticMarkup(
      createElement(EmbedView, { apiUrl: 'https://api.example.com', mode: 'playing' }),
    );

    expect(html).toBe('<main class="embed-root" aria-label="Nothing playing"></main>');
  });
});
