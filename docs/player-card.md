# The player card

`public/card/radio-card.js` is DGG Radio's player card: the dot-matrix display
of what the station plays, the room's next track under it (prefs `nextLine`
false hides it), its votes, saving to playlists, the Queue panel (tabs for up
next in the room, your queue with the search, and what played before), the station
picker, and the controls of a station tab opened from it (play, pause, volume,
snooze, Skip my song, by window-mode messages; see
[listen-embed.md](listen-embed.md#window-mode-controlling-the-station-page-from-the-tab-that-opened-it)).

The Queue panel has the Glorp app's three tabs: Up next (the room's queue),
Your queue (the search, joining or leaving the rotation, your tracks, each
moved to the top, up or down with `PATCH /api/queue/order`, or withdrawn) and
Played before (DGG Radio's public `GET /api/history`, 20 a page with "Older",
asked for only while that tab shows and again when the track on air changes;
the track on air is left out, and each row can be added again). The tab last
picked is kept (prefs `queueTab`); the next line opens Up next. Arrows, Home
and End move between the tabs. A listener in the rotation sees their place and
roughly how long until their turn (`radioMyTurn`): what's left of the track on
air and the tracks ahead, leaving out those whose turn is being passed over;
it counts down with the card's clock and comes from the snapshot alone, so it
asks the API nothing more.

The station's length limit (the snapshot's `settings.maxDurationSeconds` and
`durationLimit`) is written under the search, and in the sign-in line signed
out. A track over it says so and can't be added; one over the lower limit of a
busy queue is marked as waiting, wherever the panel lists it.

It is one card for every place that shows the station outside its own pages:

- **The Glorp userscript** on destiny.gg loads it with `@require` from
  `https://strawwaffle.dev/dgg-radio/card/v/<commit>.js`, a copy of the card at
  one commit of this repo, pinned by its SHA-256 (below).
- **The embeds** load it from the site, at
  `https://strawwaffle.dev/dgg-radio/card/radio-card.js`, so they always run the
  latest: the listen embed as a compact strip under its player (`compact: true`),
  the card embed in full ([listen-embed.md](listen-embed.md)). Their sign-in is
  `src/client/embedSignIn.ts`.

It is a plain script with no build step, written for old engines (no modules,
no arrow functions), since a userscript manager evaluates it as it is. It
defines one global, `DggRadioCard`. Class names start with `dgr-`.

## Starting it

```js
const card = DggRadioCard.start({
  request(method, path, body) { /* resolves with an answer, or null */ },
  slug: 'main',
});
```

`request` is the only required option. `DggRadioCard.send(xhr, method, path,
body)` is one for a userscript, with the manager's `GM.xmlHttpRequest`, so the
listener's DGG Radio cookie goes along. The other options (the page the card
goes on, sign-in, the log, minimise, a drag grip, what the page hears back)
are described above `start` in the file. Everything about the page around it
stays with that page: where the card sits, dragging it, and for Glorp, chat.

`start` returns a handle: `card` and `panel` (the elements), `stop()`,
`handOver()` (the station tab, for a card started on another station),
`shown()` (call after hiding or showing `card`), `setBelow(below)` (pickers
open below the card), and readers for the snapshot, the server's clock offset,
"Keep my spot?", who's listening and the station tab's state.

One card runs per page; starting another stops the first.

## Signing in on another site

A card in another site's iframe doesn't get DGG Radio's session cookie wherever
the browser blocks third-party cookies (Safari, Firefox, Brave, private windows,
Chrome with them blocked). So the card on another site signs in with a token of
its own, which the listener gives that site once:

1. The card opens `https://strawwaffle.dev/dgg-radio/embed/connect/` in a popup
   on the listener's click. The popup is a top-level page on DGG Radio's own
   site, where the cookie works; signed out, it runs the usual Destiny sign-in
   and comes back.
2. It reads which site to connect from the card's own window, its opener (same
   origin, so readable): the last of `location.ancestorOrigins`, the top page
   around the card. Not from the address, so a page that isn't DGG Radio's card
   can't open it to get a token, and the listener is always asked about the
   site they are really on. It refuses to work inside a frame, where a page
   around it could trick the click.
3. It asks "Let *site* use DGG Radio as *you*?" and on Allow asks the API for a
   token (`POST /api/auth/embed-token { site }`, made from the cookie). It hands
   the token to the card with `postMessage`, addressed to DGG Radio's origin
   only, and closes:

   ```js
   { type: 'dgg-radio:connected', version: 1, site, token, expiresAt, username }
   { type: 'dgg-radio:connect-cancelled', version: 1 }
   ```

4. The card keeps the token in its own storage, which the browser keeps apart
   for each site it is embedded in, and sends it as `Authorization: Bearer
   <token>`. It uses a token only while the top page is the site it was given
   for.

An embed token is a session of its own (`sessions.site`), kept as long as a
sign-in (30 days). It reaches only what the card does (`EMBED_ROUTES` in
`src/server/app.ts`): reading the station, voting, saving to playlists,
searching, and the listener's own queue. Anything else answers
`403 EMBED_NOT_ALLOWED`; a token can't make another token, nor reach account,
moderation, station settings or admin routes. A request with a bearer token is
never also judged by its cookie, and the cookie never takes an embed token.

Listeners see and disconnect their connected sites on their own profile
("Connected sites"; `GET` and `DELETE /api/auth/connections`), which ends that
site's tokens in every browser. `EMBED_BLOCKED_SITES` in the API's environment
(origins, comma-separated) stops a site's tokens working for everyone.

## Signing in from an app

The Glorp app (Android and iOS) signs in the same way, with a token of its
own, but gets it back through an address instead of `postMessage`:

1. The app opens `https://strawwaffle.dev/dgg-radio/embed/connect-app/?app=glorp`
   in its own web view. `glorp` is the only app (`APPS` in
   `src/shared/apps.ts`); any other answers "DGG Radio doesn't know that app."
   Like `embed/connect`, the page refuses to work inside a frame. Signed out,
   "Sign in with Destiny" runs the usual sign-in, which comes back to the page
   with its query.
2. It asks "Let the Glorp app use DGG Radio as *you*?" On Allow it asks for a
   token, `POST /api/auth/app-token { "app": "glorp" }`, made from the cookie
   (signed in and a trusted Origin, as for an embed token; 401 signed out, 400
   for an unknown app, 403 `SITE_BLOCKED` when blocked, 403
   `EMBED_NOT_ALLOWED` with a bearer token). It answers:

   ```json
   { "token": "…", "expiresAt": "2027-01-04T12:00:00.000Z", "app": "glorp", "me": { "username": "MoonPie", … } }
   ```

3. The page then goes (`location.replace`) to
   `https://strawwaffle.dev/dgg-radio/embed/connect-app/done/#token=<token>&expiresAt=<ISO>&username=<name>`,
   each value URL-encoded; Cancel goes to `…/done/#cancelled=1`. The done page
   only says "You can go back to Glorp now."; it has no analytics and never
   reads or sends its fragment. The app watches its web view for the
   `/embed/connect-app/done/` address, reads the fragment and closes it.
4. The app sends `Authorization: Bearer <token>`, without an Origin header
   (a write without one is accepted, see `isTrustedOrigin`).

An app's token is an embed token whose `sessions.site` is `app:glorp`: the
same 30 days, the same `EMBED_ROUTES`, never able to make another token. The
profile's "Connected sites" lists it as "Glorp app" and disconnects it like a
site (`DELETE /api/auth/connections { "site": "app:glorp" }`), and
`EMBED_BLOCKED_SITES=app:glorp` stops it for everyone.

The app counts as listening with `POST /api/stations/:slug/presence`, since it
has no station socket (docs/userscript-api.md, "Who's listening").

## The station's stream on the page

A station that streams somewhere says where in `GET /api/stations`
(`streamChannel`, set in `/admin#obs`); the card reads it from the list it
already asks for, and `handle.stream()` gives it as destiny.gg spells an embed,
`kick/dggjams`. A page that plays that stream itself (Glorp, on bigscreen, as
the main stream or beside it) tells the card with `handle.streamHere(true)`,
and `false` when it stops. Meanwhile:

- a signed-in listener is counted with the station as the app is: `POST
  presence` with `listening: true` at once and every minute, `false` when it
  stops or the card does. Signed out, nothing is sent;
- the lamp reads STREAM (lit) when no radio tab is linked;
- with a radio tab playing the same station too, the card says the stream
  plays here as well and offers Pause tab.

`playStream: { text, title, onClick(key) }` adds a button beside Open, shown
while the station has a stream and it doesn't play here, for a page that can
play it.

## Tests

`src/card/radio-card.test.js` runs its parts that need no page (requests and
polling on a fake clock, the tab's messages, the display, who's listening);
`src/card/radio-card.dom.test.js` starts a card in jsdom against a stand-in
API. `npm test` runs both with everything else.

## Changing it: Glorp's pin

Glorp's userscript only ever runs the exact file it pins. It loads it from this
site, not a CDN, so we decide what's served (jsDelivr stopped serving new
commits when GitHub hid the account on 6 Dec 2026). The plain
`card/radio-card.js` changes with every deploy, so Glorp pins a copy that never
does: `public/card/v/<full commit>.js`, the card at that commit byte for byte
(`.gitattributes` keeps line endings out of it; `src/card/radio-card.test.js`
checks each copy against its commit). After a change here:

1. Commit and push to `main`.
2. Copy the card at that commit and push it too:

   ```
   git show <commit>:public/card/radio-card.js > public/card/v/<commit>.js
   ```

   Never edit or delete a copy a released userscript still pins.
3. In Glorp's `pages/userscript/glorp.user.js`, point the `@require` line at it
   and its hash, once `https://strawwaffle.dev/dgg-radio/card/v/<commit>.js`
   serves it:

   ```
   // @require https://strawwaffle.dev/dgg-radio/card/v/<commit>.js#sha256=<hex>
   ```

   `sha256sum public/card/v/<commit>.js` gives the hash. Glorp's
   `scripts/userscript-test/radio.test.cjs` checks it against this checkout
   when it sits beside Glorp's.
4. Release the userscript as usual. Until then, Glorp keeps running the card it
   pinned before, so a change here never breaks it.
