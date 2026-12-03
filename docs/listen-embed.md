# Embeds for other sites

## The player card

```
https://strawwaffle.dev/dgg-radio/embed/card/
```

DGG Radio's player card ([player-card.md](player-card.md)) for any site to frame:
what's playing, votes, saving to playlists, the Queue (search, add, your
queue, join or leave the rotation, up next) and the station picker. Listening
happens in the station's own tab: **Open** on the card opens it, and the card
then plays, pauses, snoozes and sets its volume from the frame (window mode,
below). Another station is named as `?station=late-night`; one picked on the
card is remembered in that browser.

```html
<iframe
  src="https://strawwaffle.dev/dgg-radio/embed/card/"
  title="DGG Radio"
  width="420"
  height="520"
  style="border: 0"
></iframe>
```

- **Size:** the card itself is about 170 pixels tall at 420 wide; the Queue
  opens over the whole frame, so give it room: 480 to 560 pixels tall reads
  well. At least 340 wide.
- **Pop-ups:** the card opens the station tab and, for signing in, DGG Radio's
  connect window. With a `sandbox` attribute, it needs at least
  `allow-scripts allow-same-origin allow-popups`; without one nothing is needed.
- **A Content-Security-Policy on your page** needs
  `frame-src https://strawwaffle.dev`.

### Signing in

Any site may frame the card. A listener who wants to vote, save or queue from
it presses **Sign in to DGG Radio** on the card, and DGG Radio asks them in a
window of its own whether *your site* may use DGG Radio for them (it reads your
site from the browser, not from anything you send). After **Allow**, the card on
your site is signed in, in that browser, until they disconnect it from their
DGG Radio profile. Details: [player-card.md](player-card.md#signing-in-on-another-site).

Inside a frame the card never uses the listener's own DGG Radio sign-in (the
cookie), so no page can act for a listener who hasn't said yes to it. A browser
that doesn't tell a frame which site it's on (Firefox before 148) can't connect
a site: the card stays signed out there and links to DGG Radio's own site.

The card sends your page no messages and takes none; it controls only the
station tab it opened.

## The listen embed (being replaced by the card)

`/embed/listen/` stays until Community Puzzle has moved to the card, then it
goes away.

A small DGG Radio player for another site to put in an iframe. It loads
silent and starts only when the listener presses **Listen live**. It then
joins the track on air at the station's live position and follows the queue,
from YouTube to SoundCloud and back. Listening needs no account. A listener
signed in to DGG Radio can also vote on the track and save it to a playlist
(see [Signed-in listeners](#signed-in-listeners)); there is no queue editing
or other account control in it.

It was built for Community Puzzle (`https://play.dggtrivia.workers.dev`), the
one site allowed to control it by message. Any site can frame it and use its
own controls.

## URL

```
https://strawwaffle.dev/dgg-radio/embed/listen/
```

That is the main station. Another station is named in the query string, as
with the OBS embeds: `?station=late-night`. An unknown name falls back to the
main station.

## Markup

```html
<iframe
  src="https://strawwaffle.dev/dgg-radio/embed/listen/"
  title="DGG Radio"
  width="480"
  height="340"
  allow="autoplay; encrypted-media"
  style="border: 0"
></iframe>
```

- **`allow="autoplay; encrypted-media"` is required.** Without `autoplay`, the
  browser can refuse to start the YouTube or SoundCloud player inside the
  embed, even after the listener presses Listen live.
- **Minimum size: 360 × 300.** YouTube requires its player to be at least
  200 × 200 and visible while it plays, so the video area never gets shorter
  than 200 pixels. Below it are the vote row (about 44 pixels, shown on
  Community Puzzle while a track is on air) and the control bar (52 pixels).
  480 × 340 is comfortable. Below 400 pixels wide, the volume slider is dropped, and mute
  and the parent's own slider remain.
- **No `sandbox` attribute.** If you add one, it needs at least
  `allow-scripts allow-same-origin allow-popups`, or the players won't load and
  "Open DGG Radio" won't open.
- **A Content-Security-Policy on your page** needs
  `frame-src https://strawwaffle.dev`.

The page itself sends no `X-Frame-Options` or `frame-ancestors`, so no setting
on DGG Radio's side is needed to frame it.

## Leaving radio mode

Remove the iframe. That stops playback and closes its station connection and
players along with the document. Nothing else needs to be done.

## Signed-in listeners

The embed has no sign-in of its own. It uses DGG Radio's session cookie,
which the browser sends inside the iframe only where third-party cookies are
allowed: Chrome by default, but not Safari, Firefox, Brave or Chrome's
Incognito. There, a listener who is signed in to DGG Radio sees:

- upvote and downvote buttons with the counts, which work as on the station
  page (pressing the same one again takes the vote back);
- the heart, which saves the track to their Liked playlist, and the arrow
  beside it, which opens their other playlists.

Signed out, the counts show with a "Sign in to vote and save" link, which
signs in on DGG Radio in a new tab. The embed checks again when the listener
comes back to the tab. In a browser that blocks the cookie, signing in there
changes nothing in the embed.

A signed-in listener in the embed counts as a listener for the station's
skip ratio, like one on the station page; one person in both is counted once.

These controls only appear when every page framing the embed is on the
allowed list (`https://play.dggtrivia.workers.dev`). Anywhere else, a page
could trick a signed-in listener into voting or saving by clicking through
it. DGG Radio's static hosting can't send the header that limits framing, so
the embed checks its ancestors itself.

## Messages

Every message is a plain object with `type` and `version: 1`. The embed
ignores anything else: messages from another window, another origin, another
version, or a payload that doesn't validate. It answers only to
`https://play.dggtrivia.workers.dev`, so on any other site the iframe still
works but sends nothing.

### From your page to the embed

Post to the iframe's window with the embed's origin as the target:

```js
frame.contentWindow.postMessage({ type: 'dgg-radio:get-state', version: 1 }, 'https://strawwaffle.dev');
```

| Message | Effect |
| --- | --- |
| `{ type: 'dgg-radio:get-state', version: 1 }` | Replies with one `dgg-radio:state`. Works at any time, so a page that missed `ready` can ask. |
| `{ type: 'dgg-radio:set-volume', version: 1, volume: 0.3 }` | Sets this listener's volume, from 0 to 1, and unmutes. A volume outside 0–1 is ignored. |
| `{ type: 'dgg-radio:pause', version: 1 }` | Pauses this listener. It stays paused through track changes until Listen live is pressed again, which rejoins at the live position. |

There is no play command: browsers only start audio after a press inside the
embed, so Listen live is the embed's own button.

### From the embed to your page

| Message | When |
| --- | --- |
| `{ type: 'dgg-radio:ready', version: 1 }` | Once, when the embed can take commands. |
| `{ type: 'dgg-radio:state', version: 1, ... }` | In reply to `get-state`, and whenever the state, the track, the volume, mute, or listening changes. It is never sent on a timer and never reports the playback position. |

A state message:

```js
{
  type: 'dgg-radio:state',
  version: 1,
  state: 'playing',
  track: { title: 'Example', artist: 'Example', provider: 'youtube' },
  volume: 0.3,
  muted: false,
  listening: true,
  error: null,
}
```

| Field | Values |
| --- | --- |
| `state` | `connecting`: the station hasn't loaded yet.<br>`offline`: the station can't be reached; the embed keeps retrying on its own.<br>`idle`: nothing is on air. A listener who pressed Listen live hears the next track as soon as it starts.<br>`paused`: something is on air, and this listener isn't listening.<br>`playing`: this listener is listening to the track on air.<br>`error`: the track can't be played here, or the browser refused to start it. The embed shows Retry, and the next track tries again by itself. |
| `track` | What is on air, whether or not this listener is listening: `title`, `artist` (always strings) and `provider` (`youtube` or `soundcloud`). `null` when nothing is on air or the station hasn't loaded. |
| `volume` | The chosen volume, 0 to 1. Muting leaves it alone. |
| `muted` | Whether the embed's mute button is on. |
| `listening` | Whether this listener has pressed Listen live and not paused since. |
| `error` | A short reason when `state` is `error` or `offline`, otherwise `null`. |

Each field is always present.

## A minimal parent page

```html
<div id="radio"></div>
<input id="volume" type="range" min="0" max="1" step="0.01" value="0.5">
<p id="now"></p>
<script>
  const ORIGIN = 'https://strawwaffle.dev';
  let frame = null;

  function startRadio() {
    frame = document.createElement('iframe');
    frame.src = `${ORIGIN}/dgg-radio/embed/listen/`;
    frame.title = 'DGG Radio';
    frame.width = 480;
    frame.height = 340;
    frame.allow = 'autoplay; encrypted-media';
    frame.style.border = '0';
    document.getElementById('radio').append(frame);
  }

  function stopRadio() {
    frame?.remove();
    frame = null;
  }

  const send = (message) => frame?.contentWindow.postMessage({ version: 1, ...message }, ORIGIN);

  window.addEventListener('message', (event) => {
    if (!frame || event.origin !== ORIGIN || event.source !== frame.contentWindow) return;
    const message = event.data;
    if (message?.version !== 1) return;
    if (message.type === 'dgg-radio:ready') {
      send({ type: 'dgg-radio:set-volume', volume: Number(document.getElementById('volume').value) });
    }
    if (message.type === 'dgg-radio:state') {
      document.getElementById('now').textContent = message.track
        ? `${message.track.title} · ${message.track.artist} (${message.state})`
        : message.state;
    }
  });

  document.getElementById('volume').addEventListener('input', (event) => {
    send({ type: 'dgg-radio:set-volume', volume: Number(event.target.value) });
  });

  startRadio();
</script>
```

## Limits

- **iPhone and iPad:** iOS doesn't let a page set the volume of media, so
  `set-volume` and the embed's slider may have no effect there. The device's
  volume buttons still work, and mute does.
- **The provider's volume curve:** YouTube maps the volume onto its own
  curve, so 0.5 on YouTube and on SoundCloud may not sound the same.
- **Autoplay rules:** if a browser still refuses to start a track after
  Listen live, `state` becomes `error` with a reason, and Retry or Listen live
  starts it again.
- **The video stays visible:** YouTube's terms don't allow hiding the player
  while it plays, so the embed can't be audio only.

## Window mode: controlling the station page from the tab that opened it

The same messages, with a few more commands, also control the station page
itself (`https://strawwaffle.dev/dgg-radio/`, any station) from the page that
opened it with `window.open`. Glorp, the destiny.gg userscript, uses it: its
DGG Radio card opens the station and then plays, pauses and sets the volume
from chat. No server is involved; it is postMessage between the two windows.

- **Who may control it:** only the opener's tab (`window.opener`, or a frame
  inside it, whose `top` is the opener), and only on `https://www.destiny.gg`,
  `https://www.omniliberal.dev` (its test site) or DGG Radio's own origin (the
  player card, whose frame on another site opens the tab). The header says
  "Connected to Glorp" or "Connected to the player". A frame counts because a
  script in a frame that calls `top.open()` makes the top page the opener but
  posts from the frame: Glorp runs in bigscreen's chat frame and its card sits
  on the page around it.
  A message from any other window or origin, another version, or with a
  payload that doesn't validate is ignored. A page opened any other way
  (typed, a link with `noopener`) has no opener and takes no commands.
- **What it sends:** to `window.opener`, addressed to those origins by
  name, so the browser delivers it only if the opener is on one of them. The
  answer to a frame's command goes to the opener too, on the frame's origin.
- **Console:** the page writes lines starting `[dgg-radio remote]`: window mode
  started (opener present or not), each hello sent and why, each command
  accepted, each DGG Radio message turned away and why, and connected or not.
  Only message types and origins, nothing a message carries.
- **Opening it:** open the station from a click, without `noopener`, and keep
  the window that `window.open` returns. Neither destiny.gg nor
  strawwaffle.dev sends a `Cross-Origin-Opener-Policy` header, so the handle
  and `window.opener` survive the load. Open it from the top-level page (on
  destiny.gg's bigscreen, the page around chat's frame), not from a frame: a
  frame is thrown away when the page around it reloads, and the station's
  opener with it.
- **Getting the handle back after a reload:** the opener reference is the
  tab, whatever document is in it. The station says `hello` when it loads, on
  every new track, and every 30 seconds; a reloaded or navigated opener takes
  `event.source` of that message as its handle (after checking `event.origin`
  is `https://strawwaffle.dev`) and answers it. Reopening by name (`window.open('', 'dgg-radio')`) finds the tab
  after a reload, but not after the opener navigated to another page (Chrome
  then opens a new tab), so an opener should wait for the hello rather than
  count on the name.
- **Connected to Glorp:** for 60 seconds after any valid command from the
  opener (an answer to `hello` included), the station's header says so. It goes
  away after 60 seconds without one, or once the opener is closed. An opener
  that wants to stay connected sends `get-state` every 20 seconds or so.
- **A tab out of sight:** messages reach a hidden tab without delay, and the
  station answers from the message handler or the render a command causes,
  never from a timer. It never waits for an answer from the opener either.

### From the opener to the station page

```js
radioWindow.postMessage({ type: 'dgg-radio:pause', version: 1 }, 'https://strawwaffle.dev');
```

| Message | Effect |
| --- | --- |
| `{ type: 'dgg-radio:get-state', version: 1 }` | Replies at once with one `dgg-radio:state`. Also the answer to `hello`. |
| `{ type: 'dgg-radio:play', version: 1 }` | Starts listening, or resumes after a pause. Nothing here carries a click, so the browser may refuse: then `state` becomes `error` with a reason, and the listener presses play on the radio page. A refusal can come a few seconds after a first `playing`, once the player has loaded. A tab out of sight that hasn't listened yet is refused at once (Chrome won't start a new player there until the tab is shown). |
| `{ type: 'dgg-radio:pause', version: 1 }` | Pauses. The players are kept, paused, so `play` can start them again in a tab out of sight. For the next visit it counts as stopped. |
| `{ type: 'dgg-radio:set-volume', version: 1, volume: 0.3 }` | Sets the volume, 0 to 1, and unmutes. Fine to send while a slider drags; about ten a second is plenty. |
| `{ type: 'dgg-radio:snooze', version: 1 }` | Silent until the next track, which then plays by itself (the player's snooze button). |
| `{ type: 'dgg-radio:unsnooze', version: 1 }` | Takes the snooze back and plays the track on air. |
| `{ type: 'dgg-radio:set-station', version: 1, slug: 'lofi-den' }` | Tunes the page to another station, as following a link to its page would: no reload, and the players are kept, so a listener who was listening hears the new station's track without a click, also in a tab out of sight. A page that never started listening just switches. The slug must be one of `GET /api/stations`; another is ignored. The next state message names the new station. |
| `{ type: 'dgg-radio:skip-mine', version: 1 }` | Skips the track on air if it is the listener's own request, as the page's **Skip my song** does (`POST /api/queue/:id/skip`, the listener's session). The page's button asks first; this doesn't, so the opener should. Answered with `dgg-radio:skip-result`. |

### From the station page to the opener

| Message | When |
| --- | --- |
| `{ type: 'dgg-radio:hello', version: 1 }` | When the page loads, on every new track, and every 30 seconds. Answer it with `get-state`. |
| `{ type: 'dgg-radio:state', version: 1, ... }` | In reply to `get-state`, and whenever any field changes. Never on a timer, and never the playback position. |
| `{ type: 'dgg-radio:skip-result', version: 1, ok, error }` | After `skip-mine`: `ok: true` and `error: null`, or `ok: false` and a reason to show. The new track arrives as a state message. |

A state message:

```js
{
  type: 'dgg-radio:state',
  version: 1,
  state: 'playing',
  station: { slug: 'main', name: 'DGG Radio' },
  track: { title: 'Example', artist: 'Example', provider: 'youtube', mine: false },
  volume: 0.3,
  muted: false,
  snoozed: false,
  canSkip: false,
  error: null,
}
```

| Field | Values |
| --- | --- |
| `state` | `idle`: nothing is on air, or the station hasn't loaded.<br>`paused`: something is on air and the listener isn't listening.<br>`playing`: listening to the track on air, or snoozed and waiting for the next.<br>`error`: the track can't be played here, or the browser refused to start. |
| `station` | The station the page is tuned to, `null` until it loads. It can be another station than the opener's own. |
| `track` | What is on air, whether or not the listener hears it: `title`, `artist`, `provider` and `mine` (the listener's own request). `null` when nothing is. |
| `volume` | What the listener hears, 0 to 1: `0` while muted. |
| `muted` | The page's mute button is on. |
| `snoozed` | Silent until the next track. |
| `canSkip` | `skip-mine` would be taken: the track on air is the signed-in listener's own. |
| `error` | A reason when `state` is `error`, otherwise `null`. |

Each field is always present.

## Trying it locally

`npm run dev:web` serves the embed at
`http://localhost:4321/dgg-radio/embed/listen/`. A development build also
accepts messages from a page served on `localhost` or `127.0.0.1` that frames
it, so the example above can be tried from a local file server by changing
`ORIGIN` to `http://localhost:4321`.
