# Architecture

## Runtime split

GitHub Pages serves the generated Astro files, at https://strawwaffle.dev/dgg-radio/. The browser calls one Hono API and keeps one WebSocket open to it. The Hono process owns the playback clock and writes durable state to Postgres.

```text
Browser on GitHub Pages
  |-- HTTPS --> Hono API
  |-- WSS ----> station change notifications
                  |
                  +-- Postgres
                  +-- Destiny OAuth and user info
                  +-- YouTube Data API and public web search
                  +-- SoundCloud api-v2 through soundcloud.ts
```

WebSocket messages only announce a station revision. The browser then fetches its own station snapshot over authenticated HTTP. This avoids putting private user state into a shared broadcast and keeps one response schema for initial load, reconnects, and live changes.

The API, its Postgres, and a Cloudflare tunnel run as one compose stack; see the README for how it is deployed.

## Station state

Every listener page is one React app, `src/components/RadioApp.tsx`, so the music keeps playing while a listener reads history or stats. Each page is still prerendered at its own URL (`src/components/AppView.astro`), and the app starts on whichever view the address names, so deep links and reloads work as before. From there the app routes on the client (`src/client/routes.ts`, `useAppRouter`): a link to another listener page pushes a history entry, Back and Forward switch views, and each switch sets the title, restores the scroll position, and counts as a PostHog page view (`capture_pageview: 'history_change'`). Browser analytics run only for a listener who said yes: the app asks once, in a corner over the page, when the build has a PostHog key and the browser sends neither Do Not Track nor Global Privacy Control, and keeps the answer in local storage (`dgg-radio:analytics`). Until then PostHog's code isn't loaded and nothing of it is stored; the "Share usage stats" checkbox at the foot of the Listen page changes the answer, and turning it off opts out and deletes PostHog's keys (`src/client/analytics.ts`, `useAnalyticsConsent`). Admin, the embeds and the sign-in callback are not part of it, and a link to one is an ordinary page load.

The app holds one station connection for the whole visit (`useStationConnection`): the snapshot, its socket, and with them the listener count and the header's account. Opening a station's page connects to that station; any other page keeps the one already playing, or on a first visit the one this browser last opened. The player is the first child of the layout on every view. On the station page the station's columns are placed around it in the grid; elsewhere the same element is a bar along the bottom of the window. Only its CSS changes, never its place in the document, because an iframe that moves reloads and the track would start over. For the same kind of reason, while someone listens each provider's player is made once and handed every track of that provider in turn (YouTube's `loadVideoById`, the SoundCloud widget's `load`), and the other provider's player is paused and hidden: Chrome does not start a video in a frame that is new to a hidden tab until the tab is shown, so a new iframe per track left a background tab silent from the second track on. A session that starts on SoundCloud makes the YouTube player at once and plays a moment of the next queued YouTube track in it, muted and hidden, so that its frame has played before the tab can be hidden.

`stations` names each station. `station_state`, `station_settings` and `stream_watch` hold one row per station, keyed by `station_id`. The main station's id is fixed by the migration that created `stations` and is `MAIN_STATION_ID` in `src/server/stations.ts`. Queue items, rotation seats and rules each belong to one station, and every queue transition names the station it acts on. A station's owner and mods can take it off air (`station_state.on_air`): it then refuses requests, playlist imports and queue moves with `STATION_OFF_AIR`, lets the track playing finish, and starts nothing after it. Waiting queues keep their place, and going back on air starts the next track straight away. Both switches are written to the moderation log. Someone a site admin has whitelisted creates a station on `/stations`, becomes its owner, and runs it from `/admin?station=:slug`, which shows an owner the Station and OBS tabs and keeps the site's own tabs for site admins. `MAX_STATIONS_PER_OWNER` in `src/server/stations.ts` is one, and is the only thing to change to allow more. A new station starts with the default settings, no rules, and no stream. `docs/plans/stations.md` is the plan for the rest.

A station is addressed by its slug. Routes that belong to one station sit under `/api/stations/:slug`, and the main station is `main`. Routes keyed by a queue item or a rule stay where they are and find the station from the item. The station socket names its station when it connects (`?station=`), so listener counts, skip ratios and change notices are all per station; a socket naming a station that does not exist is closed with code 4404, which the browser does not retry. The station page also writes to its socket, one message only: `{ type: 'presence', listening }`, whether its signed-in listener is playing (snoozed counts) and lets it show ("Show me as listening", kept in the browser). The API keeps that flag with the socket in memory, never in the database or the logs, and serves the names at `GET /api/stations/:slug/listeners` for Glorp; the revision carries a tag of them. A ping every 30 s closes sockets that stopped answering, and their presence with them. Each station follows its own destiny.gg channel in `stream_watch`. One chat socket serves all of them, because every chat event says what its user is watching: the tracker keeps a roster per followed channel and feeds each frame to all of them, and the watcher overlay is pushed the snapshot of the station its URL names. An owner's saved overlay look stays theirs rather than the station's, since the overlay URL already names the station. The site serves stations other than the main one at `/s/:slug` from one generated page, and a page with no station of its own, such as history or playlists, queues into the station the listener is tuned to (`users.tuned_station_id`, the main station when unset). Queueing at a station, moving a queue to it, and creating it all tune the listener in; a station page tuned elsewhere offers "Tune in here", which is a plain switch with nothing waiting and the queue move otherwise, so a listener is never tuned to one station and queued in another. Being tuned in is listening. Being in a station's rotation is separate and explicit, the way QueUp had it: adding tracks, from the station page, history or a playlist, only fills the listener's own queue, and a seat in `station_seats` comes from Join queue (`PUT /api/stations/:slug/queue/seat`), taken at the back. Leave queue (`DELETE` on the same route) gives it up. Either way the listener keeps listening and keeps their own queue in order, and a track of theirs already playing finishes. Joining needs something queued, since the rotation plays from that queue and lets go of anyone whose queue runs out, as it always has. A queue move keeps someone in the queue if they were in the old station's, at the back of the new one's. A station's mods can kick someone from the queue (`POST /api/queue/:id/kick`, with a reason, logged as `kick_from_queue`): the same as their pressing Leave queue, with `users.queue_notice` set so their next snapshot tells them, once. Someone away from the station for too long leaves the same way (see Away seat holders below). The Listen tab goes back to the station this browser last opened.

Queue transitions take a Postgres transaction-scoped advisory lock keyed by the station, so stations never wait on each other. A partial unique index also prevents two queue items in one station from holding `playing` status. The server clock checks every station once per second, marks an expired item as played, selects the next request, revalidates its media metadata, and starts it from one server timestamp.

The browser computes playback position as:

```text
server-adjusted current time - queue item started time
```

Players seek when drift exceeds 2.5 seconds and check drift every 10 seconds.

## The DJ rotation

Everyone keeps their own queue, ordered by `queue_items.position` and as long as they like. The station plays across those queues rather than through one shared list.

A `station_seats` row is a place in one station's rotation, numbered from the `dj_rotation_seq` sequence, and exists only while its holder has something waiting there. It is keyed by user, so a listener queues in one station at a time: queueing elsewhere while holding a seat is refused with `QUEUED_ELSEWHERE`, and the station page then offers to move the queue. `planQueueMove` says what would come along and what the new station would refuse, checked by the same `assertAdmissible` a request goes through; `moveQueue` moves the rest in order to the back of the new station's rotation and drops the refused tracks with a notice saying why. A track already playing in the old station finishes there. Queueing a track while holding no seat takes one at the back. The next track is always the front seat's lowest position.

A finished track sends its requester to the back if they still have something waiting, and otherwise gives up their seat until they queue again. Cycling deliberately happens when the turn **ends**, not when it starts: someone whose queue is briefly empty would otherwise leave the rotation and rejoin an empty back, taking two turns in a row. Because the playing DJ still holds their seat, the station queue sorts them last for display, which is where they are about to be.

The station queue shows one track per person in turn order. A listener's own queue comes down separately in `myQueue`, where they can reorder it or take a track back out before it plays. Withdrawing records no moderation action, refuses anything that is already playing, and gives up the rotation seat when it was the last queued track, the same as finishing one. It takes a selection as well as one track (`POST /api/queue/withdraw`), in one transaction and all or nothing: a selection holding anything that is not the caller's own waiting track removes nothing. On the page, clicking the empty part of a row selects it, Ctrl or Cmd adds one, and Shift reaches from the last one clicked (`src/components/selection.ts`).

A listener's own reorder names a block of their tracks and the place it goes among the rest (`PATCH /api/queue/order`, `{ ids, to }`): the move buttons send a block of one, and a drag sends the selection when the dragged row is in it. All of them must be theirs and waiting, or nothing moves; the server renumbers `queue_items.position` for their whole queue in one statement. Dragging is `@dnd-kit` (`src/components/SortableRows.tsx`, shared with the playlist editor), by a handle on each row, so it works by touch and from the keyboard. It moves positions only, never a seat, so the listener's turn stays where it was and the new top track is what plays on it.

A station's mods and owners can reorder its queue. This renumbers `station_seats`, not anyone's private track positions. The current DJ's next turn stays last until the playing track ends, preserving one turn per person. Both queue controls support moving one step or straight to the top or bottom.

### Away seat holders

A seat holder is away from a station when they have no signed-in listening socket open on that station (the station page or the listen embed; a socket on another station doesn't count) and `users.last_seen_at` is older than the station's away grace (`station_settings.away_grace_minutes`, 1 to 60, default 5). `last_seen_at` moves on whenever they load any station's snapshot, which the station page does at least every 15 s and Glorp's card does on each poll, so it says they are on the site; the socket says they have this station open. The sockets are in the API process's memory (`server/connections.ts`), which hands `src/server/presence.ts` a function that names them; `awaySeatHolders` in `src/server/station.ts` puts the two together.

When the rotation picks the next turn (`nextQueuedRow`, whenever nothing is playing), away seats sort after present ones, so the front present seat plays. A passed-over seat keeps its `seq`: it stays at the front and plays next as soon as its holder is back, and nothing else about the rotation changes, since cycling still happens only when a turn ends. When every waiting seat is away, the front one plays as it would with nobody away, rather than the station falling silent while tracks wait: listeners without a seat still hear something, and removal clears the seats in time. Nothing is stored about being passed over.

Away past the station's removal time (`away_removal_minutes`, default 30, counted from `last_seen_at` like the grace, so it is 0 for never or between the grace and 240), the seat is given up as though they had pressed Leave queue: their own queue keeps its tracks, and `users.queue_notice` tells them "You were away, so you left the queue. Join again to get a turn." on their next snapshot. The API checks this every 30 s (`sweepAwaySeats`, one read of the stale seats across every station), not per request and not at turn changes, so a station with nothing changing still lets go of them; the delete re-checks `last_seen_at` under the station lock in case they just came back. The same sweep moves the revision of any station whose away marks changed, so the "away" mark in the station queue (`queue[].away` in the snapshot) and revision pollers catch up. Nothing is written to the moderation log: it records what a person did (`actor_user_id` is required), and the station's other automatic removals, the playback check's, aren't logged either. Both times are station settings, edited in the admin Station tab and logged with the other settings changes (`update_settings`); the server checks the removal against the stored grace when only one of them changes, and a check constraint holds the same ranges.

#### Keep my spot

Away covers someone who closed the station. Someone who left it open and walked off is idle instead, and the station asks them before their turn.

Activity is recorded on the server only, from requests that change something for the person: votes, saving a track to a playlist, skipping their own track, queue actions (requests, from the history or a playlist too, withdrawing, reordering, shuffling, joining or leaving a seat, tuning in, queue moves, and a mod's reorder of the station queue), playlist edits (create, rename, delete, add, remove, reorder, import), and answering the question. The routes carry one middleware, `countsAsActivity` in `src/server/app.ts`, which calls `recordActivity` in `src/server/station.ts` after a request that went through (a failed one doesn't count) and sets `users.last_active_at`. Reads never count, the snapshot and the revision included, nor the station socket, and nothing that stays in the browser reaches the server at all (volume, pause, snooze). The page watches nothing: no pointer, keys, focus or scrolling.

A station may also count chat (`station_settings.count_chat_activity`, off by default, "Count chat messages as activity" in the Station tab). The stream watch's chat follower (`watchers.ts`, `dgg-chat.ts`) then tells `src/server/chat-activity.ts` the nick of each live public message (`MSG`, not the backlog sent on connect), and it keeps the time of the last one, in the API process's memory, only for people holding a seat in a station that counts chat: the list of their names is refreshed with the stream watch every 15 s, and anyone else is dropped. No message text is kept, nothing is written to the database or the logs, and it is gone on a restart. Someone holding such a seat is a reason to hold the chat socket, as a followed channel with watchers is. The station page says "Chatting in destiny.gg counts as being here" under Up next while it is on.

Their last activity is the later of the two. The check (`askNextIfIdle`, run by the clock) happens while the playing track has its last minute to go (`STILL_HERE_LEAD_SECONDS`): whoever the rotation would play next, leaving out whoever is playing now, who is not away and whose last activity is older than the station's AFK time (`afk_minutes`, default 60, 10 to 240, 0 for never) is asked, which sets `station_seats.still_here_asked_at` and moves the revision. The last minute rather than the turn itself, so an answer keeps this turn instead of the next. A track that ends early, by a skip, can bring a turn on before anyone was asked; `startNextTrack` then asks as the turn starts.

An unanswered question passes over the seat like away does, keeping its `seq`, so the next one here plays. The question stays open for the station's answer time (`still_here_answer_minutes`, default 2, 1 to 10), and is in the person's own snapshot as `stillHere: { expiresAt }`; the station page and Glorp's radio card both show it with a Keep my spot button and the seconds left. The turn is held only while the track before plays: when it ends with the question still open, the next one here plays and they keep their seat. Run out, the question becomes a pass-over like an away person's: the seat holder is marked away in the station queue (the 30 s sweep moves the revision) and keeps their seat and tracks. They lose the seat once the station's removal time (`away_removal_minutes`, default 30, 0 for never) has passed since the question ran out, page open or not, unless they answered or did anything that counts (chat included where it counts) since being asked: the same 30 s sweep gives it up as Leave queue would, with the same `queue_notice`, re-checking under the station lock that the question is still unanswered. Someone away with no page open keeps the rule above, counted from `last_seen_at`, and with the check off (AFK time 0) nobody is asked, so only that rule applies. Answering (`POST /api/stations/:slug/queue/still-here`), or any other activity, any time later clears the column and moves the revision; they are back at the front and play next. A chat message after the question answers it too, without writing anything: `unansweredPrompts` compares the remembered time with `still_here_asked_at`.

The two compose: someone away is never asked, being passed over already; with everyone waiting away or asked, the front seat plays anyway, as it does when everyone is away, and someone idle is not asked at their turn when nobody else is here to play instead. All three are station settings in the Station tab, checked on the server and by check constraints, and logged with the other settings changes.

## Identity and permissions

The local user key is Destiny's stable `userId`, not the username. Each login refreshes username, status, roles, and features.

Roles live in the database, at two levels. `users.role` is site-wide and is listener or admin. Running a station is a station role in `station_members`: an `owner` changes the station's settings, rules, stream and overlays and picks its moderators, and a `mod` blocks tracks, skips the current one, reorders the station queue, and edits the station's rule lists. A site admin acts as an owner in every station without a membership row. `users.can_create_stations` is the whitelist of who may create a station, and only a site admin changes it. Names in `ADMIN_DGG_USERNAMES` are root admins, and the API refuses to demote them.

A route that acts on a queue item or a rule is judged by the station that item or rule belongs to, not by a station named in the request, so moderating one station never reaches into another. The server, the exports, the archive, the moderation log and the people list stay with site admins.

Sign-in grants exactly one role, admin, and only to a configured root admin. Destiny's own `ADMIN` and `MODERATOR` roles are read from the identity and stored, but not acted on: no login has yet delivered either, so the mapping was never confirmed and is off until it can be. Signing in never overwrites a role granted inside the radio.

Team is read from how someone talks in Destiny chat rather than from OAuth, which never delivered a team flair. The `features` array itself arrives populated, and username colours are read straight out of it, so the mechanism was never the problem: `flair35` and `flair36` simply never appear in it, which may mean team is not expressed as a flair at all. On the first sign-in, and on request from your own profile at most once a day, `polecat.me` is asked how many times that username has said each counted word. Someone whose yee and pepe messages are at least three quarters one way takes that side; anyone more mixed, or silent, has none. Team never affects permissions.

Usernames are coloured the way Destiny chat colours them, from the flairs in the
OAuth `features` array. Which flair wins is decided by the source order of the
upstream stylesheet rather than by anything explicit; `flairs.md` covers the
trap in that. The winner is resolved once at sign-in and stored on
`users.flair`.

The same pass counts nine dancing and music emotes, and the most used one becomes that person's avatar wherever a name appears. Every raw count is kept in `user_chat_counts` rather than only the two values derived from it, so a surprising team or emote can be read back instead of guessed at.

That is eleven requests per person against an API allowing sixty a minute, which shapes the design: checks run one at a time process-wide, they stop rather than wait when a window is exhausted, and the first one runs *behind* the login instead of in front of it. A chat search that is slow or down must never be why nobody can sign in, so a failed check leaves the stored counts alone and the person keeps whatever they had, defaulting to the `MMMM` emote until a check succeeds.

The app discards Destiny access and refresh tokens after fetching user info. It issues an independent random 30-day session token, stores only its SHA-256 hash, and sends the token in an HTTP-only cookie. State-changing endpoints enforce the configured frontend origin.

Destiny redirects to `/auth/callback` on the frontend, which posts the code to the API. The registered redirect is therefore tied to the stable public site rather than to wherever the API happens to run.

## Rules

A rule belongs to one station and is a named reason that station's mods can block something. A `blocklist` rule accumulates the tracks and artists that broke it, so blocking a song under one teaches the station that rule. The station's owner alone creates, edits, reorders, disables, and deletes its rules; its mods add to and remove from the lists. An `advisory` rule keeps no list and exists to be read on the player.

`rule_entries` is unique on rule, provider, entry type, and provider ID, so one track can be listed under several rules and the station names every reason it was rejected. An `artist` entry covers a whole catalogue by provider artist ID; a collaboration released under someone else's channel needs its own `track` entry.

A station can also follow another station's rule (`rule_follows`): the rule is then enforced there exactly as its home station keeps it, tracks blocked later included, and the follower cannot edit it. Copying a rule instead makes an independent rule of the station's own from that list. Who may edit a list is asked of the rule, not of a station role: the home station's owner and mods, anyone granted it by name, and the owner and mods of a station granted it (`rule_editors`). Blocking under a rule drops the covered tracks waiting in every station that enforces it. Every add and remove on a list is logged in `rule_changes` with who made it, and the home station's owner can undo any logged change once.

`rules.position` holds the order admins arrange, and the admin list and the player both read it, so the station can lead with the rule that matters most. A reorder sends the whole list and is refused unless it names every rule, so a rule created or deleted in another tab cannot half-apply an order built from a stale list.

Switching a rule off hides it from listeners and stops it being enforced while keeping its list, so it can be paused and restored.

## Repeat cooldown

`station_settings.repeat_cooldown_seconds` is how long the station waits before the same track can be requested again. It defaults to 90 minutes and a database check keeps it between five minutes and 30 days, which is what the admin form offers as minutes, hours, or days.

The clock starts at `queue_items.started_at`, not at the end of a track. A skipped song therefore counts as played, so downvoting something is not a way to queue it again straight away. A repeat is matched by provider and provider media ID through the `media` row, so the same video submitted under a different URL form is still the same track.

`enqueueMedia` checks the window after the active-duplicate check, which keeps `ALREADY_QUEUED` for a track that is still waiting or playing and `TRACK_RECENTLY_PLAYED` for one that already had its turn. `startNextTrack` runs the same check with its own candidate excluded, so raising the cooldown while a request waits drops it at playback time rather than letting it through. Both call one helper, which takes an optional current time so the boundary can be tested exactly rather than approached with sleeps.

## Personal playlists

`playlists` and `playlist_items` hold a private, ordered library per listener. Every query names both the playlist and the owner, and a playlist belonging to someone else answers the same `PLAYLIST_NOT_FOUND` as one that does not exist, so the API never confirms that another listener's playlist is there.

`playlist_items` stores only a `media` reference and a position. Nothing about a track is copied, so a title or artwork refreshed by a later lookup appears in every playlist holding it. The composite primary key on playlist and media makes saving and removing idempotent and rules out the same track twice in one playlist. Membership changes lock the playlist row first, so two tabs cannot claim one position or push the 50-track limit past itself.

Saving is deliberately not admission. It runs no duration check, blocklist check, repeat cooldown, or active duplicate check, so a blocked or recently played song stays saved and can be queued once the station allows it again. The heart control on the player and on history saves an existing `media.id` and asks no provider anything. Pasting a link or saving a search result from the playlists page goes through `resolveMediaForLibrary`, which looks the track up and stores it: an unknown link has no title, artist, or duration until a provider answers for it. A link naming a whole YouTube playlist or SoundCloud set takes `resolvePlaylistForLibrary` instead, which lists its tracks, warms them through one parallel inspection, and stores each one; the caller reports the tracks a provider could not describe and stops storing once the 50-track limit is reached rather than failing the whole import. Both paths read the inspection rather than the admission view, so a track that is region blocked, age restricted, or not embeddable still saves. Only a link a provider cannot describe at all fails, because there is nothing to save.

Every listener also has a built-in Liked playlist (`playlists.kind = 'liked'`), made the first time their playlists are listed. The heart beside a track puts it in Liked or takes it out with one click; the arrow beside the heart opens the picker for the others. Liked can't be renamed or deleted, and names only have to be unique among a listener's own playlists. A playlist holds up to `MAX_PLAYLIST_TRACKS` (5,000). The playlist page reads it 200 at a time (`GET /api/playlists/:id?offset=&limit=`), and a move (`PATCH /api/playlists/:id/order`) names the tracks and the place counted from the top where they go, written in one statement. Rows are selected the way the listener's own queue is (`src/components/SortableRows.tsx` holds what both share); a selection moves as one block in playlist order, is taken out with `POST /api/playlists/:id/tracks/remove`, all or nothing, or is added to the queue by the same background job as the whole playlist, given its `mediaIds`.

Queueing goes back through `enqueueMedia`, the same function a pasted link uses; no playlist route writes to `queue_items` itself. A whole playlist, saved or a provider's, is added by a background job in the API process (`src/server/queue-jobs.ts`). It leaves out what the listener already has queued or playing, then works fifty tracks at a time: one batched lookup, then each track through `enqueueMedia`, so they appear in the queue as they're checked. Its progress is the snapshot's `addingJob`, shown under the menu on every page. Dismissing the finished message (`DELETE /api/queue/job/:id`) makes the process forget the job, so it stays gone after a reload and on the listener's other devices. Lookups that miss the cache count against a daily allowance (`src/server/lookup-usage.ts`): 500 for a listener, 1,000 for a station's owner or mod or a site admin. An add that would use half or more of what is left is confirmed first (`?confirm=1`), and a job that runs out stops with "Added N. You can add the rest tomorrow." Jobs live in the one process; a restart drops the running one but not what it added, and adding the playlist again carries on. Every uncached lookup, single requests included, is written to `lookup_usage` per listener and day with its estimated YouTube units, and the admin Server tab shows today against the 10,000-unit budget. Only a queue action bumps the station revision and broadcasts: renaming, saving, reordering, and deleting are private and never reach the station socket.

## Media lookups

The queue stores provider IDs rather than trusting arbitrary embed markup.

YouTube validation reads metadata from `videos.list`. The region check inspects `contentDetails.regionRestriction` against the station's `targetCountry`; `regionCode` cannot be combined with an ID lookup. That `targetCountry` is chosen from YouTube's own `i18nRegions` list rather than typed as an ISO code, because that list is the set of countries its checks recognise, and it is shorter than the ISO table. The backend also checks embedding, age restriction, processing and privacy state, live status, and duration.

A SoundCloud track whose `policy` is `BLOCK` or that is not streamable is refused as `SOUNDCLOUD_NOT_STREAMABLE`; one whose `policy` is `SNIP` (a paywalled track that streams only a 30-second preview signed out) as `SOUNDCLOUD_PREVIEW_ONLY`. Both still show in search and still save to a playlist, like any playback issue.

SoundCloud's documented API now requires a paid subscription, so `soundcloud.ts` talks to the same `api-v2` endpoints the website uses and discovers the public web client ID itself. That ID rotates, and the library only looks one up when it holds none, so a `401` forces a fresh one and retries once.

YouTube search goes through `youtubei.js`, which calls YouTube's own web API (InnerTube) signed out and spends no Data API quota. One client is made on the first search and shared; it fetches no JS player (search needs none, only playback deciphering does) and is dropped after a failed search or after 12 hours, so the next search starts a fresh session. Each request has an 8-second timeout. Live streams, upcoming premieres and anything without a length are left out. This is an unofficial interface, so the adapter treats failures as temporary (`SEARCH_FAILED`) and keeps them separate from validation. `YOUTUBE_SEARCH=data-api` switches to the Data API instead: `search.list` (`type=video`, `videoEmbeddable=true`) and one `videos.list` for lengths, live state and HD/SD, 100 + 1 units a search, recorded in `lookup_usage`. It is a manual switch, not a fallback. SoundCloud and YouTube searches run together; one provider can still return results if the other fails. youtubei.js can also search channels (`type: 'channel'`), which the old `@distube/ytsr` could not; blocking a channel still goes through one of its videos.

Each result carries a quality mark, as a stand-in for how good the upload sounds. YouTube's search page marks 4K and 8K itself (in Data API mode the search's own `videos.list` marks every result HD or SD); for the rest one `videos.list` call with `part=contentDetails` per search (one unit, written to `lookup_usage`) says HD (720p or more) or SD. That is all the Data API says about size: the largest resolution itself is only in the player's own format list, one request per video. A SoundCloud result shows the best bitrate among the streams its search lists (`aac_160k` and so on); SoundCloud's own HD mark for a lossless upload is not in what it tells a signed-out search.

Selecting a YouTube result does not trust the search response. It enters the normal request path and calls `videos.list`, which costs one quota unit, before the track is stored. Playlist imports follow the same path for every item. `playlistItems.list` costs one unit per page.

Answers are cached in `media_lookups`, keyed by YouTube video ID or SoundCloud permalink path so URL variants collapse to one entry. A row keeps the metadata, the playback issue if there was one, and the countries YouTube allowed or blocked.

Nothing stored is about one region. `videos.list` returns the whole `regionRestriction`, so a single lookup already answers for every country; the row keeps those lists and the verdict is worked out on each read against the station's current `targetCountry`. Moving the playback region therefore re-reads the same rows instead of asking YouTube about every track again.

How long a row stands:

1. A row recording a playback issue stands for an hour. A video being non-embeddable or age restricted, or a track not streaming, is the kind of answer most likely to change on its own, and an hour is long enough that repeatedly queueing a saved playlist full of unplayable tracks costs one lookup each rather than one per press.
2. Any other row stands for a day, because a track can be pulled, made private, or restricted after it was accepted and neither provider says when. A video blocked in the station's region keeps this ordinary life: nothing about the video is wrong, and its country lists rarely move.

A failed recheck leaves the old row and throws, so the next attempt checks again rather than serving something known to be stale.

Both providers are checked once at insertion and once before playback, but the second check usually hits the cache, so it only reaches a provider for a track that waited more than a day. Runtime player failures are the backstop for a track that breaks in between.

A provider answers two questions at once: what a track is, and whether this station can play it. `inspectMedia` keeps them apart, returning metadata alongside a `playbackIssue` for a video that is not embeddable, is age restricted, is blocked in the playback region, or is a SoundCloud track that will not stream. `lookupMedia` is the admission view over it and throws that issue, so every queue path behaves as before. The personal library reads the inspection directly and saves the track anyway.

An issue is cached alongside the metadata, so a refused track costs one lookup rather than one per attempt, and a cache hit refuses it again rather than letting it through.

The region list has its own cache in `playback_regions`, refreshed after 30 days and replaced wholesale so a country YouTube has withdrawn disappears rather than lingering. A refused request throws and leaves the stored rows alone, so a quota failure keeps serving the previous list instead of emptying the field. It lives in the database rather than in memory so restarting the API does not spend another request.

## Statistics

Votes belong to a queue item, not just a media ID. This preserves how the station responded to each play over time. Nobody may vote on their own request. Enough downvotes skip a track, counted either absolutely or as a share of listeners depending on the station's `skip_mode`.

Jammer score is the sum of received votes across all started requests. The station snapshot returns the top ten users by score, then number of plays.

The most played list counts the same started requests, grouped by media rather than by requester, so a track queued by several people accumulates one total. A skipped play still counts: the station heard it and voted on it.

Every stats and history read takes an optional `?station=<slug>`; without one it covers every station together. The QueUp archive is the main station's past (`archiveCountsFor` in `src/server/stations.ts`), so it counts for the main station and for the site, and is empty for any other station. A station's listener count is the people who have had a track play there, since an account belongs to no station; site-wide it is every account. The station page's Top Jammers counts that station alone.

The public read model is exposed separately from the authenticated station snapshot:

- `/api/stats` returns station totals, the jammer leaderboard, PEPE/YEE/unassigned team totals, and the most played tracks.
- `/api/history` returns completed and skipped tracks, newest first.
- `/api/profiles/:username` returns one listener's request totals, vote averages, and play history. Username lookup is case-insensitive.

The generated `/stats`, `/history`, and `/profile/*` pages consume those endpoints. The 404 page sends profile paths to the single generated profile shell (`SHELLS` in `src/client/paths.ts`), so usernames can be linked directly without generating a page for every listener.

When `reveal_requester` is off, requesters are hidden from listeners across the current track and the queue, revealed on the current track in its closing seconds, and always visible to the station's mods and owners and to the requester themselves.

## Project stage

The station header carries a `beta` badge. `AGENTS.md` treats it as the marker for when stored data starts mattering: while it is present, migrations may drop or rewrite tables.
