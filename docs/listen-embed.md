# Listen embed for other sites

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

## Trying it locally

`npm run dev:web` serves the embed at
`http://localhost:4321/dgg-radio/embed/listen/`. A development build also
accepts messages from a page served on `localhost` or `127.0.0.1` that frames
it, so the example above can be tried from a local file server by changing
`ORIGIN` to `http://localhost:4321`.
