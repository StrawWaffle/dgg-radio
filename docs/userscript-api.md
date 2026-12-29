# The radio bar's API

What the Glorp userscript needs from DGG Radio to put a radio bar in
destiny.gg chat. destiny.gg's CSP blocks frames from strawwaffle.dev and
limits `connect-src`, so the bar can't embed a page or open the station
socket. It calls the API with `GM.xmlHttpRequest`, which sends the person's
own DGG Radio session cookie, and polls instead of listening.

API base: `https://radio-api.strawwaffle.dev`. Site: `https://strawwaffle.dev/dgg-radio/`
(the main station), `https://strawwaffle.dev/dgg-radio/s/<slug>` for any other.

Playing, pausing and the volume aren't in the API: the music plays in the
station's own tab. The card controls that tab by postMessage when it opened
it; see "Window mode" in [listen-embed.md](listen-embed.md).

## Requests

- Send `Content-Type: application/json` on every write with a body. Without
  it the body isn't read and the route answers 400.
- Writes (POST, PUT, PATCH, DELETE) are checked by `Origin`. The API takes
  the site's own origin, a userscript manager's extension origin
  (`chrome-extension://`, `moz-extension://`, `safari-web-extension://`) or no
  `Origin` at all. Anything else, `null` included, gets
  `403 INVALID_ORIGIN`. If a manager ever sends destiny.gg's origin instead,
  writes fail this way; that origin stays refused on purpose. The reasoning is
  in the comment on `isTrustedOrigin` in `src/server/app.ts`.
- CORS and the `Cross-Origin-Resource-Policy: same-origin` header don't apply
  to GM requests: the manager makes them from the extension with host
  permission, outside the page. The `@connect radio-api.strawwaffle.dev`
  header is still needed in the userscript.
- The session cookie is `dgg_radio_session`, `HttpOnly; Secure; SameSite=None`.
  Don't pass `anonymous: true`, or it isn't sent.

## Errors

Every refusal from a route is `{ "error": { "code": string, "message": string } }`.
The message is written for the listener and can be shown as is.

| Status | Code | When |
| --- | --- | --- |
| 401 | `AUTH_REQUIRED` | Signed out, or the session expired. Show the sign-in link. |
| 403 | `INVALID_ORIGIN` | See above. |
| 404 | `STATION_NOT_FOUND` | The slug names no station (it was deleted). Fall back to `main`. |
| 429 | `RATE_LIMITED` | Too fast. `Retry-After` says how many seconds to wait. |
| 409 | `STATION_OFF_AIR`, `QUEUED_ELSEWHERE`, ... | The station refused a request. |
| 400 | many | A track the station can't take, a vote that closed, and so on. |
| 500, 502 | `INTERNAL_ERROR`, `SEARCH_FAILED`, ... | Server fault, or a provider could not be reached. |

A body that fails validation is the one exception. It answers 400 with
`{ "success": false, "error": { "name": "ZodError", "message": "<JSON text>" } }`,
which has no `code`. That only happens when the bar sends something
malformed, so a generic "That didn't work" is enough.

Read routes that work signed out (the station, the list, the revision) never
answer 401. They return `me: null` instead, and that is how the bar knows
someone is signed out.

Sign in happens on the site, never in chat:
`https://radio-api.strawwaffle.dev/api/auth/login` in a new tab. It goes
through destiny.gg's OAuth and lands on the site with the cookie set. The bar
can look again when chat regains focus, the way the listen embed does.

## Keeping up to date

Poll the revision, and load the station only when it moves.

### `GET /api/stations/:slug/revision`

New for the bar. Public, no rate limit, `Cache-Control: no-store`.

```json
{ "revision": 1834, "listeners": { "count": 9, "tag": "5f0c2a91" } }
```

It costs one indexed read (stations joined to station_state by slug), no
session lookup and no writes. `listeners` is read from memory (see "Who's
listening" below): `tag` changes whenever the names or the site's count do,
so fetch the list only when it moves. The revision moves on everything a station page
shows: a track starting or ending, a vote, a request, a withdrawal, the
queue's order, joining or leaving the rotation, on air and off. It does not
move for the listener count.

Poll it every 15 to 20 s while chat is visible, and stop while it's hidden.
When the number differs from the last one, fetch the snapshot below. Also
fetch the snapshot right after the bar's own writes; their answers don't carry
the new state.

### `GET /api/stations/:slug`

The whole station as one `StationSnapshot` (`src/shared/contracts.ts`).
Public; signed in it also carries the person's own state. No rate limit, not
cached.

This is the expensive one, which is why the revision exists. Signed in it runs
about 19 statements: the session and slug lookups, four
`insert ... on conflict do nothing` that make sure the station's rows exist,
an `update users` that records `last_seen_at` (which also keeps a listener
in the queue from counting as away: the card's fetches count), and then the station, its
state, settings, queue, the person's queue, rules, notices, role, votes, tuned
station and rotation seat. One of them is the station's all-time top
selectors (`selectorStats`), an aggregate over every play the station has had
joined to its votes, which grows with the station's history. Signed out it is
about 13. The site's own pages already fall back to fetching this every 15 s
per open tab, so a bar fetching it every 15 to 20 s would add one more tab's
worth of load per chatter; fetching it on a revision change keeps it to once
per change.

What the bar uses from it:

- `station`: `{ slug, name, owner }`.
- `onAir`: off air, the station takes no requests.
- `me`: the signed-in listener (`StationUser`) or `null`.
- `current`: the track on air, a `QueueItem`, or `null` when nothing plays.
  `current.id` is what you vote on. `current.media` is the track
  (`id`, `provider`, `title`, `artist`, `durationSeconds`, `thumbnailUrl`,
  `canonicalUrl`). `current.startedAt` and `serverTime` give the position:
  `now - startedAt`, corrected by the gap between `serverTime` and the
  local clock. `upvotes`, `downvotes` and `myVote` (-1, 0 or 1) are the vote
  state. `requestedBy` is `null` when the station hides requesters until a
  track's last seconds.
- `previous`: the track the station played before `current`, and how it
  ended, or `null` before anything has played:

  ```json
  { "id": "<queue item id>", "title": "...", "artist": "...", "finishedAt": "...",
    "endedBy": "skipped", "skip": { "kind": "moderator", "by": "SomeMod" } }
  ```

  `id` is the id `current` had while it played, so a client that saw that
  track can tell this is the one that just ended. `endedBy` is `finished`
  (it played out) or `skipped`. `skip` is `null` for a finished track (and for
  skips from before this was recorded); otherwise `kind` says who ended it:
  `requester` (their own Skip my song), `moderator` (a station mod's or
  admin's Skip), `vote` (the station's downvotes) or `rule` (a mod blocked it
  under a rule while it played). `by` names the requester or moderator, and
  is `null` for a vote. The requester's name shows here even on a station
  that hides requesters: the track has ended, and the station shows the name
  in a track's last seconds anyway. One indexed read per snapshot.
- `queue`: the station's up-next, one track per person, in seat order. Each
  entry is a `QueueItem` plus `away`: its requester is away (no station page
  open on this station and not seen for the station's away grace), so the
  station passes over their turn, keeping their place, until they are back.
  The station shows "away" next to the name. Someone who let a "Keep my
  spot?" run out unanswered (see `stillHere`) is marked away too. The marks
  follow the revision: a sweep every 30 s moves it when someone becomes away
  or comes back.
- `durationLimit`: `{ "seconds", "people" }`, the longest track the station
  plays now and the people in its queue (not away) that counts. It is
  `settings.maxDurationSeconds` unless the station shares that among its queue
  (`settings.shortestDurationSeconds` above 0). A track longer than this, up
  to `settings.maxDurationSeconds`, can still be queued, but waits: on that
  person's turn their first track that fits plays, and with none that fits
  their turn is passed over, keeping their place. Mark such tracks as waiting.
- `stillHere`: `{ "expiresAt": "<ISO time>" }` when the station has asked
  this listener "Keep my spot?", otherwise `null`. Only their own snapshot
  carries it. The station asks a seat holder who has changed nothing (voted,
  requested, saved, edited their queue or playlists) for its AFK time as
  their turn comes near; reading the snapshot or having a page open doesn't
  count. While `expiresAt` is ahead the question is open: show "It's almost
  your turn. Want to keep your spot?" with a Keep my spot button and the
  seconds left. After it, their turn is passed over like an away person's,
  keeping their seat and place, and the same button still puts them back in
  turn, so keep offering it while this is non-null. Answer with
  `POST /api/stations/:slug/queue/still-here` (below). Any other change they
  make answers it as well. The revision moves when a question opens and when
  it is answered, so a revision poller sees both. Compare `expiresAt` with
  `serverTime` rather than the computer's clock.
- `myQueue`: everything the listener has waiting, in their own order. It is
  their queue wherever it waits, which may be another station.
- `inQueue`: whether they hold a seat in this station's rotation. Adding
  tracks doesn't take a seat; only Join queue does.
- `tunedStation`: where their requests go.
- `queueNotice`: a one-time message, such as a mod taking them out of the
  rotation or the station letting go of their seat after they were away. Reading the snapshot hands it over and clears it on the server, so
  the bar must show it when it is non-null, or the listener never sees it.
- `myNotices`: why their own tracks were removed, newest first. Dismiss one
  with `DELETE /api/queue/:id/notice`.
- `addingJob`: a playlist being added to their queue in the background.

## Stations

### `GET /api/stations`

Public, no rate limit, one query.

```json
{
  "stations": [
    {
      "slug": "main",
      "name": "DGG Radio",
      "owner": null,
      "onAir": true,
      "listenerCount": 12,
      "nowPlaying": { "title": "...", "artist": "..." },
      "streamChannel": { "platform": "kick", "id": "dggjams" }
    }
  ]
}
```

`streamChannel` is the channel the station streams to, as its admin set it on
`/admin#obs` (the id lowercase, as Destiny chat writes it), or `null` while
none is set. Glorp reads it to show the station's track on the lock screen
while that channel plays.

The main station is always first, with slug `main` and `owner: null`; the
rest follow by age. Load it when the dropdown opens rather than on every poll.

### `GET /api/me`

Public; about five queries signed in. The bar doesn't need it, since the
snapshot carries `me`, `tunedStation` and `inQueue`. It is there for checking
the session alone:

```json
{
  "me": { "id": "...", "username": "...", "avatarUrl": null, "flair": null, "topEmote": null, "role": "listener", "team": null },
  "listenerCount": 40,
  "stations": { "owned": [], "canCreate": false },
  "tunedStation": { "slug": "main", "name": "DGG Radio" },
  "inQueue": false
}
```

`me` is `null` signed out.

## Who's listening

### `GET /api/stations/:slug/listeners`

Public, 60 a minute per address, `Cache-Control: public, max-age=10`, no
query (one slug lookup).

```json
{ "count": 9, "site": 8, "stream": 1, "nicks": ["Acorn", "MoonPie", "pinecone42"], "watching": ["zebra"] }
```

The signed-in people playing this station right now who let it show: their
DGG Radio names, which are their destiny.gg nicks. Sorted without regard to
case, one entry per person however many tabs they have, at most 500. Snoozed
("Silent until next track") counts as listening; paused or stopped doesn't,
and neither does anyone signed out. `watching` are the chatters destiny.gg's chat says are watching the stream
the station follows (its stream-watch channel, set in the admin's OBS tab,
such as a Kick channel playing the radio), from chat's whole user list, not
only those who spoke; anyone already in `nicks` is left out, and it's empty
when the station follows no channel or nobody is on it. That is public in
destiny.gg chat already.

The counts take each person once. `site` is everyone with the station page or
a listen embed open, signed in or not, playing or paused (one per person
however many tabs; `nicks` are some of them). `stream` is how many of
`watching` aren't on the site at all: a chatter who also has the page open is
still listed in `watching`, so they can be marked, but counted in `site`.
`count` is `site` and `stream` together, the number the station page's header
and the stations list show. A signed-out visitor who also watches the stream
can't be matched, and counts twice.

How it's known: the station page tells the API on its station socket,
`{ "type": "presence", "listening": true }` when it connects and whenever that
changes (playing or not, and the listener's "Show me as listening" setting,
on by default, kept in the browser as `dgg-radio:show-listening`). Off, it
sends `false`. The API keeps the flag with the socket, in memory only: never
in the database, never logged. A socket that closes, or stops answering the
API's ping (sent every 30 s), takes its name off the list within a minute.

The Glorp card asks for the names when the revision's `listeners.tag` moves
(the tag covers both lists), and marks those nicks in chat.

### `POST /api/stations/:slug/presence`

For an app that plays the station without its socket (the Glorp app). Body
`{ "listening": true }` or `{ "listening": false }`; answers `{ "ok": true }`.
Signed in only, with an app or embed token (`Authorization: Bearer`, no
Origin needed) or the cookie: signed out answers `401 AUTH_REQUIRED`. 6 a
minute per person (429 beyond); 400 for a body that isn't a boolean, 404 for a
station that doesn't exist.

`true` counts the person as listening on that station for 90 s; the app says
it again every 60 s while it plays. `false` takes them off at once. Meanwhile
they count exactly as a station page that is playing: once in `site` (a tab and
the app together are one person), in `nicks` (there's no server-side "Show me
as listening" setting, so an app listener is always named), and with the
station's signed-in listeners (skip votes, the DJ rotation). A change moves the
revision's `listeners.tag` and tells the station's sockets. Kept in memory
with the sockets (`server/connections.ts`), never stored or logged.

## Voting

### `POST /api/queue/:queueItemId/vote`

Signed in. Body `{ "value": 1 }` to like, `-1` to dislike, `0` to take the
vote back. The site sends `0` when the listener presses the button they
already pressed. Answers `{ "ok": true }`; the new counts come with the next
snapshot. No rate limit.

- `400 NOT_PLAYING`: the track ended before the vote arrived.
- `400 OWN_TRACK`: listeners can't vote on their own request. Disable the
  buttons when `current.requestedBy.id === me.id`.

A dislike can skip the track if enough people dislike it.

## Saving to a playlist

The site's heart is the listener's built-in Liked playlist, and the arrow
beside it opens the picker for the others. This is separate from the vote.

### `GET /api/playlists?mediaIds=<media id>[,<media id>...]`

Signed in, no rate limit, about four queries (it makes the Liked playlist the
first time). Fetch it when the track changes, with `current.media.id`.

```json
{
  "playlists": [
    { "id": "...", "name": "Liked", "builtIn": true, "trackCount": 41, "updatedAt": "..." },
    { "id": "...", "name": "gym", "builtIn": false, "trackCount": 12, "updatedAt": "..." }
  ],
  "memberships": { "<media id>": ["<playlist id>"] }
}
```

Liked comes first (`builtIn: true`), then the rest by last change.
`memberships` lists which playlists hold each media id asked about.

### `PUT /api/playlists/:playlistId/tracks/:mediaId`

Save. Signed in, no rate limit. `{ "ok": true }`, and saving a track that is
already there changes nothing.

### `DELETE /api/playlists/:playlistId/tracks/:mediaId`

Unsave. `{ "ok": true }`.

### `POST /api/playlists`

A new playlist from the picker. Body `{ "name": "..." }` (1 to 80 characters),
answers `201 { "id": "..." }`. `409 PLAYLIST_NAME_TAKEN` when they already
have one by that name.

Errors for all of these: `404 PLAYLIST_NOT_FOUND` (not theirs or gone),
`404 MEDIA_NOT_FOUND`.

## The queue panel

Up-next is `snapshot.queue` and the listener's own queue is
`snapshot.myQueue`. Both come from the snapshot.

### `POST /api/stations/:slug/queue`

Adds a track to the listener's queue at this station. Signed in, 20 a minute
per person (the `lookup` allowance, shared with saving a pasted link into a
playlist). Body `{ "url": "https://www.youtube.com/watch?v=..." }`. Add
`?next=1` to put it at the top of their queue instead of the bottom. Answers
`201 { "id": "<queue item id>" }`.

Adding from a search result uses this same route with the result's `url`.

Adding tunes the listener in to that station. It doesn't seat them in the
rotation, so nothing of theirs plays until they join (below). The station's
reasons for refusing a track come back as 400 or 409 with a readable message:
too long, played too recently, blocked by a rule, not embeddable, not found.
Two the bar should handle on purpose:

- `409 STATION_OFF_AIR`.
- `409 QUEUED_ELSEWHERE`: they have tracks waiting in another station. The
  site offers to move them (`GET` then `POST /api/stations/:slug/queue/move`);
  the bar can link to the site.

A link that misses the server's cache costs a provider lookup, and YouTube
lookups come out of a daily quota.

### `GET /api/search?q=<words>&provider=all|youtube|soundcloud`

Signed in, 10 a minute per person. `q` is 2 to 120 characters. Each search
scrapes YouTube and SoundCloud and spends one YouTube API unit, so search on
submit, not on every keystroke.

```json
{
  "results": [
    {
      "provider": "youtube",
      "url": "https://www.youtube.com/watch?v=...",
      "title": "...",
      "artist": "...",
      "durationSeconds": 241,
      "thumbnailUrl": "...",
      "quality": { "label": "HD", "detail": "..." },
      "regions": { "blocked": ["AU", "NZ"] }
    }
  ],
  "youtube": "ok"
}
```

`youtube` is `ok`, `empty` (signed-out YouTube gives nothing for words it
counts as explicit) or `failed`. `502 SEARCH_FAILED` when both sources fail, or the one asked for.

`regions` is where a YouTube video plays, as YouTube's `regionRestriction`
gives it: `{}` plays everywhere, `{ "blocked": [...] }` everywhere but those,
`{ "allowed": [...] }` only there (ISO 3166-1 alpha-2 codes). `null` when not
known: SoundCloud, or YouTube's API didn't answer (its daily quota spent). A
video not available in the station's `settings.targetCountry` is refused when
added (`YOUTUBE_REGION_BLOCKED`); `availableInCountry` in
`src/shared/regions.ts` gives the same answer.

### Joining and leaving the rotation

`PUT /api/stations/:slug/queue/seat` takes a seat at the back, `DELETE` gives
it up. Signed in, `{ "ok": true }`. `409 QUEUE_EMPTY` when they have nothing
waiting to play.

### Keep my spot

`POST /api/stations/:slug/queue/still-here`, no body: the answer to
`stillHere`. Signed in, `{ "ok": true }`, no rate limit. It counts as their
activity, which closes the question wherever it shows (the station page and
the bar both read it from the snapshot) and puts them back in turn: still at
the front, they play next. Asking it with no question open is harmless.

### Changing one's own queue

- `POST /api/queue/withdraw`, body `{ "ids": ["<queue item id>", ...] }`:
  take tracks back, all or none.
- `PATCH /api/queue/order`, body `{ "ids": ["<queue item id>", ...], "to": 0 }`:
  move tracks as one block, in their queue order, to a place counted from the
  top of the rest of the queue; all or none. One track is a block of one.
- `POST /api/queue/:id/skip`: the requester skipping their own track while it
  plays.

All signed in, `{ "ok": true }`, no rate limit. `404 NOT_YOUR_TRACK` (403 for a skip) when the
track isn't theirs or no longer waits.

## Rate limits

Counters are per person (signed-in routes) or per address (public reads), in a
one-minute window, and reset when the API restarts. The bar's routes:

| Route | Limit |
| --- | --- |
| `GET /api/stations/:slug/revision`, `GET /api/stations/:slug`, `GET /api/stations`, `GET /api/me` | none |
| `GET /api/stations/:slug/listeners` | 60 a minute per address |
| votes, playlist reads and saves, seat, withdraw, order | none |
| `POST /api/stations/:slug/queue`, `POST /api/playlists/:id/tracks` (by link) | 20 a minute per person, shared |
| `GET /api/search` | 10 a minute per person |

## Styling

The site's look, so the bar can match it. Tokens are from
`src/styles/global.css`; components are named where a style comes from.

### Colours

| Token | Value | Use |
| --- | --- | --- |
| `--page` | `#111113` | page background |
| `--surface` | `#18191b` | bars, buttons, panels |
| `--surface-raised` | `#1f2023` | button hover |
| `--line` | `#26282c` | dividers, panel borders |
| `--line-strong` | `#43484e` | button and input borders |
| (none) | `#5c626a` | button border on hover |
| (none) | `#0d0e10` | input background |
| `--text` | `#edeef0` | text |
| `--muted` | `#777b84` | artist, counts, secondary text |
| `--faint` | `#5b5f67` | hints ("Sign in to vote") |
| `--accent` | `#0090ff` | focus ring, primary action, active tab underline |
| `--accent-hover` | `#33a6ff` | primary action hover |
| `--accent-soft` | `#70b8ff` | links, saved state text |
| `--accent-bg` | `#0d2847` | saved state background, selection |
| `--success` / `--success-bg` / `--success-line` | `#1fd8a4` / `#0f2e22` / `#1b5745` | an active like |
| `--danger` / `--danger-bg` / `--danger-line` | `#ff9592` / `#3b1219` / `#72232d` | an active dislike, errors |
| `--youtube` | `#ff4057` | provider label |
| `--soundcloud` | `#ff6a21` | provider label |

The colours come from destiny.gg's own (see `styles.md`), so the bar should
sit well in chat. Blue is an accent, never a surface. Green and red mean
state: an active vote, an error.

### Fonts

- `--font-display`: `'VT323', 'Share Tech Mono', ui-monospace, monospace`.
  The site's base face, for words on buttons and headings. VT323 reads small;
  the site's body is 19px.
- `--font-mono`: `'Share Tech Mono', ui-monospace, 'Cascadia Mono', monospace`.
  Anything read closely: track titles, artists, counts, times, inputs. The
  listen embed, the nearest thing to the bar, uses this face alone at 14px.
- Both are Google Fonts (`VT323`, `Share Tech Mono`); the site bundles them
  through `@fontsource`. Headings are weight 400 with `letter-spacing: 0.01em`.

The compact player in `src/components/ListenEmbed.css` is the closest model:
title in `--text` at 14px, artist in `--muted` at 13px, both on one line each
with ellipsis, in a row 52px tall, `padding: 8px`, `gap: 6px`,
`border-top: 1px solid var(--line)` on `--surface`.

### Buttons

From `global.css`:

```css
button {
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  background: var(--surface);
  color: var(--text);
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
}
button:hover:not(:disabled) { border-color: #5c626a; background: var(--surface-raised); }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
button:disabled { cursor: not-allowed; opacity: 0.5; }
```

Inputs and selects: the same border and radius on `#0d0e10`, in
`--font-mono` at `0.82em`. Icon-only buttons in the listen embed are 34px
square. The primary action ("Listen live") is `--accent` with white text and
no visible border.

Radii: 6px for buttons and inputs, 8px for dialogs (the playlist picker),
9px for the station's player panel. Nothing is fully rounded.

### Like, dislike and save

All lucide icons (`lucide-react` on the site; the same SVGs as `lucide`
elsewhere):

- `ThumbsUp` and `ThumbsDown` for the votes, with the count beside each.
  Active, the icon is filled (`fill="currentColor"`) and the button takes
  `--success-line` / `--success-bg` / `--success` (like) or `--danger-line` /
  `--danger-bg` / `--danger` (dislike). Inactive the fill is `none`.
- `Heart` for the Liked playlist, filled when the track is in it.
- `ChevronDown` beside the heart opens the playlist picker. The heart and the
  chevron are one control: the heart's right corners and the chevron's left
  corners are square, the chevron sits at `margin-left: -1px`.
- `Plus` for creating a playlist in the picker, `X` to close it.
- The compact sizes (listen embed, `ListenEmbed.css` and
  `SaveToPlaylistButton.css`): buttons 30px tall, vote buttons `padding: 0 9px`
  with a 5px gap, icons 15px (chevron 13px), heart button `padding: 0.3rem`.
  A saved heart there is `--danger-line` border and `--danger` colour.
- On the station page itself (`RadioStation.css`) the buttons are 44px tall
  with 17px icons and a word each ("Up", "Down", "Like"), and a saved heart
  is `--accent` border, `--accent-bg`, `--accent-soft`. In chat the compact
  version fits better.

Other icons the site uses that the bar may want: `RadioTower` (the station),
`Headphones` (listeners), `ListMusic` (a queue or playlist), `Trash2`
(withdraw), `ArrowUpToLine` (to the top), `ListStart` (add next), `SkipForward` (skip),
`ExternalLink` (open on the site), `LogIn` (sign in), `GripVertical` (drag).
