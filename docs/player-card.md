# The player card

`public/card/radio-card.js` is DGG Radio's player card: the dot-matrix display
of what the station plays, its votes, saving to playlists, the Queue panel
(search, add, your queue, join or leave the rotation, up next), the station
picker, and the controls of a station tab opened from it (play, pause, volume,
snooze, Skip my song, by window-mode messages; see
[listen-embed.md](listen-embed.md#window-mode-controlling-the-station-page-from-the-tab-that-opened-it)).

It is one card for every place that shows the station outside its own pages:

- **The Glorp userscript** on destiny.gg loads it with `@require`, pinned to a
  commit of this repo and the file's SHA-256 (below).
- **The listen embed** will load it from the site, at
  `https://strawwaffle.dev/dgg-radio/card/radio-card.js` (not yet).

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

## Tests

`src/card/radio-card.test.js` runs its parts that need no page (requests and
polling on a fake clock, the tab's messages, the display, who's listening);
`src/card/radio-card.dom.test.js` starts a card in jsdom against a stand-in
API. `npm test` runs both with everything else.

## Changing it: Glorp's pin

Glorp's userscript only ever runs the exact file it pins. After a change here:

1. Commit and push to `main`.
2. In Glorp's `pages/userscript/glorp.user.js`, point the `@require` line at the
   new commit and its hash:

   ```
   // @require https://cdn.jsdelivr.net/gh/StrawWaffle/dgg-radio@<commit>/public/card/radio-card.js#sha256=<hex>
   ```

   `git show <commit>:public/card/radio-card.js | sha256sum` gives the hash.
   Glorp's `scripts/userscript-test/radio.test.cjs` checks it against this
   checkout when it sits beside Glorp's.
3. Release the userscript as usual. Until then, Glorp keeps running the card it
   pinned before, so a change here never breaks it.
