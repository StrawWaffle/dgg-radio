// The player card's parts that need no page: requests and polling on a fake clock, the
// station tab's messages, the display, who's listening and "Keep my spot?". The card
// itself is public/card/radio-card.js, a plain script; these run the code inside its
// wrapper on its own, so they can reach what it doesn't export.
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

const src = readFileSync(new URL('../../public/card/radio-card.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const bodyStart = src.indexOf('  "use strict";');
const bodyEnd = src.lastIndexOf('\n  return {');
assert(bodyStart > 0 && bodyEnd > bodyStart, "the card's wrapper is where these tests expect it");
const body = src.slice(bodyStart, bodyEnd);

const R = new Function(`${body}
return { RADIO_API, RADIO_EVERY, RADIO_JITTER, RADIO_MAX_WAIT, RADIO_WAKE_GAP, RADIO_SEARCHES, radioStationUrl, radioRetryAfter,
  radioAnswer, radioErrorText, radioSend, radioSearchWait, radioLink, radioPoller, radioProgress, radioStillHere, radioKeepSpot, radioMyTurn, radioOrdinal, radioTurnText, radioLimit, radioLimitText, radioLimitNote, radioTooLong,
  RADIO_ORIGIN, RADIO_WINDOW, RADIO_REMOTE_LIVE, RADIO_REMOTE_PING, RADIO_VOLUME_EVERY, radioRemoteRead, radioRemote,
  radioRemoteOpen, radioRemoteGone, radioRemoteLive, radioRemoteTake, radioRemoteSend, radioThrottle, radioRemoteOurs, radioRemoteWhy,
  RADIO_PIXELS, RADIO_FONT, RADIO_GLYPH_MISSING, RADIO_DOT, RADIO_STEP, radioPacer, radioPixelPath, radioPixelSvg,
  radioDisplayText, radioDisplayLine, radioGlyph, radioStrip, radioWindow, radioTruncate, radioLamp, radioListeners, radioListenersSummary,
  RADIO_CSS };`)();

test('the API and the station links', () => {
  assert.strictEqual(R.RADIO_API, 'https://radio-api.strawwaffle.dev');
  assert.strictEqual(R.radioStationUrl('main'), 'https://strawwaffle.dev/dgg-radio/');
  assert.strictEqual(R.radioStationUrl('lofi-den'), 'https://strawwaffle.dev/dgg-radio/s/lofi-den');
});

test("answers: success, a refusal, Zod's body, a 429 and something that isn't JSON", () => {
  const okay = R.radioAnswer(200, '{"revision":7}', '');
  assert.deepStrictEqual([okay.body.revision, okay.error, okay.wait], [7, null, 0]);
  const refused = R.radioAnswer(409, '{"error":{"code":"QUEUED_ELSEWHERE","message":"Your tracks are waiting in Lofi Den."}}', '');
  assert.deepStrictEqual(refused.error, { code: 'QUEUED_ELSEWHERE', message: 'Your tracks are waiting in Lofi Den.' });
  assert.strictEqual(R.radioErrorText(refused), 'Your tracks are waiting in Lofi Den.');
  const zod = R.radioAnswer(400, '{"success":false,"error":{"name":"ZodError","message":"[{\\"code\\":\\"invalid_type\\"}]"}}', '');
  assert.deepStrictEqual(zod.error, { code: 'HTTP_400', message: null });
  assert.strictEqual(R.radioErrorText(zod), "That didn't work.");
  const limited = R.radioAnswer(429, '{"error":{"code":"RATE_LIMITED","message":"Too many requests."}}', 'content-type: application/json\r\nRetry-After: 12\r\n');
  assert.strictEqual(limited.wait, 12000);
  assert.strictEqual(R.radioErrorText(limited), 'Too fast for DGG Radio. Try again in 12 s.');
  assert.strictEqual(R.radioAnswer(429, '', '').wait, 60000, 'no Retry-After: a minute');
  const html = R.radioAnswer(502, '<html>Bad gateway</html>', '');
  assert.deepStrictEqual([html.body, html.error.code], [null, 'HTTP_502']);
  assert.strictEqual(R.radioErrorText(html), "DGG Radio couldn't do that just now.");
  assert.strictEqual(R.radioErrorText(R.radioAnswer(401, '{"error":{"code":"AUTH_REQUIRED","message":"Sign in."}}', '')), 'Signed out of DGG Radio.');
  assert.strictEqual(R.radioErrorText(null), "Couldn't reach DGG Radio.");
  const long = R.radioAnswer(400, JSON.stringify({ error: { code: 'X', message: 'a'.repeat(300) } }), '');
  assert(long.error.message.length <= 140, 'long messages are cut short');
});

test('Retry-After: seconds, any case, capped at an hour', () => {
  assert.strictEqual(R.radioRetryAfter('retry-after: 3'), 3000);
  assert.strictEqual(R.radioRetryAfter('x-a: 1\r\nRETRY-AFTER: 9\r\n'), 9000);
  assert.strictEqual(R.radioRetryAfter('x-retry-after-ish: 9'), 0);
  assert.strictEqual(R.radioRetryAfter('retry-after: 99999'), 3600000);
  assert.strictEqual(R.radioRetryAfter(undefined), 0);
});

test("a userscript's requests: with the session cookie (anonymous false), writes as JSON", async () => {
  const sent = [];
  const xhr = (o) => { sent.push(o); setTimeout(() => o.onload({ status: 200, responseText: '{"ok":true}', responseHeaders: '' }), 0); };
  const got = await R.radioSend(xhr, 'GET', '/api/stations/main/revision');
  assert.strictEqual(got.status, 200);
  await R.radioSend(xhr, 'POST', '/api/queue/q1/vote', { value: 1 });
  await R.radioSend(xhr, 'PUT', '/api/stations/main/queue/seat');
  const [get, post, put] = sent;
  assert.strictEqual(get.url, 'https://radio-api.strawwaffle.dev/api/stations/main/revision');
  assert(sent.every((o) => o.anonymous === false), 'every request carries the cookie');
  assert.strictEqual(get.headers['content-type'], undefined);
  assert.strictEqual(get.data, undefined);
  assert.strictEqual(post.headers['content-type'], 'application/json');
  assert.strictEqual(post.data, '{"value":1}');
  assert.strictEqual(put.headers['content-type'], 'application/json', 'every write says JSON');
  assert.strictEqual(put.data, undefined);
  assert.strictEqual(await R.radioSend((o) => o.onerror(), 'GET', '/x'), null);
  assert.strictEqual(await R.radioSend((o) => o.ontimeout(), 'GET', '/x'), null);
  const limited = await R.radioSend((o) => o.onload({ status: 429, responseText: '', responseHeaders: 'retry-after: 4\r\n' }), 'GET', '/x');
  assert.strictEqual(limited.wait, 4000);
});

test('search allowance: ten a minute', () => {
  assert.strictEqual(R.RADIO_SEARCHES, 10);
  const now = 1000000;
  const nine = Array.from({ length: 9 }, (_, i) => now - 50000 + i * 1000);
  assert.strictEqual(R.radioSearchWait(nine, now), 0);
  const ten = nine.concat(now - 1000);
  assert.strictEqual(R.radioSearchWait(ten, now), 10000, 'until the oldest of the ten is a minute old');
  const old = [now - 120000, now - 90000].concat(nine);
  assert.strictEqual(R.radioSearchWait(old, now), 0, "older than a minute doesn't count");
});

test('links to add, words to search', () => {
  assert.strictEqual(R.radioLink('https://www.youtube.com/watch?v=abc'), 'https://www.youtube.com/watch?v=abc');
  assert.strictEqual(R.radioLink('  youtu.be/abc '), 'https://youtu.be/abc');
  assert.strictEqual(R.radioLink('soundcloud.com/someone/a-track'), 'https://soundcloud.com/someone/a-track');
  assert.strictEqual(R.radioLink('music.youtube.com/watch?v=x'), 'https://music.youtube.com/watch?v=x');
  assert.strictEqual(R.radioLink('lofi beats'), null);
  assert.strictEqual(R.radioLink('https://example.com/a b'), null);
});

test("progress: from the start time and length, corrected by the server's clock", () => {
  const cur = { startedAt: '2026-11-29T12:00:00.000Z', media: { durationSeconds: 200 } };
  const start = Date.parse(cur.startedAt);
  // This clock is 30 s behind the server's: 40 s here since the start is 70 s there.
  assert.deepStrictEqual(R.radioProgress(cur, 30000, start + 40000), { elapsed: 70, total: 200 });
  assert.deepStrictEqual(R.radioProgress(cur, 0, start - 5000), { elapsed: 0, total: 200 }, 'never before the start');
  assert.deepStrictEqual(R.radioProgress(cur, 0, start + 999999), { elapsed: 200, total: 200 }, 'never past the end');
  assert.strictEqual(R.radioProgress(null, 0, start), null, 'nothing on air');
  assert.strictEqual(R.radioProgress({ startedAt: null, media: { durationSeconds: 200 } }, 0, start), null, 'not started');
  assert.strictEqual(R.radioProgress({ startedAt: cur.startedAt, media: { durationSeconds: 0 } }, 0, start), null, 'no length');
  assert.strictEqual(R.radioProgress({ startedAt: 'soon', media: { durationSeconds: 9 } }, 0, start), null);
});

// ---- The poller, on a fake clock.
function clock() {
  let now = 0;
  let timers = [];
  let seq = 0;
  return {
    now: () => now,
    later: (fn, ms) => { const t = { id: ++seq, at: now + ms, fn }; timers.push(t); return t.id; },
    cancel: (id) => { timers = timers.filter((t) => t.id !== id); },
    pending: () => timers.map((t) => t.at - now),
    async run(ms) {
      const until = now + ms;
      for (;;) {
        await flush();
        timers.sort((a, b) => a.at - b.at || a.id - b.id);
        const t = timers[0];
        if (!t || t.at > until) break;
        timers.shift();
        now = t.at;
        t.fn();
      }
      now = until;
      await flush();
    },
  };
}
async function flush() { for (let i = 0; i < 10; i++) await Promise.resolve(); }

/** A poller on the fake clock, against a station whose revision is [server.revision]. */
function rig(opts = {}) {
  const c = clock();
  const server = { revision: 5, visible: true, eager: false, asked: [], snapshots: 0, troubles: [], answers: [] };
  const answer = (kind) => {
    server.asked.push({ kind, at: c.now() });
    const forced = server.answers.shift();
    if (forced !== undefined) return Promise.resolve(forced);
    return Promise.resolve({ status: 200, body: { revision: server.revision }, error: null, wait: 0 });
  };
  const p = R.radioPoller({
    revision: () => answer('revision'),
    snapshot: () => answer('snapshot'),
    visible: () => server.visible,
    eager: () => server.eager,
    onSnapshot: () => { server.snapshots++; },
    onTrouble: (a) => { server.troubles.push(a); },
    now: c.now, later: c.later, cancel: c.cancel,
    every: opts.every || (() => R.RADIO_EVERY + Math.random() * R.RADIO_JITTER),
  });
  const kinds = (from) => server.asked.filter((a) => a.at >= (from || 0)).map((a) => a.kind);
  return { c, server, p, kinds };
}

test('polls the revision every 15 to 20 s, and the station only when it moves', async () => {
  const { c, server, p, kinds } = rig();
  assert(R.RADIO_EVERY === 15000 && R.RADIO_EVERY + R.RADIO_JITTER === 20000);
  p.start();
  await c.run(0);
  assert.deepStrictEqual(kinds(), ['snapshot'], 'the station first');
  const gaps = [];
  for (let i = 0; i < 20; i++) {
    const before = c.pending();
    assert.strictEqual(before.length, 1, 'one step waits');
    gaps.push(before[0]);
    await c.run(before[0]);
  }
  assert(gaps.every((g) => g >= 15000 && g <= 20000), '15 to 20 s apart: ' + gaps.join());
  assert.strictEqual(kinds().filter((k) => k === 'snapshot').length, 1, 'no more snapshots while the revision stays');
  const t = c.now();
  server.revision = 6;
  await c.run(20000);
  assert.deepStrictEqual(kinds(t + 1), ['revision', 'snapshot']);
  await c.run(40000);
  assert.strictEqual(kinds(t + 1).filter((k) => k === 'snapshot').length, 1, 'one snapshot per change');
  assert.strictEqual(server.snapshots, 2);
});

test('hidden: stops asking; shown again: asks at once, but not twice in five seconds', async () => {
  const { c, server, p, kinds } = rig({ every: () => 15000 });
  p.start();
  await c.run(15000);
  server.visible = false;
  const t = c.now();
  await c.run(120000);
  assert.deepStrictEqual(kinds(t + 1), [], 'nothing while hidden');
  assert.deepStrictEqual(c.pending(), [], 'no timer left running');
  server.visible = true;
  p.wake();
  await c.run(0);
  assert.deepStrictEqual(kinds(t + 1), ['revision'], 'at once');
  p.wake();
  await c.run(0);
  assert.strictEqual(kinds(t + 1).length, 1, 'a second wake straight after waits');
  assert.deepStrictEqual(c.pending(), [R.RADIO_WAKE_GAP]);
  await c.run(R.RADIO_WAKE_GAP);
  assert.strictEqual(kinds(t + 1).length, 2);
});

test('a 429 waits as long as Retry-After says; errors back off, doubling, then reset', async () => {
  const { c, server, p, kinds } = rig({ every: () => 15000 });
  p.start();
  await c.run(0);
  server.answers.push({ status: 429, body: null, error: { code: 'RATE_LIMITED', message: null }, wait: 90000 });
  await c.run(15000);
  assert.deepStrictEqual(c.pending(), [90000], 'Retry-After: 90 s');
  p.wake();
  p.refresh();
  await c.run(89000);
  assert.strictEqual(server.asked.filter((a) => a.at > 15000).length, 0, 'nothing sooner, wake and refresh included');
  await c.run(1000);
  assert.deepStrictEqual(kinds(15001), ['snapshot'], 'then the refresh asked for');
  // Errors: 30 s, 60 s, 120 s, 240 s, then at most five minutes.
  for (let i = 0; i < 6; i++) server.answers.push(null);
  const waits = [];
  await c.run(15000);
  for (let i = 0; i < 6; i++) { waits.push(c.pending()[0]); await c.run(c.pending()[0]); }
  assert.deepStrictEqual(waits, [30000, 60000, 120000, 240000, R.RADIO_MAX_WAIT, R.RADIO_MAX_WAIT]);
  assert.deepStrictEqual(c.pending(), [15000], 'an answer: back to the usual step');
  assert.strictEqual(server.troubles.length, 7);
});

test('refresh: the station at once, or straight after the step under way', async () => {
  const { c, server, p, kinds } = rig({ every: () => 15000 });
  p.start();
  await c.run(0);
  await c.run(3000);
  p.refresh();
  await c.run(0);
  assert.deepStrictEqual(kinds(1), ['snapshot']);
  assert.deepStrictEqual(c.pending(), [15000], 'then the usual step');
  // A refresh while a step is out: the snapshot follows as soon as it's back.
  let release;
  server.answers.push(new Promise((r) => { release = r; }).then(() => ({ status: 200, body: { revision: 5 }, error: null, wait: 0 })));
  await c.run(15000);
  p.refresh();
  release();
  await c.run(0);
  assert.deepStrictEqual(kinds(c.now()), ['revision', 'snapshot'], 'the snapshot straight after the revision, at the same moment');
});

test('eager (after the sign-in link): the station every step; stop: nothing more', async () => {
  const { c, server, p, kinds } = rig({ every: () => 15000 });
  server.eager = true;
  p.start();
  await c.run(45000);
  assert.deepStrictEqual(kinds(), ['snapshot', 'snapshot', 'snapshot', 'snapshot']);
  server.eager = false;
  await c.run(15000);
  assert.deepStrictEqual(kinds().slice(-1), ['revision']);
  p.stop();
  const n = server.asked.length;
  await c.run(600000);
  assert.strictEqual(server.asked.length, n);
  assert.deepStrictEqual(c.pending(), []);
});

test("the revision's body goes to onRevision, which carries who's listening", async () => {
  const c = clock();
  const seen = [];
  const p = R.radioPoller({
    revision: () => Promise.resolve({ status: 200, body: { revision: 5, listeners: { count: 2, tag: 'ab12cd34' } }, error: null, wait: 0 }),
    snapshot: () => Promise.resolve({ status: 200, body: { revision: 5 }, error: null, wait: 0 }),
    visible: () => true, eager: () => false, onSnapshot: () => {}, onTrouble: () => {},
    onRevision: (b) => seen.push(b.listeners),
    now: c.now, later: c.later, cancel: c.cancel, every: () => 15000,
  });
  p.start();
  await c.run(15000);
  assert.deepStrictEqual(seen, [{ count: 2, tag: 'ab12cd34' }]);
  p.stop();
});

// ---- The station's tab, controlled by postMessage
const SITE = 'https://strawwaffle.dev';
const goodState = () => ({ type: 'dgg-radio:state', version: 1, state: 'playing', station: { slug: 'main', name: 'DGG Radio' },
  track: { title: 'Song', artist: 'Band', provider: 'youtube', mine: true }, volume: 0.4, muted: false, snoozed: false, canSkip: true, error: null });
function tab() { const sent = []; return { closed: false, sent, postMessage(m, o) { sent.push([m, o]); } }; }

test("remote: the station's own site and tab name; a minute to stay connected, asked every 20 s", () => {
  assert.strictEqual(R.RADIO_ORIGIN, 'https://strawwaffle.dev');
  assert.strictEqual(R.RADIO_WINDOW, 'dgg-radio');
  assert.strictEqual(R.RADIO_REMOTE_LIVE, 60000);
  assert(R.RADIO_REMOTE_PING < R.RADIO_REMOTE_LIVE / 2, 'two asks fit in the minute');
  assert.strictEqual(R.RADIO_VOLUME_EVERY, 100);
});

test("remote: reads a state, a hello and a skip result from the station's site", () => {
  assert.deepStrictEqual(R.radioRemoteRead(goodState(), SITE), { type: 'state', state: 'playing', station: { slug: 'main', name: 'DGG Radio' },
    track: { title: 'Song', artist: 'Band', provider: 'youtube', mine: true }, volume: 0.4, muted: false, snoozed: false, canSkip: true, error: null });
  assert.deepStrictEqual(R.radioRemoteRead(Object.assign(goodState(), { state: 'idle', track: null, station: null }), SITE).track, null);
  assert.strictEqual(R.radioRemoteRead(Object.assign(goodState(), { state: 'error', error: "Can't play." }), SITE).error, "Can't play.");
  assert.deepStrictEqual(R.radioRemoteRead({ type: 'dgg-radio:hello', version: 1 }, SITE), { type: 'hello' });
  assert.deepStrictEqual(R.radioRemoteRead({ type: 'dgg-radio:skip-result', version: 1, ok: true, error: null }, SITE), { type: 'skip', ok: true, error: null });
  assert.deepStrictEqual(R.radioRemoteRead({ type: 'dgg-radio:skip-result', version: 1, ok: false, error: 'Not yours.' }, SITE), { type: 'skip', ok: false, error: 'Not yours.' });
  assert.strictEqual(R.radioRemoteRead({ type: 'dgg-radio:skip-result', version: 1, ok: false, error: null }, SITE).error, "The skip didn't work.");
  const long = R.radioRemoteRead(Object.assign(goodState(), { track: { title: 't'.repeat(1000), artist: '', provider: 'soundcloud', mine: false } }), SITE);
  assert.strictEqual(long.track.title.length, 300, 'long titles are cut short');
});

test('remote: ignores other sites, other versions and anything malformed', () => {
  const bad = (change, origin) => R.radioRemoteRead(Object.assign(goodState(), change), origin || SITE);
  assert.strictEqual(bad({}, 'https://www.destiny.gg'), null);
  assert.strictEqual(bad({}, 'https://evil.example'), null);
  assert.strictEqual(bad({}, 'http://strawwaffle.dev'), null);
  assert.strictEqual(bad({}, 'https://strawwaffle.dev.evil.example'), null);
  assert.strictEqual(bad({ version: 2 }), null);
  assert.strictEqual(bad({ version: '1' }), null);
  assert.strictEqual(bad({ type: 'dgg-radio:ready' }), null);
  assert.strictEqual(bad({ state: 'dancing' }), null);
  assert.strictEqual(bad({ volume: 1.5 }), null);
  assert.strictEqual(bad({ volume: NaN }), null);
  assert.strictEqual(bad({ volume: '0.4' }), null);
  assert.strictEqual(bad({ muted: 0 }), null);
  assert.strictEqual(bad({ snoozed: undefined }), null);
  assert.strictEqual(bad({ canSkip: 'yes' }), null);
  assert.strictEqual(bad({ error: 5 }), null);
  assert.strictEqual(bad({ track: { title: 'x', artist: 'y', provider: 'vimeo', mine: false } }), null);
  assert.strictEqual(bad({ track: { title: 'x', artist: 'y', provider: 'youtube' } }), null);
  assert.strictEqual(bad({ track: 'Song' }), null);
  assert.strictEqual(bad({ station: { slug: 1, name: 'x' } }), null);
  assert.strictEqual(R.radioRemoteRead(null, SITE), null);
  assert.strictEqual(R.radioRemoteRead('dgg-radio:hello', SITE), null);
  assert.strictEqual(R.radioRemoteRead({ type: 'dgg-radio:hello' }, SITE), null);
  assert.strictEqual(R.radioRemoteRead({ type: 'dgg-radio:skip-result', version: 1, ok: 'true' }, SITE), null);
});

test("remote: only the tab the card opened counts, and it's live for a minute after it last spoke", () => {
  const rem = R.radioRemote(), mine = tab(), other = tab();
  R.radioRemoteOpen(rem, mine);
  assert.strictEqual(R.radioRemoteLive(rem, 1000), false, 'opened but silent: not yet');
  const state = R.radioRemoteRead(goodState(), SITE);
  assert.strictEqual(R.radioRemoteTake(rem, other, state, 1000), null, "another window's state");
  assert.strictEqual(R.radioRemoteTake(rem, mine, R.radioRemoteRead({ type: 'dgg-radio:hello', version: 1 }, SITE), 1000), 'hello');
  assert.strictEqual(R.radioRemoteLive(rem, 1000), true);
  assert.strictEqual(R.radioRemoteTake(rem, mine, state, 5000), 'state');
  assert.strictEqual(rem.state, state);
  assert.strictEqual(R.radioRemoteLive(rem, 5000 + 59999), true);
  assert.strictEqual(R.radioRemoteLive(rem, 5000 + 60000), false, 'a minute without a word');
  assert.strictEqual(R.radioRemoteTake(rem, mine, null, 9000), null, "a message that didn't read");
  R.radioRemoteTake(rem, mine, state, 70000);
  mine.closed = true;
  assert.strictEqual(R.radioRemoteLive(rem, 70000), false, 'a closed tab');
  assert.strictEqual(R.radioRemoteGone(rem), true);
});

test('remote: a hello takes the tab back after this page reloaded, but never steals a live one', () => {
  const rem = R.radioRemote(), radioTab = tab(), second = tab();
  const hello = R.radioRemoteRead({ type: 'dgg-radio:hello', version: 1 }, SITE);
  const state = R.radioRemoteRead(goodState(), SITE);
  assert.strictEqual(R.radioRemoteTake(rem, radioTab, state, 1000), null, "a state alone doesn't adopt a tab");
  assert.strictEqual(R.radioRemoteTake(rem, radioTab, hello, 1000), 'hello');
  assert.strictEqual(rem.handle, radioTab);
  assert.strictEqual(R.radioRemoteTake(rem, second, hello, 2000), null, 'a second tab while the first is live');
  assert.strictEqual(rem.handle, radioTab);
  assert.strictEqual(R.radioRemoteTake(rem, second, hello, 1000 + 60000), 'hello', 'the first went quiet');
  assert.strictEqual(rem.handle, second);
  assert.strictEqual(rem.state, null, "a new tab's state is unknown until it says");
  assert.strictEqual(R.radioRemoteTake(rem, null, hello, 70000), null, 'no source');
});

test("remote: commands go to the tab, addressed to the station's site only", () => {
  const rem = R.radioRemote(), radioTab = tab();
  assert.strictEqual(R.radioRemoteSend(rem, 'play'), false, 'no tab yet');
  R.radioRemoteOpen(rem, radioTab);
  assert.strictEqual(R.radioRemoteSend(rem, 'play'), true);
  R.radioRemoteSend(rem, 'set-volume', { volume: 0.25 });
  R.radioRemoteSend(rem, 'get-state');
  assert.deepStrictEqual(radioTab.sent, [
    [{ type: 'dgg-radio:play', version: 1 }, SITE],
    [{ type: 'dgg-radio:set-volume', version: 1, volume: 0.25 }, SITE],
    [{ type: 'dgg-radio:get-state', version: 1 }, SITE],
  ]);
  radioTab.closed = true;
  assert.strictEqual(R.radioRemoteSend(rem, 'pause'), false, 'a closed tab');
  const throwing = R.radioRemote();
  R.radioRemoteOpen(throwing, { closed: false, postMessage() { throw new Error('gone'); } });
  assert.strictEqual(R.radioRemoteSend(throwing, 'pause'), false);
  assert(!/postMessage\([^)]*"\*"\)/.test(src), 'never posts to any origin');
});

test("remote: the slider's volume goes at most ten times a second, and the last value always goes", () => {
  let now = 0;
  const timers = [];
  const sent = [];
  const send = R.radioThrottle((v) => sent.push([now, v]), 100, () => now,
    (fn, ms) => { const t = { at: now + ms, fn }; timers.push(t); return t; }, () => {});
  const advance = (ms) => {
    const until = now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const t = timers[0];
      if (!t || t.at > until) break;
      timers.shift(); now = t.at; t.fn();
    }
    now = until;
  };
  // A drag: a value every 16 ms for half a second.
  for (let i = 0; i <= 30; i++) { send(i / 100); advance(16); }
  advance(500);
  assert.deepStrictEqual(sent[0], [0, 0], 'the first at once');
  assert.strictEqual(sent.at(-1)[1], 0.3, 'the last value');
  assert(sent.length <= 7 && sent.length >= 5, 'about ten a second: ' + sent.length);
  for (let i = 1; i < sent.length; i++) assert(sent[i][0] - sent[i - 1][0] >= 100, 'at least 100 ms apart');
  advance(1000);
  send(0.9);
  assert.deepStrictEqual(sent.at(-1), [now, 0.9], 'after a pause, at once again');
});

test('remote: says why a message was turned away, and leaves other messages alone', () => {
  assert.strictEqual(R.radioRemoteOurs({ event: 'infoDelivery' }, 'https://www.youtube.com'), false, "a player's own messages");
  assert.strictEqual(R.radioRemoteOurs('x', 'https://www.destiny.gg'), false);
  assert.strictEqual(R.radioRemoteOurs({ type: 'dgg-radio:state' }, 'https://evil.example'), true, 'a DGG Radio type from anywhere');
  assert.strictEqual(R.radioRemoteOurs('anything', SITE), true, "anything from the station's site");
  assert.strictEqual(R.radioRemoteWhy(goodState(), SITE), null);
  assert.strictEqual(R.radioRemoteWhy({ type: 'dgg-radio:hello', version: 1 }, SITE), null);
  assert.strictEqual(R.radioRemoteWhy(goodState(), 'https://evil.example'), 'from another site');
  assert.strictEqual(R.radioRemoteWhy({ event: 'x' }, SITE), 'not a DGG Radio message');
  assert.strictEqual(R.radioRemoteWhy(Object.assign(goodState(), { version: 2 }), SITE), 'another version');
  assert.strictEqual(R.radioRemoteWhy(Object.assign(goodState(), { volume: 7 }), SITE), 'unknown or malformed');
  assert.strictEqual(R.radioRemoteWhy({ type: 'dgg-radio:nope', version: 1 }, SITE), 'unknown or malformed');
});

test('remote: the card logs its connection, types and origins only', () => {
  const ui = src.slice(src.indexOf('  // ---- the station\'s tab\n'), src.indexOf('  // ---- end of the station\'s tab\n'));
  for (const line of ['open: new tab', 'open: found the tab by name', 'open: blocked by the browser', 'heard hello', 'heard state: ', 'the tab was closed', 'rejected '])
    assert(ui.includes(line), 'logs ' + line);
  const calls = ui.match(/\blog\([^;]*\);/g) || [];
  assert(calls.length >= 8, 'radio lines: ' + calls.length);
  for (const c of calls) assert(!/e\.data\b|\.title|\.artist|\.track|nick|token/.test(c), 'no message contents in ' + c);
  assert(/logLines\(\)\.slice\(-30\)/.test(ui), 'the lamp shows the last 30 lines');
});

// ---- The look
test("pixel icons: whole grids of lit squares, crisp, in the text's colour", () => {
  const want = ['up', 'upFull', 'down', 'downFull', 'heart', 'heartFull', 'chevron', 'play', 'pause', 'silent', 'minus', 'queue', 'tower', 'open', 'plus', 'x', 'grip', 'listeners'];
  for (const name of want) {
    const rows = R.RADIO_PIXELS[name];
    assert(rows, 'icon ' + name);
    assert.strictEqual(rows.length, 12, name + ' is 12 rows');
    assert(rows.every((r) => r.length === 12 && /^[.#]+$/.test(r)), name + ' is 12 wide, lit or not');
    assert(rows.some((r) => r.includes('#')), name + ' draws something');
  }
  assert(R.RADIO_PIXELS.tower16.length === 16 && R.RADIO_PIXELS.tower16.every((r) => r.length === 16), 'a 16x16 tower');
  assert(R.RADIO_PIXELS.tower10.length === 10 && R.RADIO_PIXELS.tower10.every((r) => r.length === 10), 'a 10x10 tower, shown at 20 px');
  // The thumbs down is the thumbs up turned half way round.
  assert.deepStrictEqual(R.RADIO_PIXELS.down, R.RADIO_PIXELS.up.slice().reverse().map((r) => r.split('').reverse().join('')));
  // Filled versions cover their outlines.
  for (const [a, b] of [['up', 'upFull'], ['heart', 'heartFull']]) {
    R.RADIO_PIXELS[a].forEach((row, y) => [...row].forEach((ch, x) => { if (ch === '#') assert.strictEqual(R.RADIO_PIXELS[b][y][x], '#', b + ' covers ' + a + ' at ' + x + ',' + y); }));
  }
  assert.strictEqual(R.radioPixelPath(['.##.', '#..#']), 'M1 0h2v1h-2zM0 1h1v1h-1zM3 1h1v1h-1z', 'a run is one rectangle');
  const svg = R.radioPixelSvg(R.RADIO_PIXELS.tower);
  assert(/viewBox="0 0 12 12"/.test(svg) && /shape-rendering="crispEdges"/.test(svg) && /fill="currentColor"/.test(svg));
  assert(!/stroke|gradient|filter/.test(svg), 'flat: no strokes, gradients or filters');
  // Shown only at whole multiples of the grid.
  const sizes = R.RADIO_CSS.match(/\.dgr svg\{[^}]*\}/g) || [];
  assert.strictEqual(sizes.length, 1);
  for (const m of sizes[0].match(/(?:width|height):(\d+)px/g)) assert.strictEqual(+m.match(/\d+/)[0], 12, 'whole-grid size: ' + sizes[0]);
});

test('display font: 5x7 capitals, digits and punctuation; accents dropped; a box for anything else', () => {
  for (const [ch, g] of Object.entries(R.RADIO_FONT)) assert(/^[01]{35}$/.test(g), 'glyph ' + ch);
  for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,!?:;\'"()[]{}<>&/\\+=_#@%*$~|^`-·') assert(R.RADIO_FONT[ch], 'has ' + JSON.stringify(ch));
  assert.strictEqual(R.radioDisplayText('Beyoncé – Halo…'), 'BEYONCE - HALO...');
  assert.strictEqual(R.radioDisplayText('Straße  ‘x’'), "STRASSE 'X'");
  assert.strictEqual(R.radioGlyph('漢'), R.RADIO_GLYPH_MISSING);
  assert.notStrictEqual(R.radioGlyph('O'), R.RADIO_GLYPH_MISSING);
});

test("display strip: five columns and a gap per letter, going round only when it's wider than the display", () => {
  const strip = R.radioStrip('I-');
  assert.strictEqual(strip.length, 12);
  assert.deepStrictEqual(strip.slice(0, 6), [0, 0b1000001, 0b1111111, 0b1000001, 0, 0], 'an I, top row first');
  assert.deepStrictEqual(strip.slice(6), [8, 8, 8, 8, 8, 0], 'a dash across the middle row');
  assert.deepStrictEqual(R.radioWindow([1, 2, 3], 5, 0), [1, 2, 3, 0, 0], 'fits: dark after it');
  assert.deepStrictEqual(R.radioWindow([1, 2, 3, 4, 5, 6], 4, 4), [5, 6, 1, 2], 'wider: comes round');
  assert.strictEqual(R.radioTruncate('Short', 40), 'SHORT');
  assert.strictEqual(R.radioTruncate('A much longer title', 47), 'A MUCH..', 'eight letters fit: six and two dots');
  assert(R.RADIO_DOT >= 2 && R.RADIO_STEP >= 60, 'a dot pitch and a calm scroll');
});

test('the display says silent until the next track in place of the title, and the title again after', () => {
  const playing = { state: 'playing', snoozed: false }, silent = { state: 'playing', snoozed: true };
  assert.strictEqual(R.radioDisplayLine('SNOWFALL · PAPER LANTERNS', true, silent), 'Silent until next track');
  assert.strictEqual(R.radioDisplayLine('SNOWFALL · PAPER LANTERNS', true, playing), 'SNOWFALL · PAPER LANTERNS');
  assert.strictEqual(R.radioDisplayLine('SNOWFALL', false, silent), 'SNOWFALL', 'no live tab: the title');
  assert.strictEqual(R.radioDisplayLine(null, true, silent), null, "nothing on air: the card's own line");
});

test("the lamp: green while the tab plays, amber while it's linked but gone quiet, grey with no tab", () => {
  assert.strictEqual(R.radioLamp(true, { state: 'playing', snoozed: false }), 'live');
  assert.strictEqual(R.radioLamp(true, { state: 'playing', snoozed: true }), 'live', 'silent until the next track is still linked and playing');
  assert.strictEqual(R.radioLamp(true, { state: 'paused', snoozed: false }), 'quiet');
  assert.strictEqual(R.radioLamp(true, { state: 'error', snoozed: false }), 'quiet');
  assert.strictEqual(R.radioLamp(false, { state: 'playing', snoozed: false }), 'off');
  assert.strictEqual(R.radioLamp(true, null), 'off');
});

test('display: scrolls only while the card and the page show, again after being shown, and stands still when the line fits', () => {
  const fnStart = src.indexOf('  function radioDisplay(canvas, box, r) {');
  const fnEnd = src.indexOf("  /** The card, drawn again from what's known");
  const ui = src.slice(fnStart, fnEnd);
  assert(/prefers-reduced-motion: reduce/.test(ui), 'asks for reduced motion');
  assert(/radioTruncate\(d\.text, d\.cols\)/.test(ui), 'cut short instead of scrolling');
  const timers = new Map();
  let next = 1, shown = true, now = 0;
  const make = new Function('visible', `${body}
opts = { guard: function (w, f) { return f; }, visible: visible };
return function (c, b, r) { radio = r; return radioDisplay(c, b, r); };`)(() => shown);
  const canvas = { width: 0, height: 0, style: {}, getContext: () => null, parentNode: { parentNode: {} } };
  const r = {
    card: { hidden: false },
    win: {
      matchMedia: () => ({ matches: false }),
      devicePixelRatio: 2,
      requestAnimationFrame: (f) => { const id = next++; timers.set(id, f); return id; },
      cancelAnimationFrame: (id) => timers.delete(id),
    },
  };
  const d = make(canvas, { clientWidth: 300 }, r);
  // One screen frame: the waiting callback runs and asks for the next.
  const tick = () => {
    now += 1000 / 60;
    const waiting = [...timers.entries()];
    timers.clear();
    waiting.forEach(([, f]) => f(now));
  };
  d.resize();
  d.set("A title much too long to fit on the card's display at once");
  assert.strictEqual(timers.size, 1, 'scrolls');
  for (let i = 0; i < 60; i++) tick();
  assert.strictEqual(timers.size, 1, 'one frame waiting at a time');
  assert(d.off >= 10 && d.off <= 12, `about one column per ${R.RADIO_STEP} ms: ${d.off} in a second`);
  // Hidden by the page: the next step finds the card hidden and stops.
  r.card.hidden = true;
  tick();
  assert.strictEqual(timers.size, 0, 'stops while hidden');
  // Shown again: the card's handle runs resize (same width) and wake.
  r.card.hidden = false;
  d.resize();
  assert.strictEqual(timers.size, 1, 'resize at the same width starts it again');
  // The page hidden, then shown: the visibility handler wakes it.
  shown = false;
  tick();
  assert.strictEqual(timers.size, 0, 'stops while the page is hidden');
  shown = true;
  d.wake();
  assert.strictEqual(timers.size, 1, 'the page shown again');
  assert(/on\(d, "visibilitychange", function \(\) \{ r\.poller\.wake\(\); radioTick\(\); r\.display\.wake\(\); \}\)/.test(src), 'the visibility handler wakes the display');
  // A line that fits stands still.
  d.set('Short');
  assert.strictEqual(timers.size, 0, "a line that fits doesn't scroll");
});

test('display pace: each column shows for the same whole number of frames, at any refresh rate', () => {
  /** Frame numbers on which [pacer] steps, over [count] frames [ms] apart, after [warm] frames to learn the rate. */
  const steps = (ms, count, warm = 200, jitter = () => 0) => {
    const pacer = R.radioPacer();
    let now = 1000;
    for (let i = 0; i < warm; i++) pacer.frame((now += ms));
    const at = [];
    for (let i = 0; i < count; i++) if (pacer.frame((now += ms + jitter(i)))) at.push(i);
    return at.slice(1).map((frame, i) => frame - at[i]);
  };
  const gaps = (list) => [...new Set(list)];
  assert.deepStrictEqual(gaps(steps(1000 / 60, 120)), [5], '60 Hz: every 5 frames, never 5 then 6');
  assert.deepStrictEqual(gaps(steps(1000 / 144, 300)), [13], '144 Hz: every 13 frames');
  assert.deepStrictEqual(gaps(steps(1000 / 120, 240)), [11], '120 Hz: every 11 frames');
  // Frame times wobble a little; the steps don't.
  assert.deepStrictEqual(gaps(steps(1000 / 60, 120, 200, (i) => (i % 2 ? 1.5 : -1.5))), [5], 'steady with jittery frames');
  // A stall (a busy page) steps once after it, then keeps the rhythm, rather than racing.
  const pacer = R.radioPacer();
  let now = 1000;
  for (let i = 0; i < 200; i++) pacer.frame((now += 1000 / 60));
  assert.strictEqual(pacer.frame((now += 500)), true, 'steps after a stall');
  assert.strictEqual(pacer.frame((now += 1000 / 60)), false, 'and not again straight away');
});

// ---- Who's listening
test('who is listening: names checked, a set of all in lower case, the stream watchers told apart', () => {
  const names = R.radioListeners({ count: 2, nicks: ['MoonPie', 'Kettle'] });
  assert.deepStrictEqual(names.names, ['MoonPie', 'Kettle']);
  assert(names.set.has('kettle') && names.set.has('moonpie'));
  assert.strictEqual(R.radioListeners({ nicks: 'x' }), null);
  assert.deepStrictEqual(R.radioListeners({ nicks: ['a', 3, '', 'b'.repeat(65), 'c'] }).names, ['a', 'c'], 'names only');
  const both = R.radioListeners({ count: 3, nicks: ['MoonPie'], watching: ['Zebra', 7, 'Acorn'] });
  assert.deepStrictEqual(both.names, ['MoonPie', 'Zebra', 'Acorn']);
  assert(both.set.has('zebra') && both.set.has('moonpie'));
  assert(both.watching.has('acorn') && !both.watching.has('moonpie'));
  assert.strictEqual(both.count, 3, "the API's count");
});

test('the count: each person once, the site and the stream apart, everything in the tooltip', () => {
  const l = R.radioListeners({ count: 7, site: 5, stream: 2, nicks: ['MoonPie', 'Kettle'], watching: ['Acorn', 'Zebra', 'Pine'] });
  assert.deepStrictEqual([l.count, l.site, l.stream], [7, 5, 2]);
  assert.strictEqual(R.radioListenersSummary(l, 'DGG Radio'), [
    '7 with DGG Radio',
    '5 on the site: MoonPie and Kettle, and 3 not named (signed out, paused, or not shown as listening)',
    '2 watching its stream in destiny.gg chat: Acorn, Zebra and Pine (1 of them also on the site, counted once)',
  ].join('\n'));
  const old = R.radioListeners({ nicks: ['MoonPie'], watching: ['Acorn'] });
  assert.deepStrictEqual([old.count, old.site, old.stream], [2, 1, 1], 'without the counts, the names');
  assert.strictEqual(R.radioListenersSummary(R.radioListeners({ count: 1, site: 1, stream: 0, nicks: [], watching: [] }), 'X'),
    '1 with X\n1 on the site: 1 not named (signed out, paused, or not shown as listening)\nNobody watching its stream in destiny.gg chat');
});

// ---- Keep my spot
test("Keep my spot: open with the seconds left by the server's clock, then passed over, only in the listener's own snapshot", () => {
  const now = Date.parse('2026-11-30T20:00:00Z');
  const me = { id: 'u1', username: 'Kettle' };
  const snap = (expiresAt) => ({ me, stillHere: expiresAt === null ? null : { expiresAt } });
  const open = R.radioStillHere(snap('2026-11-30T20:01:35Z'), 0, now);
  assert.deepStrictEqual([open.open, open.seconds], [true, 95]);
  assert.strictEqual(open.text, "It's almost your turn. Want to keep your spot?");
  // The server is 5 s ahead of this computer: 5 s fewer.
  assert.strictEqual(R.radioStillHere(snap('2026-11-30T20:01:35Z'), 5000, now).seconds, 90);
  const passed = R.radioStillHere(snap('2026-11-30T19:59:59Z'), 0, now);
  assert.deepStrictEqual([passed.open, passed.seconds], [false, 0]);
  assert.strictEqual(passed.text, 'You seemed away, so your turn is being passed over. Want to keep your spot?');
  assert.strictEqual(R.radioStillHere(snap(null), 0, now), null);
  assert.strictEqual(R.radioStillHere({ me: null, stillHere: { expiresAt: '2026-11-30T20:01:35Z' } }, 0, now), null, 'signed out: nothing');
  assert.strictEqual(R.radioStillHere(snap('soon'), 0, now), null);
  assert.strictEqual(R.radioStillHere(null, 0, now), null);
});

test("Keep my spot: answered with a POST through the card's writes", async () => {
  const calls = [];
  await R.radioKeepSpot((method, path, b) => { calls.push([method, path, b]); return Promise.resolve(null); }, 'lofi den');
  assert.deepStrictEqual(calls, [['POST', '/api/stations/lofi%20den/queue/still-here', undefined]]);
  const render = src.slice(src.indexOf('  function renderRadio() {'), src.indexOf("  // ---- the station's tab"));
  assert(/radioKeepSpot\(radioWrite, radio\.slug\)/.test(render), 'answered through radioWrite, which asks the station again');
  assert(/text: "KEEP MY SPOT"/.test(render) && /"dgr-still", role: "status"/.test(render), 'the prompt and its button');
  assert(!/still[\s\S]{0,200}(new Audio|\.play\(\)|AudioContext)/.test(render), 'no sound');
});

// ---- Pinned versions
// Glorp's userscript pins a card by its address and SHA-256, so a file under
// public/card/v/ is the card at the commit it's named after, byte for byte, for good.
test("the station's length limit: refused over it, waiting over a busy queue's lower one", () => {
  assert.strictEqual(R.radioLimit(null), null);
  assert.strictEqual(R.radioLimit({}), null);
  assert.strictEqual(R.radioLimitNote(null, 9999), null);
  const plain = R.radioLimit({ settings: { maxDurationSeconds: 480 }, durationLimit: { seconds: 480, people: 5 } });
  assert.strictEqual(R.radioLimitText(plain), 'Tracks can be up to 8:00 long.');
  assert.strictEqual(R.radioLimitNote(plain, 480), null);
  assert.strictEqual(R.radioLimitNote(plain, 481), 'over the 8:00 limit');
  assert(R.radioTooLong(plain, 481) && !R.radioTooLong(plain, 480));
  const busy = R.radioLimit({ settings: { maxDurationSeconds: 600 }, durationLimit: { seconds: 300, people: 2 } });
  assert.match(R.radioLimitText(busy), /^Tracks can be up to 10:00 long\. With 2 in the queue it's 5:00 for now;/);
  assert.strictEqual(R.radioLimitNote(busy, 301), 'over 5:00 for now, waits');
  assert(!R.radioTooLong(busy, 600), 'a waiting track can still be queued');
});

test('every pinned card version is the card at the commit it is named after', () => {
  const dir = new URL('../../public/card/v/', import.meta.url);
  const files = readdirSync(dir);
  assert(files.length > 0, 'at least the version Glorp pins');
  for (const file of files) {
    const m = /^([0-9a-f]{40})\.js$/.exec(file);
    assert(m, `${file}: named <full commit>.js`);
    let card;
    try {
      card = execFileSync('git', ['show', `${m[1]}:public/card/radio-card.js`], { cwd: fileURLToPath(new URL('../..', import.meta.url)) });
    } catch {
      console.log(`    (no commit ${m[1]} in this checkout: ${file} isn't compared)`);
      continue;
    }
    assert(readFileSync(new URL(file, dir)).equals(card), `${file} is that commit's public/card/radio-card.js`);
  }
});

test("your turn: your place in the room's queue and about how long, leaving out those passed over", () => {
  const T = Date.parse('2026-12-09T12:00:00Z');
  const me = { id: 'u-me', username: 'Kettle' };
  const row = (id, sec, away) => ({ id: `q-${id}`, away: !!away, requestedBy: { id, username: id }, media: { title: id, durationSeconds: sec } });
  const snap = (extra) => Object.assign({
    me, inQueue: true, onAir: true,
    current: { startedAt: new Date(T - 60000).toISOString(), requestedBy: { id: 'u-dj' }, media: { durationSeconds: 180 } },
    queue: [row('a', 240), row('b', 300, true), row('u-me', 200), row('u-dj', 100)],
  }, extra);
  // 120 s left of the track on air, then a's 240; b is passed over.
  assert.deepStrictEqual(R.radioMyTurn(snap(), 0, T), { playing: false, place: 2, seconds: 360 });
  assert.strictEqual(R.radioTurnText(R.radioMyTurn(snap(), 0, T)), "You're 2nd, in about 6 min");
  // The server's clock 30 s ahead: 30 s less to wait.
  assert.strictEqual(R.radioMyTurn(snap(), 30000, T).seconds, 330);
  assert.strictEqual(R.radioTurnText(R.radioMyTurn(snap({ queue: [row('u-me', 200)] }), 0, T)), "You're next, in about 2 min");
  assert.strictEqual(R.radioTurnText(R.radioMyTurn(snap({ queue: [row('u-me', 200)] }), 0, T + 70000)), "You're next, any moment");
  assert.strictEqual(R.radioTurnText(R.radioMyTurn(snap({ queue: [row('a', 4000), row('u-me', 1)] }), 0, T)), "You're 2nd, in about 1 h 9 min");
  // A length not known: the place, without a time.
  assert.strictEqual(R.radioTurnText(R.radioMyTurn(snap({ queue: [row('a', 0), row('u-me', 1)] }), 0, T)), "You're 2nd");
  assert.deepStrictEqual(R.radioMyTurn(snap({ current: { requestedBy: { id: 'u-me' }, media: {} } }), 0, T), { playing: true, place: null, seconds: null });
  assert.strictEqual(R.radioTurnText(R.radioMyTurn(snap({ queue: [row('a', 10)] }), 0, T)), "You're in the rotation");
  assert.strictEqual(R.radioMyTurn(snap({ inQueue: false }), 0, T), null);
  assert.strictEqual(R.radioMyTurn(snap({ me: null }), 0, T), null);
  assert.strictEqual(R.radioMyTurn(snap({ onAir: false }), 0, T), null);
  assert.deepStrictEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 101, 111].map(R.radioOrdinal),
    ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '101st', '111th']);
});
