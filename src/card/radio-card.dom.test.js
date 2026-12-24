// @vitest-environment jsdom
// The player card on a page: started with a stand-in for the API, as the Glorp
// userscript and the listen embed start it.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, onTestFinished, test } from 'vitest';

const src = readFileSync(join(import.meta.dirname, '../../public/card/radio-card.js'), 'utf8');
let Card;
beforeAll(() => {
  // jsdom draws nothing; the display does without a context.
  HTMLCanvasElement.prototype.getContext = () => null;
  Card = new Function(`${src}\nreturn DggRadioCard;`)();
});
afterEach(() => { Card.stop(); document.body.innerHTML = ''; });

const T0 = Date.now();
const ME = { id: 'u-me', username: 'Kettle' };
function snapshot(me, extra) {
  return Object.assign({
    revision: 5,
    serverTime: new Date(T0).toISOString(),
    station: { slug: 'main', name: 'DGG Radio' },
    onAir: true,
    current: {
      id: 'q1', upvotes: 2, downvotes: 0, myVote: 0, startedAt: new Date(T0 - 30000).toISOString(),
      requestedBy: { id: 'u-pine', username: 'Pinecone42' },
      media: { id: 'm1', title: 'Snowfall', artist: 'Paper Lanterns', durationSeconds: 200, provider: 'youtube' },
    },
    queue: [],
    me,
    myQueue: [],
    inQueue: false,
    myNotices: [],
  }, extra);
}

/** The API, answering from [routes] by "METHOD path"; every call is kept. */
function api(routes) {
  const calls = [];
  const request = (method, path, body) => {
    calls.push([method, path, body]);
    const key = Object.keys(routes).find((k) => k === `${method} ${path}` || (k.endsWith('*') && `${method} ${path}`.startsWith(k.slice(0, -1))));
    const body2 = key ? routes[key] : null;
    const answer = typeof body2 === 'function' ? body2(body) : body2;
    return Promise.resolve(answer === null ? { status: 404, body: null, error: { code: 'HTTP_404', message: null }, wait: 0 }
      : { status: 200, body: answer, error: null, wait: 0 });
  };
  return { calls, request };
}
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
const stations = { stations: [{ slug: 'main', name: 'DGG Radio' }, { slug: 'lofi-den', name: 'Lofi Den' }] };

test('signed out: the station on the display, a sign-in link of the page\'s own, no minimise or grip', async () => {
  const server = api({ 'GET /api/stations/main': snapshot(null), 'GET /api/stations/main/listeners': { count: 0, nicks: [] }, 'GET /api/stations': stations });
  const clicked = [];
  const card = Card.start({
    request: server.request,
    signIn: { href: 'https://example.test/connect', onClick: (e) => { e.preventDefault(); clicked.push(1); } },
  });
  await settle();
  assert.strictEqual(document.getElementById('dgr-card'), card.card);
  assert(document.getElementById('dgr-queue'), 'the Queue panel is on the page, hidden');
  assert.deepStrictEqual(server.calls.map((c) => c[1]).slice(0, 3).sort(), ['/api/stations', '/api/stations/main', '/api/stations/main/listeners']);
  const link = card.card.querySelector('a.dgr-signin');
  assert.strictEqual(link.getAttribute('href'), 'https://example.test/connect');
  link.click();
  assert.deepStrictEqual(clicked, [1], "the page's own sign-in runs");
  assert.strictEqual(card.card.querySelector('.dgr-minimise'), null, 'nothing to minimise to');
  assert.strictEqual(card.card.querySelector('.dgr-grip'), null);
  assert.match(card.card.querySelector('.dgr-lcd').title, /Snowfall/);
});

test('signed in: votes count at once and go to the API; the heart saves to Liked', async () => {
  let votes = 0;
  const server = api({
    'GET /api/stations/main': () => snapshot(ME, votes ? { current: Object.assign(snapshot(ME).current, { upvotes: 3, myVote: 1 }) } : {}),
    'GET /api/stations/main/listeners': { count: 1, nicks: ['Kettle'] },
    'GET /api/stations': stations,
    'GET /api/playlists*': { playlists: [{ id: 'p-liked', name: 'Liked', builtIn: true, trackCount: 4 }], memberships: { m1: [] } },
    'POST /api/queue/q1/vote': () => { votes++; return { ok: true }; },
    'PUT /api/playlists/p-liked/tracks/m1': { ok: true },
  });
  const card = Card.start({ request: server.request });
  await settle();
  const up = card.card.querySelector('.dgr-up');
  assert(up, 'an upvote button');
  assert.strictEqual(up.textContent, '2');
  up.click();
  assert.strictEqual(card.card.querySelector('.dgr-up').textContent, '3', 'shown at once');
  await settle();
  assert.deepStrictEqual(server.calls.find((c) => c[1] === '/api/queue/q1/vote'), ['POST', '/api/queue/q1/vote', { value: 1 }]);
  assert.strictEqual(card.card.querySelector('.dgr-up').getAttribute('aria-pressed'), 'true');
  card.card.querySelector('.dgr-heart').click();
  await settle();
  assert(server.calls.some((c) => c[0] === 'PUT' && c[1] === '/api/playlists/p-liked/tracks/m1'), 'saved to Liked');
});

test('the Queue: words search, a link adds to your queue, join the rotation', async () => {
  const server = api({
    'GET /api/stations/main': snapshot(ME, { myQueue: [{ id: 'q9', media: { id: 'm9', title: 'Mine', artist: 'Me', durationSeconds: 100, provider: 'youtube' }, requestedBy: ME }] }),
    'GET /api/stations/main/listeners': { count: 0, nicks: [] },
    'GET /api/stations': stations,
    'GET /api/playlists*': { playlists: [], memberships: {} },
    'GET /api/search*': { results: [{ url: 'https://youtu.be/a', title: 'Found', artist: 'Band', durationSeconds: 99, provider: 'youtube' }] },
    'POST /api/stations/main/queue': { ok: true },
    'PUT /api/stations/main/queue/seat': { ok: true },
  });
  const card = Card.start({ request: server.request });
  await settle();
  card.card.querySelector('.dgr-queue').click();
  const panel = card.panel;
  assert.strictEqual(panel.hidden, false, 'open');
  panel.querySelector('#dgr-tab-mine').click();
  const input = panel.querySelector('#dgr-add');
  input.value = 'paper lanterns';
  panel.querySelector('.dgr-adding form').dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  assert(server.calls.some((c) => c[0] === 'GET' && c[1] === '/api/search?q=paper%20lanterns&provider=all'));
  const add = panel.querySelector('.dgr-results button[aria-label^="Add "]');
  assert(add, 'a result to add');
  add.click();
  await settle();
  assert.deepStrictEqual(server.calls.find((c) => c[1] === '/api/stations/main/queue'), ['POST', '/api/stations/main/queue', { url: 'https://youtu.be/a' }]);
  assert.match(panel.querySelector('.dgr-yours').textContent, /Mine/);
  [...panel.querySelectorAll('.dgr-yours button')].find((b) => /Join queue/.test(b.textContent)).click();
  await settle();
  assert(server.calls.some((c) => c[0] === 'PUT' && c[1] === '/api/stations/main/queue/seat'), 'joined');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  assert.strictEqual(panel.hidden, true, 'Escape closes it');
});

test('the Queue: results filtered by provider, previewed without adding, opened at the source', async () => {
  const found = [
    { url: 'https://www.youtube.com/watch?v=abcdefghijk', title: 'Clip', artist: 'Band', durationSeconds: 99, provider: 'youtube' },
    { url: 'https://soundcloud.com/band/song', title: 'Song', artist: 'Band', durationSeconds: 120, provider: 'soundcloud' },
  ];
  let snaps = 0;
  const server = api({
    'GET /api/stations/main': () => { snaps++; return snapshot(ME); },
    'GET /api/stations/main/listeners': { count: 0, nicks: [] },
    'GET /api/stations': stations,
    'GET /api/playlists*': { playlists: [], memberships: {} },
    'GET /api/search*': { results: found, youtube: 'ok' },
  });
  const previews = [];
  const card = Card.start({ request: server.request, onPreview: (playing) => previews.push(playing) });
  await settle();
  card.card.querySelector('.dgr-queue').click();
  const panel = card.panel;
  const filter = (name) => [...panel.querySelectorAll('.dgr-filter button')].find((b) => b.textContent === name);
  assert.strictEqual(filter('All').getAttribute('aria-pressed'), 'true');
  filter('SoundCloud').click();
  assert(!server.calls.some((c) => c[1].startsWith('/api/search')), 'no search before words are typed');
  panel.querySelector('#dgr-add').value = 'band';
  panel.querySelector('.dgr-adding form').dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  assert(server.calls.some((c) => c[1] === '/api/search?q=band&provider=soundcloud'));
  filter('YouTube').click();
  await settle();
  assert(server.calls.some((c) => c[1] === '/api/search?q=band&provider=youtube'), 'the search shown is asked again');
  assert.strictEqual(filter('YouTube').getAttribute('aria-pressed'), 'true');

  const open = panel.querySelector('.dgr-results a[aria-label="Open Clip on YouTube"]');
  assert.strictEqual(open.getAttribute('href'), found[0].url);
  assert.strictEqual(open.getAttribute('target'), '_blank');

  panel.querySelector('.dgr-results button[aria-label="Preview Clip"]').click();
  const frame = panel.querySelector('.dgr-preview iframe');
  assert.strictEqual(frame.getAttribute('src'), 'https://www.youtube-nocookie.com/embed/abcdefghijk?autoplay=1&rel=0');
  assert.deepStrictEqual(previews, [true]);
  card.refresh();
  await settle();
  assert(snaps > 1);
  assert.strictEqual(panel.querySelector('.dgr-preview iframe'), frame, 'a new snapshot leaves the preview playing');
  panel.querySelector('.dgr-results button[aria-label="Preview Song"]').click();
  assert.match(panel.querySelector('.dgr-preview iframe').getAttribute('src'), /^https:\/\/w\.soundcloud\.com\/player\/\?url=https%3A%2F%2Fsoundcloud\.com%2Fband%2Fsong/);
  assert.deepStrictEqual(previews, [true], 'one preview to another: still previewing');
  assert(!server.calls.some((c) => c[0] === 'POST'), 'nothing added');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  assert.strictEqual(panel.querySelector('.dgr-preview'), null);
  assert.deepStrictEqual(previews, [true, false], 'closing the Queue ends the preview');
});

test('the Queue without previews (preview: false): each result opens at the source and can be added', async () => {
  const server = api({
    'GET /api/stations/main': snapshot(ME),
    'GET /api/stations/main/listeners': { count: 0, nicks: [] },
    'GET /api/stations': stations,
    'GET /api/playlists*': { playlists: [], memberships: {} },
    'GET /api/search*': { results: [{ url: 'https://www.youtube.com/watch?v=abcdefghijk', title: 'Clip', artist: 'Band', durationSeconds: 99, provider: 'youtube' }], youtube: 'ok' },
  });
  const card = Card.start({ request: server.request, preview: false });
  await settle();
  card.card.querySelector('.dgr-queue').click();
  const panel = card.panel;
  panel.querySelector('#dgr-add').value = 'band';
  panel.querySelector('.dgr-adding form').dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  assert(panel.querySelector('.dgr-results a[aria-label="Open Clip on YouTube"]'));
  assert(panel.querySelector('.dgr-results button[aria-label="Add Clip to your queue"]'));
  assert.strictEqual(panel.querySelector('.dgr-results button[aria-label="Preview Clip"]'), null);
});

test('another station picked on the card goes to the page (onStation); the tab is handed over', async () => {
  const server = api({ 'GET /api/stations/main': snapshot(null), 'GET /api/stations/main/listeners': { count: 0, nicks: [] }, 'GET /api/stations': stations });
  const picked = [];
  const card = Card.start({ request: server.request, onStation: (slug, name) => picked.push([slug, name]) });
  await settle();
  card.card.querySelector('button.dgr-station').click();
  const option = [...card.card.querySelectorAll('.dgr-stations button')].find((b) => /Lofi Den/.test(b.textContent));
  option.click();
  assert.deepStrictEqual(picked, [['lofi-den', 'Lofi Den']]);
  const kept = card.handOver();
  assert(kept && kept.remote, 'the tab it holds, to start the next card with');
});

test('minimise, grip and layout: only where the page asks; stop takes the card away', async () => {
  const server = api({ 'GET /api/stations/main': snapshot(null), 'GET /api/stations/main/listeners': { count: 0, nicks: [] }, 'GET /api/stations': stations });
  const hidden = [];
  let layouts = 0, changes = 0;
  const card = Card.start({ request: server.request, minimise: (on) => hidden.push(on), grip: true, onLayout: () => { layouts++; }, onChange: () => { changes++; } });
  await settle();
  assert(card.card.querySelector('.dgr-grip'), 'a grip');
  card.card.querySelector('.dgr-minimise').click();
  assert.deepStrictEqual(hidden, [true]);
  assert(layouts > 0 && changes > 0, 'the page hears when to place the card and redraw its own parts');
  card.setBelow(true);
  card.stop();
  assert.strictEqual(document.getElementById('dgr-card'), null);
  assert.strictEqual(document.getElementById('dgr-queue'), null);
  assert.strictEqual(card.snap(), null, 'a stopped card knows nothing');
});

test('on another site: no sign-in link where it cannot work, a sign-out at the Queue\'s foot, notices from the page', async () => {
  const server = api({ 'GET /api/stations/main': snapshot(ME), 'GET /api/stations/main/listeners': { count: 0, nicks: [] }, 'GET /api/stations': stations, 'GET /api/playlists*': { playlists: [], memberships: {} } });
  const out = [];
  const card = Card.start({ request: server.request, signIn: null, signOut: { text: 'Disconnect this site', onClick: () => out.push(1) } });
  await settle();
  const button = card.panel.querySelector('.dgr-signout');
  assert.strictEqual(button.textContent, 'Disconnect this site');
  assert.strictEqual(button.hidden, false, 'shown while signed in');
  button.click();
  assert.deepStrictEqual(out, [1]);
  card.say('The browser blocked it.');
  assert.match(card.card.querySelector('.dgr-notice').textContent, /blocked it/);
  card.stop();

  const signedOut = api({ 'GET /api/stations/main': snapshot(null), 'GET /api/stations/main/listeners': { count: 0, nicks: [] }, 'GET /api/stations': stations });
  const again = Card.start({ request: signedOut.request, signIn: null, signOut: { text: 'Disconnect this site', onClick: () => {} } });
  await settle();
  assert.strictEqual(again.card.querySelector('.dgr-signin'), null, 'no sign-in link');
  assert.strictEqual(again.panel.querySelector('.dgr-signin').textContent, '');
  assert.strictEqual(again.panel.querySelector('.dgr-signout').hidden, true, 'nothing to sign out of');
});

test("fetchSend: a token as a bearer token without the cookie; the cookie otherwise, unless left out", async () => {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (url, init) => {
    calls.push([url, init]);
    return Promise.resolve(new Response('{"ok":true}', { status: 429, headers: { 'retry-after': '7' } }));
  };
  try {
    const a = await Card.fetchSend('https://api.test', 'POST', '/api/queue/q1/vote', { value: 1 }, 'tok-0123456789abcdefghij');
    await Card.fetchSend('https://api.test', 'GET', '/api/stations/main', undefined, null);
    await Card.fetchSend('https://api.test', 'GET', '/api/stations/main', undefined, null, false);
    assert.strictEqual(a.wait, 7000, 'Retry-After read');
    const [vote, cookie, none] = calls;
    assert.strictEqual(vote[0], 'https://api.test/api/queue/q1/vote');
    assert.strictEqual(vote[1].headers.authorization, 'Bearer tok-0123456789abcdefghij');
    assert.strictEqual(vote[1].credentials, 'omit');
    assert.strictEqual(vote[1].body, '{"value":1}');
    assert.strictEqual(cookie[1].credentials, 'include');
    assert.strictEqual(cookie[1].headers.authorization, undefined);
    assert.strictEqual(none[1].credentials, 'omit');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('compact: the row of actions alone, under a player that shows the track', async () => {
  const server = api({ 'GET /api/stations/main': snapshot(ME), 'GET /api/stations/main/listeners': { count: 0, nicks: [] }, 'GET /api/stations': stations, 'GET /api/playlists*': { playlists: [], memberships: {} } });
  const card = Card.start({ request: server.request, compact: true });
  await settle();
  assert(card.card.classList.contains('is-compact'));
  for (const gone of ['.dgr-lcd', '.dgr-seg', '.dgr-remote', '.dgr-lamp', '.dgr-station', '.dgr-minimise']) {
    assert.strictEqual(card.card.querySelector(gone), null, gone);
  }
  assert(card.card.querySelector('.dgr-up') && card.card.querySelector('.dgr-heart') && card.card.querySelector('.dgr-queue'));
  card.card.querySelector('.dgr-queue').click();
  assert.strictEqual(card.panel.hidden, false, 'the Queue opens');
});

test("QUEUE can be shown by the page: openQueue true keeps it closed here; the Queue alone opens and says it closed", async () => {
  const server = api({ 'GET /api/stations/main': snapshot(ME), 'GET /api/stations/main/listeners': { count: 0, nicks: [] }, 'GET /api/stations': stations, 'GET /api/playlists*': { playlists: [], memberships: {} } });
  let asked = 0;
  const strip = Card.start({ request: server.request, compact: true, openQueue: () => { asked++; return true; } });
  await settle();
  strip.card.querySelector('.dgr-queue').click();
  assert.strictEqual(asked, 1);
  assert.strictEqual(strip.panel.hidden, true, 'the page shows it, not this frame');
  strip.stop();

  const closed = [];
  const alone = Card.start({ request: server.request, compact: true, onQueueClose: () => closed.push(1), openQueue: () => true });
  await settle();
  alone.card.hidden = true;
  alone.openQueue();
  assert.strictEqual(alone.panel.hidden, false, 'opened by the page, whatever openQueue says');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  assert.strictEqual(alone.panel.hidden, true);
  assert.deepStrictEqual(closed, [1]);
});

test("the station's length limit: under the search, on tracks over it, and Add off for those", async () => {
  const track = (id, title, durationSeconds) => ({ id, away: false, requestedBy: ME, startedAt: new Date(T0).toISOString(), status: 'finished', upvotes: 0, downvotes: 0,
    media: { id: `m-${id}`, title, artist: 'Band', durationSeconds, provider: 'youtube', canonicalUrl: `https://www.youtube.com/watch?v=${id}` } });
  const found = [['Short', 200], ['Longer', 400], ['Album', 2700]].map(([title, durationSeconds]) => ({ url: `https://www.youtube.com/watch?v=${title}`, title, artist: 'Band', durationSeconds, provider: 'youtube' }));
  const limits = { settings: { maxDurationSeconds: 480 }, durationLimit: { seconds: 240, people: 2 } };
  const server = api({
    'GET /api/stations/main': snapshot(ME, { ...limits, myQueue: [track('a', 'Mine', 300)] }),
    'GET /api/stations/main/listeners': { count: 0, nicks: [] },
    'GET /api/stations': stations,
    'GET /api/playlists*': { playlists: [], memberships: {} },
    'GET /api/search*': { results: found, youtube: 'ok' },
    'GET /api/history*': { entries: [track('b', 'Old epic', 900)], total: 1 },
  });
  const card = Card.start({ request: server.request });
  await settle();
  card.card.querySelector('.dgr-queue').click();
  const panel = card.panel;
  panel.querySelector('#dgr-tab-mine').click();
  assert.match(panel.querySelector('.dgr-limit').textContent, /^Tracks can be up to 8:00 long\. With 2 in the queue it's 4:00 for now/);
  assert.strictEqual(panel.querySelector('.dgr-yours .dgr-over').textContent, 'over 4:00 for now, waits');
  panel.querySelector('#dgr-add').value = 'band';
  panel.querySelector('.dgr-adding form').dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  const rows = [...panel.querySelectorAll('.dgr-results .dgr-track')];
  assert.deepStrictEqual(rows.map((r) => r.querySelector('.dgr-over')?.textContent), [undefined, 'over 4:00 for now, waits', 'over the 8:00 limit']);
  assert.deepStrictEqual(rows.map((r) => r.querySelector('button[title="Add to your queue"]').disabled), [false, false, true]);
  panel.querySelector('#dgr-tab-past').click();
  await settle();
  assert(panel.querySelector('.dgr-past button[title="Add to your queue"]').disabled);
});

test("the station's length limit signed out: beside the sign-in link; none from a station that doesn't say", async () => {
  const start = async (extra) => {
    const server = api({ 'GET /api/stations/main': snapshot(null, extra), 'GET /api/stations/main/listeners': { count: 0, nicks: [] }, 'GET /api/stations': stations });
    const card = Card.start({ request: server.request, signIn: { href: 'https://example.com/' } });
    await settle();
    card.card.querySelector('.dgr-queue').click();
    return card.panel;
  };
  assert.match((await start({ settings: { maxDurationSeconds: 480 } })).querySelector('.dgr-signin').textContent, /Tracks can be up to 8:00 long\.$/);
  const none = await start();
  assert.match(none.querySelector('.dgr-signin').textContent, /see your queue\.$/);
  assert(none.querySelector('.dgr-limit').hidden);
});

test('your queue: move a track to the top, up or down, through the order route', async () => {
  const row = (id, title) => ({ id, away: false, requestedBy: ME, media: { id: `m-${id}`, title, artist: '', durationSeconds: 100, provider: 'youtube' } });
  const server = api({
    'GET /api/stations/main': snapshot(ME, { myQueue: [row('a', 'First'), row('b', 'Second'), row('c', 'Third')] }),
    'GET /api/stations/main/listeners': { count: 0, nicks: [] },
    'GET /api/stations': stations,
    'GET /api/playlists*': { playlists: [], memberships: {} },
    'PATCH /api/queue/order': { ok: true },
  });
  const card = Card.start({ request: server.request });
  await settle();
  card.card.querySelector('.dgr-queue').click();
  const panel = card.panel;
  panel.querySelector('#dgr-tab-mine').click();
  const button = (label) => panel.querySelector(`.dgr-yours button[aria-label="${label}"]`);
  assert(button('Move First up').disabled, 'the top one cannot go up');
  assert(button('Move First to the top of your queue').disabled);
  assert(button('Move Third down').disabled, 'the last one cannot go down');
  const orders = () => server.calls.filter((c) => c[0] === 'PATCH').map((c) => c[2]);
  button('Move Third to the top of your queue').click();
  await settle();
  button('Move Second up').click();
  await settle();
  button('Move First down').click();
  await settle();
  assert.deepStrictEqual(orders(), [{ ids: ['c'], to: 0 }, { ids: ['b'], to: 0 }, { ids: ['a'], to: 1 }]);
});

test("the room's queue: the next track under the display, your place, the three tabs as the Glorp app's, kept", async () => {
  const kept = {};
  const prefs = { get: (k) => kept[k], set: (k, v) => { kept[k] = v; } };
  const row = (id, user, title, sec) => ({ id, away: false, requestedBy: user, media: { id: `m-${id}`, title, artist: '', durationSeconds: sec, provider: 'youtube' } });
  const played = (id, title, status, up, down) => ({ id, status, upvotes: up, downvotes: down, startedAt: new Date(T0 - 600000).toISOString(),
    requestedBy: { id: 'u-ash', username: 'Ashfall' }, media: { id: `m-${id}`, title, artist: 'Band', durationSeconds: 100, provider: 'youtube', url: `https://youtu.be/${id}` } });
  const server = api({
    'GET /api/stations/main': snapshot(ME, {
      inQueue: true,
      queue: [row('q2', { id: 'u-ash', username: 'Ashfall' }, 'Glass Harbor', 240), row('q3', ME, 'Mine', 100), row('q4', { id: 'u-pine', username: 'Pinecone42' }, 'Again', 90)],
      myQueue: [row('q3', ME, 'Mine', 100)],
    }),
    'GET /api/stations/main/listeners': { count: 0, nicks: [] },
    'GET /api/stations': stations,
    'GET /api/playlists*': { playlists: [], memberships: {} },
    'GET /api/history?station=main&limit=20&page=1': { entries: [played('q1', 'Snowfall', 'playing', 2, 0), played('h1', 'Old One', 'played', 4, 1), played('h2', 'Cut Short', 'skipped', 0, 3)], total: 23 },
    'GET /api/history?station=main&limit=20&page=2': { entries: [played('h3', 'Older Still', 'played', 1, 0)], total: 23 },
    'POST /api/stations/main/queue': { ok: true },
  });
  const card = Card.start({ request: server.request, prefs });
  await settle();
  const line = card.card.querySelector('.dgr-nextline');
  assert(line, 'the next track under the display');
  assert.match(line.textContent, /NEXT/);
  assert.match(line.textContent, /Glass Harbor · Ashfall/);
  assert.match(line.textContent, /you're 2nd/);
  kept.queueTab = 'past';
  line.click();
  const panel = card.panel;
  assert.strictEqual(panel.hidden, false, 'a click opens the Queue');
  const tabs = [...panel.querySelectorAll('.dgr-tabs [role=tab]')];
  assert.deepStrictEqual(tabs.map((t) => t.textContent), ['Up next · 3', 'Your queue · 1', 'Played before']);
  const shown = () => [...panel.querySelectorAll('[role=tabpanel]')].filter((x) => !x.hidden).map((x) => x.id);
  assert.deepStrictEqual(shown(), ['dgr-list-next'], 'the next line opens Up next');
  assert.strictEqual(tabs[0].getAttribute('aria-selected'), 'true');
  assert.match(panel.querySelector('.dgr-next .dgr-turn').textContent, /^You're 2nd, in about \d+ min\.$/);
  assert.match(panel.querySelector('.dgr-next .dgr-track.is-mine').textContent, /Mine/);
  assert(!server.calls.some((c) => c[1].startsWith('/api/history')), 'nothing asked of the history until its tab shows');
  // Your queue: the search, your place and your tracks.
  tabs[1].click();
  assert.strictEqual(kept.queueTab, 'mine');
  assert.deepStrictEqual(shown(), ['dgr-list-mine']);
  assert(panel.querySelector('#dgr-list-mine #dgr-add'), 'the search is in Your queue');
  assert.match(panel.querySelector('.dgr-yours').textContent, /You're 2nd, in about.*Mine/);
  // Arrows move between the tabs.
  panel.querySelector('.dgr-tabs').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  assert.deepStrictEqual(shown(), ['dgr-list-past']);
  await settle();
  const pastRows = () => [...panel.querySelectorAll('.dgr-past .dgr-track')];
  assert.deepStrictEqual(pastRows().map((r) => r.querySelector('strong').textContent), ['Old One', 'Cut Short'], 'the track on air is left out');
  assert.match(pastRows()[0].querySelector('.dgr-past-votes').getAttribute('aria-label'), /4 up, 1 down/);
  assert(pastRows()[0].querySelector('.dgr-past-when').textContent.length >= 5, 'when it started');
  assert(pastRows()[1].classList.contains('is-skipped'));
  pastRows()[0].querySelector('button[aria-label="Add Old One to your queue"]').click();
  await settle();
  assert(server.calls.some((c) => c[0] === 'POST' && c[1] === '/api/stations/main/queue' && c[2].url === 'https://youtu.be/h1'), 'added again from what played');
  [...panel.querySelectorAll('.dgr-past button')].find((b) => b.textContent === 'Older').click();
  await settle();
  assert.deepStrictEqual(pastRows().map((r) => r.querySelector('strong').textContent), ['Old One', 'Cut Short', 'Older Still']);
  assert(![...panel.querySelectorAll('.dgr-past button')].some((b) => b.textContent === 'Older'), 'no more once all 23 are in');
  assert.strictEqual(server.calls.filter((c) => c[1].startsWith('/api/history')).length, 2, 'drawn again without asking again');
  // Closed and opened again: the tab last picked.
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  card.card.querySelector('.dgr-queue').click();
  assert.deepStrictEqual(shown(), ['dgr-list-past']);
  // The page turns the line off and has the card drawn again.
  kept.nextLine = false;
  card.redraw();
  assert.strictEqual(card.card.querySelector('.dgr-nextline'), null);
});

test('the next line: never on the compact strip, nor with nobody waiting', async () => {
  const server = api({ 'GET /api/stations/main': snapshot(null, { queue: [] }), 'GET /api/stations/main/listeners': { count: 0, nicks: [] }, 'GET /api/stations': stations });
  const card = Card.start({ request: server.request });
  await settle();
  assert.strictEqual(card.card.querySelector('.dgr-nextline'), null);
  Card.stop();
  const s2 = api({ 'GET /api/stations/main': snapshot(null, { queue: [{ id: 'q2', requestedBy: null, media: { title: 'X', durationSeconds: 9 } }] }), 'GET /api/stations/main/listeners': { count: 0, nicks: [] }, 'GET /api/stations': stations });
  const strip = Card.start({ request: s2.request, compact: true });
  await settle();
  assert.strictEqual(strip.card.querySelector('.dgr-nextline'), null);
});

test("the station's stream played by the page: its button, then the lamp, the count and the presence", async () => {
  const played = [];
  const server = api({
    'GET /api/stations/main': snapshot(ME),
    'GET /api/stations/main/listeners': { count: 0, nicks: [] },
    'GET /api/stations': { stations: [{ slug: 'main', name: 'DGG Radio', streamChannel: { platform: 'kick', id: 'dggJams' } }, { slug: 'lofi-den', name: 'Lofi Den', streamChannel: null }] },
    'GET /api/playlists*': { playlists: [], memberships: {} },
    'POST /api/stations/main/presence': { ok: true },
  });
  // A card of its own: the stations list is kept for five minutes across cards.
  const Fresh = new Function(`${src}\nreturn DggRadioCard;`)();
  onTestFinished(() => Fresh.stop());
  const card = Fresh.start({ request: server.request, playStream: { text: 'Stream', title: 'Play its stream beside', onClick: (k) => played.push(k) } });
  await settle();
  assert.strictEqual(card.stream(), 'kick/dggjams', "the station's channel, as destiny.gg spells an embed");
  const button = card.card.querySelector('.dgr-stream');
  assert(button && !button.hidden, 'offered while the stream does not play here');
  button.click();
  assert.deepStrictEqual(played, ['kick/dggjams']);
  const lamp = card.card.querySelector('.dgr-lamp');
  assert.match(lamp.textContent, /NO LINK/);
  card.streamHere(true);
  await settle();
  assert.match(lamp.textContent, /STREAM/);
  assert(lamp.classList.contains('is-live'));
  assert(button.hidden, 'not offered while it plays here');
  assert.match(card.card.querySelector('.dgr-away').textContent, /Playing on its stream here/);
  assert.deepStrictEqual(server.calls.filter((c) => c[1].endsWith('/presence')), [['POST', '/api/stations/main/presence', { listening: true }]], 'counted with the station');
  card.streamHere(true);
  await settle();
  assert.strictEqual(server.calls.filter((c) => c[1].endsWith('/presence')).length, 1, 'said once per change');
  card.streamHere(false);
  await settle();
  assert.deepStrictEqual(server.calls.filter((c) => c[1].endsWith('/presence')).at(-1), ['POST', '/api/stations/main/presence', { listening: false }]);
  assert.match(lamp.textContent, /NO LINK/);
});

test("the station's stream: nothing asked of the station signed out, and none without a channel", async () => {
  const server = api({
    'GET /api/stations/main': snapshot(null),
    'GET /api/stations/main/listeners': { count: 0, nicks: [] },
    'GET /api/stations': { stations: [{ slug: 'main', name: 'DGG Radio', streamChannel: { platform: 'nope', id: 'x' } }] },
  });
  const Fresh = new Function(`${src}\nreturn DggRadioCard;`)();
  onTestFinished(() => Fresh.stop());
  const card = Fresh.start({ request: server.request, playStream: { text: 'Stream', onClick: () => {} } });
  await settle();
  assert.strictEqual(card.stream(), null, 'a platform destiny.gg does not embed');
  assert(card.card.querySelector('.dgr-stream').hidden);
  card.streamHere(true);
  await settle();
  assert(!server.calls.some((c) => c[1].endsWith('/presence')), 'signed out: not counted by name');
  assert.match(card.card.querySelector('.dgr-lamp').textContent, /STREAM/);
});
