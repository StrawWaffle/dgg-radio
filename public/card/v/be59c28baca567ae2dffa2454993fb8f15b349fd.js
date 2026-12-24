// DGG Radio's player card: what the station plays, its votes, saving to playlists,
// a Queue panel (search, add, your queue, up next) and the controls of a station tab
// opened from it. One card for every place that shows the station outside its own
// pages: the Glorp userscript on destiny.gg loads this file with @require, pinned by
// its SHA-256, and the listen embed loads it from the site.
//
// A plain script with no build step, written for old engines (no modules, no
// arrow functions), since a userscript manager evaluates it as it is. It defines
// one global, DggRadioCard. The place that shows the card gives it the requests,
// a log and what the card should do outside itself (DggRadioCard.start's options);
// everything about the page around it (where the card sits, dragging, chat) stays
// with that place.
//
// Class names start with "dgr-". The look is DGG Radio's: flat, 1px lines, a
// dot-matrix display and pixel icons on a 12×12 grid shown at whole multiples.
var DggRadioCard = (function () {
  "use strict";

  // ---- requests
  var RADIO_API = "https://radio-api.strawwaffle.dev";
  // The station's site, and its origin below (RADIO_ORIGIN): DGG Radio's own unless
  // start is given another (site), as a local copy of the site is.
  var RADIO_SITE = "https://strawwaffle.dev/dgg-radio/";
  var RADIO_LOGIN = RADIO_API + "/api/auth/login";
  var RADIO_EVERY = 15000, RADIO_JITTER = 5000; // 15 to 20 s between revision checks
  var RADIO_MAX_WAIT = 5 * 60000; // the longest wait after errors
  var RADIO_WAKE_GAP = 5000; // the page back on screen looks again, but not twice in this long
  var RADIO_SEARCHES = 10; // the API's search allowance: 10 a minute per person

  function radioStationUrl(slug) { return !slug || slug === "main" ? RADIO_SITE : RADIO_SITE + "s/" + encodeURIComponent(slug); }
  /** Retry-After in ms (seconds only, as the API sends it), 0 when absent. */
  function radioRetryAfter(headers) {
    var m = /(?:^|[\r\n])\s*retry-after:\s*(\d+)/i.exec(headers || "");
    return m ? Math.min(3600, +m[1]) * 1000 : 0;
  }
  function radioShort(s) {
    s = typeof s === "string" ? s.replace(/\s+/g, " ").trim() : "";
    return s ? (s.length > 140 ? s.slice(0, 139) + "…" : s) : null;
  }
  /**
   * An answer, read: { status, body (its JSON, or null), error (null, or { code, message }),
   * wait (ms to wait after a 429) }. Refusals are { error: { code, message } }; a body
   * the route couldn't validate (Zod's, which has no code) only comes from a request
   * the bar got wrong, so it gets no message of its own.
   */
  function radioAnswer(status, text, headers) {
    var body = null;
    try { body = text ? JSON.parse(text) : null; } catch (e) { body = null; }
    var out = { status: status, body: body, error: null, wait: status === 429 ? (radioRetryAfter(headers) || 60000) : 0 };
    if (status >= 200 && status < 300) return out;
    var e = body && typeof body === "object" ? body.error : null;
    if (e && typeof e === "object" && typeof e.code === "string") out.error = { code: e.code, message: radioShort(e.message) };
    else out.error = { code: status === 401 ? "AUTH_REQUIRED" : status === 429 ? "RATE_LIMITED" : "HTTP_" + status, message: null };
    return out;
  }
  function radioOk(a) { return !!a && a.status >= 200 && a.status < 300; }
  /** A short line for the listener about a refusal (null: it didn't get through). */
  function radioErrorText(a) {
    if (!a) return "Couldn't reach DGG Radio.";
    if (a.status === 429) return "Too fast for DGG Radio. Try again in " + Math.ceil(a.wait / 1000) + " s.";
    if (a.status === 401) return "Signed out of DGG Radio.";
    if (a.error && a.error.message) return a.error.message;
    if (a.status >= 500) return "DGG Radio couldn't do that just now.";
    return "That didn't work.";
  }
  /**
   * One request to DGG Radio's API from a userscript, with [xhr] the manager's
   * GM.xmlHttpRequest. anonymous is false, so the listener's own DGG Radio session
   * cookie (dgg_radio_session, SameSite=None) goes along; that is how the API knows
   * who votes. Writes say their body is JSON, or the API doesn't read it.
   * Resolves with radioAnswer's reading, or null when the request didn't get through.
   */
  function radioSend(xhr, method, path, body) {
    var headers = { accept: "application/json" };
    if (method !== "GET") headers["content-type"] = "application/json";
    return new Promise(function (resolve) {
      var o = {
        method: method, url: RADIO_API + path, headers: headers, anonymous: false, timeout: 15000,
        onload: function (r) { resolve(radioAnswer(r.status, r.responseText, r.responseHeaders)); },
        onerror: function () { resolve(null); },
        ontimeout: function () { resolve(null); },
      };
      if (body !== undefined) o.data = JSON.stringify(body);
      xhr(o);
    });
  }
  /**
   * One request to DGG Radio's API with fetch, from a page: as [token]'s listener
   * (an embed token, as a bearer token, and never the cookie), or with no token,
   * as the cookie's, unless [cookie] is false (a frame on another site, where the
   * cookie would let that site act for the listener unasked). Resolves as
   * radioSend does.
   */
  function radioFetch(api, method, path, body, token, cookie) {
    var headers = { accept: "application/json" };
    if (method !== "GET") headers["content-type"] = "application/json";
    if (token) headers.authorization = "Bearer " + token;
    var init = { method: method, headers: headers, credentials: token || cookie === false ? "omit" : "include" };
    if (body !== undefined) init.body = JSON.stringify(body);
    return fetch(api + path, init).then(function (r) {
      return r.text().then(function (text) {
        return radioAnswer(r.status, text, "retry-after: " + (r.headers.get("retry-after") || ""));
      });
    }).catch(function () { return null; });
  }
  /** How long until another search fits the allowance; [times] the searches made, oldest first. */
  function radioSearchWait(times, now) {
    var recent = times.filter(function (t) { return now - t < 60000; });
    return recent.length < RADIO_SEARCHES ? 0 : 60000 - (now - recent[recent.length - RADIO_SEARCHES]);
  }
  /** The Queue's search filter: the API's provider, and its label. */
  var RADIO_PROVIDERS = [["all", "All"], ["youtube", "YouTube"], ["soundcloud", "SoundCloud"]];
  /** A result's own player from its provider, to preview it, or null when its link makes none. */
  function radioPreviewSource(result) {
    if (result.provider === "soundcloud") {
      return "https://w.soundcloud.com/player/?url=" + encodeURIComponent(result.url) + "&auto_play=true&visual=false&hide_related=true&show_comments=false&show_reposts=false";
    }
    try {
      var url = new URL(result.url);
      var id = url.hostname === "youtu.be" ? url.pathname.slice(1) : url.searchParams.get("v");
      return id && /^[A-Za-z0-9_-]{6,20}$/.test(id) ? "https://www.youtube-nocookie.com/embed/" + id + "?autoplay=1&rel=0" : null;
    } catch (e) {
      return null;
    }
  }
  /** A link to add, or null for words to search. Bare youtube.com/… and soundcloud.com/… count too. */
  function radioLink(s) {
    s = String(s || "").trim();
    if (/^https?:\/\/\S+$/i.test(s)) return s;
    if (/^(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be|soundcloud\.com|on\.soundcloud\.com)\/\S*$/i.test(s)) return "https://" + s;
    return null;
  }
  /**
   * Keeps the bar up to date. o: revision() and snapshot() (promises of radioAnswer
   * readings), visible(), eager() (load the whole station at every step, for a while
   * after a sign-in link was followed), onSnapshot(answer), onRevision(body) (optional:
   * each revision read, which carries who's listening), onTrouble(answer or null),
   * now(), later(fn, ms), cancel(timer), every() (ms to the next step).
   * While visible() it asks the revision every every() ms, and the station only when
   * that moves or refresh() asks. Hidden, it stops until wake(). Errors wait twice as
   * long each time (at most RADIO_MAX_WAIT), and a 429 as long as its Retry-After.
   */
  function radioPoller(o) {
    var p = { revision: null, timer: null, running: false, busy: false, failures: 0, restUntil: 0, lastAsk: -Infinity, want: false };
    function schedule(ms) {
      if (p.timer !== null) o.cancel(p.timer);
      p.timer = o.later(function () { p.timer = null; step(); }, Math.max(0, ms));
    }
    function failed(a) {
      p.failures++;
      var wait = a && a.status === 429 ? Math.max(a.wait, o.every()) : Math.min(RADIO_MAX_WAIT, o.every() * Math.pow(2, p.failures));
      p.restUntil = o.now() + wait;
      o.onTrouble(a);
    }
    function load() {
      return o.snapshot().then(function (a) {
        if (!p.running) return;
        if (!radioOk(a) || !a.body || typeof a.body !== "object") return failed(a);
        p.failures = 0;
        if (typeof a.body.revision === "number") p.revision = a.body.revision;
        o.onSnapshot(a);
      });
    }
    function step() {
      if (!p.running || p.busy || !o.visible()) return; // hidden: wake() goes on
      var now = o.now();
      if (now < p.restUntil) return schedule(p.restUntil - now);
      p.busy = true;
      p.lastAsk = now;
      var whole = p.want || p.revision === null || o.eager();
      p.want = false;
      var run = whole ? load() : o.revision().then(function (a) {
        if (!p.running) return;
        if (!radioOk(a) || !a.body || typeof a.body.revision !== "number") return failed(a);
        p.failures = 0;
        if (o.onRevision) o.onRevision(a.body);
        if (a.body.revision !== p.revision) return load();
      });
      run.then(null, function () {}).then(function () {
        p.busy = false;
        if (!p.running) return;
        var rest = p.restUntil - o.now();
        schedule(rest > 0 ? rest : p.want ? 0 : o.every());
      });
    }
    return {
      start: function () { if (p.running) return; p.running = true; p.failures = 0; p.restUntil = 0; step(); },
      stop: function () { p.running = false; if (p.timer !== null) o.cancel(p.timer); p.timer = null; p.revision = null; },
      /** Chat is on screen again: look now, unless it looked a moment ago or was asked to wait. */
      wake: function () {
        if (!p.running || p.busy || !o.visible()) return;
        schedule(Math.max(p.lastAsk + RADIO_WAKE_GAP, p.restUntil) - o.now());
      },
      /** The whole station at once (after a write, the panel opening), or straight after the step under way. */
      refresh: function () {
        if (!p.running) return;
        p.want = true;
        if (!p.busy) schedule(p.restUntil - o.now());
      },
      state: p,
    };
  }
  /**
   * How far the track on air is, from the snapshot's start time and duration: [offset] is
   * the server's clock less this one's when the snapshot came. Null without a start or a length.
   */
  function radioProgress(cur, offset, now) {
    if (!cur || !cur.startedAt || !cur.media || !(cur.media.durationSeconds > 0)) return null;
    var start = Date.parse(cur.startedAt);
    if (isNaN(start)) return null;
    var total = cur.media.durationSeconds;
    return { elapsed: Math.min(total, Math.max(0, (now + (offset || 0) - start) / 1000)), total: total };
  }
  /**
   * The station's "Keep my spot?" in the listener's own snapshot (stillHere), or null:
   * open while its time runs (seconds left by the server's clock, [offset] as for
   * radioProgress), passed over after it, when answering still puts them back in turn.
   */
  function radioStillHere(snap, offset, now) {
    var ask = snap && snap.me && snap.stillHere;
    if (!ask || typeof ask.expiresAt !== "string") return null;
    var end = Date.parse(ask.expiresAt);
    if (isNaN(end)) return null;
    var seconds = Math.max(0, Math.ceil((end - now - (offset || 0)) / 1000));
    return seconds > 0
      ? { open: true, seconds: seconds, text: "It's almost your turn. Want to keep your spot?" }
      : { open: false, seconds: 0, text: "You seemed away, so your turn is being passed over. Want to keep your spot?" };
  }
  /** Answers it: [send] is radioWrite (method, path, body), so the sign-in goes along as with every write. */
  function radioKeepSpot(send, slug) {
    return send("POST", "/api/stations/" + encodeURIComponent(slug) + "/queue/still-here");
  }
  /**
   * Where the signed-in listener stands in the room's queue (snap.queue: one track per
   * person, in the order the station reaches them), and roughly how long until their
   * turn: what's left of the track on air and every track ahead of theirs, leaving out
   * those whose turn is being passed over (away). An estimate, since the rotation changes
   * as people join, leave and skip. Null when they aren't in the rotation. Else
   * { playing } while their own track is on air, or { place (1 for next, null when
   * nothing of theirs is waiting), seconds (null when a length isn't known) }.
   */
  function radioMyTurn(snap, offset, now) {
    var me = snap && snap.me;
    if (!me || !snap.inQueue || !snap.onAir) return null;
    var cur = snap.current;
    if (cur && cur.requestedBy && cur.requestedBy.id === me.id) return { playing: true, place: null, seconds: null };
    var queue = snap.queue || [], at = -1, i;
    for (i = 0; i < queue.length && at < 0; i++) if (queue[i].requestedBy && queue[i].requestedBy.id === me.id) at = i;
    if (at < 0) return { playing: false, place: null, seconds: null };
    var left = 0, p = cur ? radioProgress(cur, offset, now) : null;
    if (cur && !p) left = null; else if (p) left = p.total - p.elapsed;
    var ahead = 0;
    for (i = 0; i < at; i++) {
      if (queue[i].away) continue;
      ahead++;
      var d = queue[i].media && queue[i].media.durationSeconds;
      if (left !== null) left = d > 0 ? left + d : null;
    }
    return { playing: false, place: ahead + 1, seconds: left === null ? null : Math.round(left) };
  }
  /** 1st, 2nd, 3rd, 4th, 11th, 21st… */
  function radioOrdinal(n) {
    var t = n % 100, u = n % 10;
    return n + (t >= 11 && t <= 13 ? "th" : u === 1 ? "st" : u === 2 ? "nd" : u === 3 ? "rd" : "th");
  }
  /** radioMyTurn in words: "You're 3rd, in about 12 min". */
  function radioTurnText(t) {
    if (!t) return null;
    if (t.playing) return "Your track is playing";
    if (!t.place) return "You're in the rotation";
    var text = t.place === 1 ? "You're next" : "You're " + radioOrdinal(t.place);
    if (t.seconds === null) return text;
    var m = Math.ceil(t.seconds / 60);
    return text + (t.seconds < 60 ? ", any moment" : ", in about " + (m < 60 ? m + " min" : Math.floor(m / 60) + " h" + (m % 60 ? " " + (m % 60) + " min" : "")));
  }
  /**
   * How long the station's tracks may be: { max, now, people } in seconds, or null when the
   * snapshot doesn't say. Over max one is refused; over now (lower while the people in the
   * queue share the limit) it can be queued, but waits until the queue is smaller.
   */
  function radioLimit(snap) {
    var max = snap && snap.settings && snap.settings.maxDurationSeconds;
    if (!(max > 0)) return null;
    var d = snap.durationLimit || {};
    return { max: max, now: d.seconds > 0 && d.seconds < max ? d.seconds : max, people: d.people | 0 };
  }
  /** A limit as the station's pages write it, m:ss. */
  function radioLimitTime(sec) { return Math.floor(sec / 60) + ":" + ("0" + sec % 60).slice(-2); }
  function radioLimitText(l) {
    return "Tracks can be up to " + radioLimitTime(l.max) + " long." +
      (l.now < l.max ? " With " + l.people + " in the queue it's " + radioLimitTime(l.now) + " for now; longer ones wait until the queue is smaller." : "");
  }
  function radioTooLong(l, sec) { return !!l && sec > l.max; }
  /** What the limit means for a track of [sec] seconds, or null when it fits. */
  function radioLimitNote(l, sec) {
    if (!l) return null;
    return sec > l.max ? "over the " + radioLimitTime(l.max) + " limit" : sec > l.now ? "over " + radioLimitTime(l.now) + " for now, waits" : null;
  }
  // ---- end of requests

  // ---- remote
  // The station's own tab, opened from the card with window.open and controlled by
  // postMessage (DGG Radio's docs/listen-embed.md, "Window mode"). Only messages from
  // the station's site, of a known shape and version 1, count.
  var RADIO_ORIGIN = "https://strawwaffle.dev";
  var RADIO_WINDOW = "dgg-radio"; // the tab's name, so opening again finds it
  var RADIO_REMOTE_LIVE = 60000; // a tab not heard from in this long isn't controlled
  var RADIO_REMOTE_PING = 20000; // asked for its state this often, which keeps it connected
  var RADIO_VOLUME_EVERY = 100; // the slider's volume, at most ten times a second
  var RADIO_STATES = ["idle", "paused", "playing", "error"];

  function radioStr(v, max) { return typeof v === "string" ? v.slice(0, max) : null; }
  /** A message from the station's tab, checked and cut to what the card uses; null for anything else. */
  function radioRemoteRead(data, origin) {
    if (origin !== RADIO_ORIGIN || !data || typeof data !== "object" || data.version !== 1) return null;
    if (data.type === "dgg-radio:hello") return { type: "hello" };
    if (data.type === "dgg-radio:skip-result") {
      if (typeof data.ok !== "boolean") return null;
      return { type: "skip", ok: data.ok, error: data.ok ? null : radioStr(data.error, 140) || "The skip didn't work." };
    }
    if (data.type !== "dgg-radio:state") return null;
    if (RADIO_STATES.indexOf(data.state) < 0) return null;
    if (typeof data.volume !== "number" || !(data.volume >= 0 && data.volume <= 1)) return null;
    if (typeof data.muted !== "boolean" || typeof data.snoozed !== "boolean" || typeof data.canSkip !== "boolean") return null;
    if (data.error !== null && typeof data.error !== "string") return null;
    var t = data.track, st = data.station, track = null, station = null;
    if (t !== null) {
      if (!t || typeof t !== "object" || typeof t.title !== "string" || typeof t.artist !== "string" || typeof t.mine !== "boolean" ||
        (t.provider !== "youtube" && t.provider !== "soundcloud")) return null;
      track = { title: t.title.slice(0, 300), artist: t.artist.slice(0, 300), provider: t.provider, mine: t.mine };
    }
    if (st !== null) {
      if (!st || typeof st !== "object" || typeof st.slug !== "string" || typeof st.name !== "string") return null;
      station = { slug: st.slug.slice(0, 40), name: st.name.slice(0, 80) };
    }
    return { type: "state", state: data.state, station: station, track: track, volume: data.volume, muted: data.muted,
      snoozed: data.snoozed, canSkip: data.canSkip, error: data.error === null ? null : data.error.slice(0, 200) };
  }
  /** Whether a message is the station's business at all: from its site, or of a DGG Radio type. */
  function radioRemoteOurs(data, origin) {
    return origin === RADIO_ORIGIN || (!!data && typeof data === "object" && typeof data.type === "string" && data.type.indexOf("dgg-radio:") === 0);
  }
  /** Why radioRemoteRead turned a message away, for the log; null when it reads. */
  function radioRemoteWhy(data, origin) {
    if (origin !== RADIO_ORIGIN) return "from another site";
    if (!data || typeof data !== "object" || typeof data.type !== "string" || data.type.indexOf("dgg-radio:") !== 0) return "not a DGG Radio message";
    if (data.version !== 1) return "another version";
    return radioRemoteRead(data, origin) ? null : "unknown or malformed";
  }
  /** What the card knows of the station's tab: the window, when it last spoke, its last state. */
  function radioRemote() { return { handle: null, heard: 0, state: null }; }
  function radioRemoteOpen(rem, handle) { if (rem.handle !== handle) { rem.handle = handle; rem.heard = 0; rem.state = null; } }
  function radioRemoteGone(rem) { try { return !rem.handle || rem.handle.closed === true; } catch (e) { return true; } }
  /** Controllable: the tab is open and said something in the last minute. */
  function radioRemoteLive(rem, now) { return !radioRemoteGone(rem) && rem.heard > 0 && now - rem.heard < RADIO_REMOTE_LIVE; }
  /**
   * A checked message [m] from window [source]. Only the tab the card holds counts, except a
   * hello while no tab is live: that's the station's tab after this page reloaded (its opener
   * is still this tab), and is taken as the tab from then on. Says what came, or null.
   */
  function radioRemoteTake(rem, source, m, now) {
    if (!m || !source) return null;
    if (source !== rem.handle) {
      if (m.type !== "hello" || radioRemoteLive(rem, now)) return null;
      radioRemoteOpen(rem, source);
    }
    rem.heard = now;
    if (m.type === "state") rem.state = m;
    return m.type;
  }
  /** One command to the tab; false when there's none to send to. */
  function radioRemoteSend(rem, type, extra) {
    if (radioRemoteGone(rem)) return false;
    var msg = { type: "dgg-radio:" + type, version: 1 };
    Object.keys(extra || {}).forEach(function (k) { msg[k] = extra[k]; });
    try { rem.handle.postMessage(msg, RADIO_ORIGIN); return true; } catch (e) { return false; }
  }
  /**
   * [send] with the latest value at most once every [every] ms: the first at once, the
   * rest when the gap is up, so the last value always goes.
   */
  function radioThrottle(send, every, now, later, cancel) {
    var last = -Infinity, timer = null, value;
    function fire() { timer = null; last = now(); send(value); }
    return function (v) {
      value = v;
      if (timer !== null) return;
      var wait = last + every - now();
      if (wait <= 0) fire(); else timer = later(fire, wait);
    };
  }
  // ---- end of remote

  // ---- display
  // The card's look as data: pixel icons on a 12×12 grid ("#" lit, drawn as squares
  // with crisp edges in currentColor and shown at whole multiples of the grid), and the
  // dot-matrix line's 5×7 font. Capital letters, digits and common punctuation; letters
  // with accents lose them; anything else is a small box.
  var RADIO_UP = [
    "......##....", ".....#.#....", ".....#.#....", "....#..#....", "##.#...####.", "##.#.......#",
    "##.#...####.", "##.#.......#", "##.#...####.", "##.#.......#", "##..#######.", "............"];
  var RADIO_UP_FULL = [
    "......##....", ".....###....", ".....###....", "....####....", "##.########.", "##.#########",
    "##.########.", "##.#########", "##.########.", "##.#########", "##..#######.", "............"];
  /** Turned half way round, as a thumbs down is drawn. */
  function radioTurn(rows) { return rows.slice().reverse().map(function (r) { return r.split("").reverse().join(""); }); }
  var RADIO_PIXELS = {
    up: RADIO_UP, upFull: RADIO_UP_FULL, down: radioTurn(RADIO_UP), downFull: radioTurn(RADIO_UP_FULL),
    heart: [
      "............", "..##....##..", ".#..#..#..#.", "#....##....#", "#..........#", "#..........#",
      ".#........#.", "..#......#..", "...#....#...", "....#..#....", ".....##.....", "............"],
    heartFull: [
      "............", "..##....##..", ".####..####.", "############", "############", "############",
      ".##########.", "..########..", "...######...", "....####....", ".....##.....", "............"],
    chevron: [
      "............", "............", "............", "............", ".#........#.", "..#......#..",
      "...#....#...", "....#..#....", ".....##.....", "............", "............", "............"],
    play: [
      "............", "....#.......", "....##......", "....###.....", "....####....", "....#####...",
      "....#####...", "....####....", "....###.....", "....##......", "....#.......", "............"],
    pause: [
      "............", "............", "...##..##...", "...##..##...", "...##..##...", "...##..##...",
      "...##..##...", "...##..##...", "...##..##...", "...##..##...", "............", "............"],
    // A speaker and the next-track mark: silent until the next track.
    silent: [
      "............", "............", "...#........", "..##..#...#.", "####..##..#.", "####..###.#.",
      "####..###.#.", "####..##..#.", "..##..#...#.", "...#........", "............", "............"],
    minus: [
      "............", "............", "............", "............", "............", "..########..",
      "............", "............", "............", "............", "............", "............"],
    queue: [
      "............", "............", "..........#.", "#######...##", "..........#.", "..........#.",
      "#######...#.", "..........#.", "........###.", "#####..####.", ".......###..", "............"],
    tower: [
      "............", ".#........#.", "#..#....#..#", "#.#..##..#.#", "#.#..##..#.#", "#..#....#..#",
      ".#...##...#.", ".....##.....", "....#..#....", "....####....", "...#....#...", "...#....#..."],
    open: [
      ".......#####", "..........##", ".#####...#.#", ".#......#..#", ".#.....#...#", ".#....#.....",
      ".#...#...#..", ".#.......#..", ".#.......#..", ".#.......#..", ".#########..", "............"],
    plus: [
      "............", "............", ".....##.....", ".....##.....", ".....##.....", "..########..",
      "..########..", ".....##.....", ".....##.....", ".....##.....", "............", "............"],
    x: [
      "............", "............", "..##....##..", "...##..##...", "....####....", ".....##.....",
      "....####....", "...##..##...", "..##....##..", "............", "............", "............"],
    // Moving a track in your queue: to the top (an arrow under a bar), and one place up or down.
    top: [
      "............", "..########..", "............", ".....##.....", "....####....", "...######...",
      "..##.##.##..", ".....##.....", ".....##.....", ".....##.....", ".....##.....", "............"],
    grip: [
      "............", "............", "....#..#....", "............", "............", "....#..#....",
      "............", "............", "....#..#....", "............", "............", "............"],
    // The tower on a 10×10 grid, for chat's tools, whose icons are drawn about 20 px.
    tower10: [
      ".#......#.", "#..#..#..#", "#.#.##.#.#", "#.#.##.#.#", "#..#..#..#", ".#..##..#.",
      "....##....", "...#..#...", "...####...", "..#....#.."],
    // Headphones: how many listen.
    listeners: [
      "............", "....####....", "..##....##..", ".#........#.", ".#........#.", "#..........#",
      "#..........#", "###......###", "###......###", "###......###", ".##......##.", "............"],
    // The tower again on a 16×16 grid, for bigscreen's bar, whose icons are drawn 16 to 18 px.
    tower16: [
      "................", "..#..........#..", ".#...#....#...#.", "#...#......#...#", "#...#..##..#...#", "#...#..##..#...#",
      "#...#......#...#", ".#...#....#...#.", "..#....##....#..", ".......##.......", "......#..#......", "......#..#......",
      ".....######.....", ".....#....#.....", "....#......#....", "....#......#...."],
  };
  RADIO_PIXELS.chevronUp = radioTurn(RADIO_PIXELS.chevron);
  /** An icon's squares as one SVG path: a run of lit pixels in a row is one rectangle. */
  function radioPixelPath(rows) {
    var d = "";
    rows.forEach(function (row, y) {
      var x = 0;
      while (x < row.length) {
        if (row.charAt(x) !== "#") { x++; continue; }
        var n = 0;
        while (row.charAt(x + n) === "#") n++;
        d += "M" + x + " " + y + "h" + n + "v1h-" + n + "z";
        x += n;
      }
    });
    return d;
  }
  function radioPixelSvg(rows) {
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + rows[0].length + " " + rows.length +
      '" fill="currentColor" shape-rendering="crispEdges" aria-hidden="true"><path d="' + radioPixelPath(rows) + '"></path></svg>';
  }

  // 5×7 glyphs, row by row from the top, five columns each ("1" lit).
  var RADIO_FONT = {
    A: "01110100011000111111100011000110001", B: "11110100011000111110100011000111110", C: "01110100011000010000100001000101110",
    D: "11100100101000110001100011001011100", E: "11111100001000011110100001000011111", F: "11111100001000011110100001000010000",
    G: "01110100011000010111100011000101111", H: "10001100011000111111100011000110001", I: "01110001000010000100001000010001110",
    J: "00111000100001000010000101001001100", K: "10001100101010011000101001001010001", L: "10000100001000010000100001000011111",
    M: "10001110111010110101100011000110001", N: "10001100011100110101100111000110001", O: "01110100011000110001100011000101110",
    P: "11110100011000111110100001000010000", Q: "01110100011000110001101011001001101", R: "11110100011000111110101001001010001",
    S: "01111100001000001110000010000111110", T: "11111001000010000100001000010000100", U: "10001100011000110001100011000101110",
    V: "10001100011000110001100010101000100", W: "10001100011000110101101011010101010", X: "10001100010101000100010101000110001",
    Y: "10001100010101000100001000010000100", Z: "11111000010001000100010001000011111",
    0: "01110100011001110101110011000101110", 1: "00100011000010000100001000010001110", 2: "01110100010000100010001000100011111",
    3: "11111000100010000010000011000101110", 4: "00010001100101010010111110001000010", 5: "11111100001111000001000011000101110",
    6: "00110010001000011110100011000101110", 7: "11111000010001000100010000100001000", 8: "01110100011000101110100011000101110",
    9: "01110100011000101111000010001001100",
    " ": "00000000000000000000000000000000000", "-": "00000000000000011111000000000000000", "·": "00000000000000000100000000000000000",
    ".": "00000000000000000000000000110001100", ",": "00000000000000000000011000010001000", "!": "00100001000010000100001000000000100",
    "?": "01110100010000100010001000000000100", ":": "00000011000110000000011000110000000", ";": "00000011000110000000011000010001000",
    "'": "01100001000100000000000000000000000", '"': "01010010100101000000000000000000000", "(": "00010001000100001000010000010000010",
    ")": "01000001000001000010000100010001000", "[": "01110010000100001000010000100001110", "]": "01110000100001000010000100001001110",
    "{": "00010001000010001000001000010000010", "}": "01000001000010000010001000010001000", "<": "00010001000100010000010000010000010",
    ">": "01000001000001000001000100010001000", "&": "01100100101010001000101011001001101", "/": "00000000010001000100010001000000000",
    "\\": "00000100000100000100000100000100000", "+": "00000001000010011111001000010000000", "=": "00000000001111100000111110000000000",
    "_": "00000000000000000000000000000011111", "#": "01010010101111101010111110101001010", "@": "01110100010000101101101011010101110",
    "%": "11000110010001000100010001001100011", "*": "00000001001010101110101010010000000", "$": "00100011111010001110001011111000100",
    "~": "00000000000100010101000100000000000", "|": "00100001000010000100001000010000100", "^": "00100010101000100000000000000000000",
    "`": "01000001000001000000000000000000000",
  };
  var RADIO_GLYPH_MISSING = "00000111111000110001100011111100000";
  var RADIO_FONT_ALIAS = { "–": "-", "—": "-", "−": "-", "‘": "'", "’": "'", "‚": ",", "“": '"', "”": '"',
    "…": "...", "×": "X", "•": "·", "ß": "SS", "Æ": "AE", "Œ": "OE", "Ø": "O", "Ł": "L" };
  var RADIO_DOT = 3; // CSS px from one dot to the next
  var RADIO_STEP = 90; // ms between scroll steps, one column each, as near as whole screen frames allow
  var RADIO_GAP = "      "; // after the text before it comes round again

  /** Text as the display can show it: capitals, accents dropped, look-alike punctuation swapped. */
  function radioDisplayText(s) {
    var t = String(s || "").toUpperCase();
    try { t = t.normalize("NFD").replace(/[̀-ͯ]/g, ""); } catch (e) { /* no normalize: kept as it is */ }
    return t.replace(/[\s]+/g, " ").split("").map(function (c) { return RADIO_FONT_ALIAS[c] || RADIO_FONT_ALIAS[c.toUpperCase()] || c; }).join("");
  }
  function radioGlyph(c) { return RADIO_FONT[c] || RADIO_GLYPH_MISSING; }
  /** The text as columns, each a 7-bit number (bit 0 the top row), with one dark column after each letter. */
  function radioStrip(text) {
    var cols = [];
    Array.from(radioDisplayText(text)).forEach(function (c) {
      var g = radioGlyph(c);
      for (var x = 0; x < 5; x++) {
        var col = 0;
        for (var y = 0; y < 7; y++) if (g.charAt(y * 5 + x) === "1") col |= 1 << y;
        cols.push(col);
      }
      cols.push(0);
    });
    return cols;
  }
  /** The [cols] columns on show from [offset]: going round when [strip] is wider, dark after it when not. */
  function radioWindow(strip, cols, offset) {
    var out = [];
    for (var x = 0; x < cols; x++) out.push(strip.length > cols ? strip[(x + offset) % strip.length] : strip[x] || 0);
    return out;
  }
  /**
   * Paces the scroll on screen frames: each column shows for the same whole number of
   * frames, the number nearest RADIO_STEP at the screen's own frame time (learnt from the
   * frames, so 60, 120 or 144 Hz alike). Stepping on a timer instead lands each step on
   * the next frame after it, 5 then 6 frames apart at 60 Hz, and late whenever the page
   * is busy, which reads as an unsteady speed. [frame](now) answers whether to step.
   * After a stall (a busy page, a hidden tab) it carries on rather than racing to catch up.
   */
  function radioPacer() {
    var p = { last: 0, due: 0, frameMs: 1000 / 60 };
    p.frame = function (now) {
      var dt = p.last ? now - p.last : 0;
      p.last = now;
      // A frame time learnt from ordinary frames only; a stall isn't the screen's rate.
      if (dt > 0 && dt < 50) p.frameMs += (dt - p.frameMs) * 0.1;
      p.due += dt;
      var frames = Math.max(1, Math.round(RADIO_STEP / p.frameMs)), every = frames * p.frameMs;
      // Half a frame early is the same frame: frame times wobble a little either side.
      if (p.due < every - p.frameMs / 2) return false;
      p.due = p.due > 2 * every ? 0 : p.due - every;
      return true;
    };
    p.reset = function () { p.last = 0; p.due = 0; };
    return p;
  }
  /** Cut to the letters [cols] columns hold, ".." at the end when something was cut. For a display that doesn't scroll. */
  function radioTruncate(text, cols) {
    var t = Array.from(radioDisplayText(text)), fit = Math.floor((cols + 1) / 6);
    if (t.length <= fit) return t.join("");
    return t.slice(0, Math.max(0, fit - 2)).join("") + "..";
  }
  /**
   * The lamp: green while the linked tab plays (silent until the next track included: the
   * display says that), amber while it's linked but gone quiet (paused, stopped, or it
   * can't play), grey with no tab.
   */
  function radioLamp(live, st) {
    if (!live || !st) return "off";
    return st.state === "playing" ? "live" : "quiet";
  }
  var RADIO_SILENT_TEXT = "Silent until next track";
  /** What the display shows: the track, or while the linked tab is silent until the next one, that. */
  function radioDisplayLine(trackText, live, st) {
    return trackText && live && st && st.snoozed && st.state === "playing" ? RADIO_SILENT_TEXT : trackText;
  }
  // ---- end of display

  // ---- who's listening
  /**
   * The listeners list from the API, checked: names as given (listening on the site, then
   * watching the station's stream in chat, which a station that follows one adds), a set of
   * all of them in lower case, and a set of the stream watchers alone.
   */
  function radioListeners(body) {
    if (!body || !Array.isArray(body.nicks)) return null;
    function names(list) {
      return (Array.isArray(list) ? list : []).filter(function (n) { return typeof n === "string" && n.length > 0 && n.length <= 64; }).slice(0, 500);
    }
    var site = names(body.nicks), stream = names(body.watching);
    var lower = function (n) { return n.toLowerCase(); };
    var num = function (v, or) { return typeof v === "number" && isFinite(v) && v >= 0 ? Math.floor(v) : or; };
    // The counts take each person once (DGG Radio's "Who's listening"): `site` has the page
    // open, named or not; `stream` watches the stream and isn't on the site.
    var onSite = num(body.site, site.length), onStream = num(body.stream, stream.length);
    return {
      names: site.concat(stream), set: new Set(site.concat(stream).map(lower)), watching: new Set(stream.map(lower)),
      nicks: site, watchers: stream, site: onSite, stream: onStream, count: num(body.count, onSite + onStream),
    };
  }
  /** "a, b and c", or the first few and how many more. */
  function radioNameList(list) {
    var shown = list.slice(0, 12), rest = list.length - shown.length;
    if (rest > 0) return shown.join(", ") + " and " + rest + " more";
    return shown.length > 1 ? shown.slice(0, -1).join(", ") + " and " + shown[shown.length - 1] : shown[0] || "";
  }
  /** Who is with a station, in full, for the count's tooltip: the same words as the station page's. */
  function radioListenersSummary(l, station) {
    var lines = [l.count + " with " + station];
    var unnamed = Math.max(0, l.site - l.nicks.length);
    var onSite = l.site + " on the site";
    if (l.nicks.length) onSite += ": " + radioNameList(l.nicks);
    if (unnamed) onSite += (l.nicks.length ? ", and " : ": ") + unnamed + " not named (signed out, paused, or not shown as listening)";
    lines.push(onSite);
    if (l.watchers.length) {
      var both = l.watchers.length - l.stream;
      lines.push(l.stream + " watching its stream in destiny.gg chat: " + radioNameList(l.watchers) + (both > 0 ? " (" + both + " of them also on the site, counted once)" : ""));
    } else lines.push("Nobody watching its stream in destiny.gg chat");
    return lines.join("\n");
  }
  // ---- end of who's listening

  // ---- the card
  function radioIcon(name, filled) {
    var rows = RADIO_PIXELS[filled && RADIO_PIXELS[name + "Full"] ? name + "Full" : name];
    var s = document.createElement("span");
    s.className = "dgr-svg";
    s.setAttribute("aria-hidden", "true");
    s.innerHTML = radioPixelSvg(rows);
    return s;
  }

  // The station's look (DGG Radio's global.css), kept to the card, its picker and its
  // panel: flat, 1px lines, no shading. Its fonts come from Google Fonts unless the page
  // has them (start's fonts: false); they're asked for only once the card is on, and
  // the system's monospace stands in until then. Where the card sits on the page is the
  // page's business: this only draws it.
  var RADIO_FONTS = "https://fonts.googleapis.com/css2?family=Share+Tech+Mono&family=VT323&display=swap";
  var RADIO_CSS =
    ".dgr{--r-surface:#18191b;--r-raised:#1f2023;--r-line:#26282c;--r-line-strong:#43484e;--r-hover-line:#5c626a;--r-input:#0d0e10;" +
    "--r-text:#edeef0;--r-muted:#777b84;--r-faint:#5b5f67;--r-accent:#0090ff;--r-accent-hover:#33a6ff;--r-accent-soft:#70b8ff;--r-accent-bg:#0d2847;" +
    "--r-success:#1fd8a4;--r-success-bg:#0f2e22;--r-success-line:#1b5745;--r-danger:#ff9592;--r-danger-bg:#3b1219;--r-danger-line:#72232d;--r-amber:#ffc53d;" +
    "--r-youtube:#ff4057;--r-soundcloud:#ff6a21;" +
    "--r-display:'VT323','Share Tech Mono',ui-monospace,monospace;--r-mono:'Share Tech Mono',ui-monospace,'Cascadia Mono',monospace;" +
    "color:var(--r-text);font-family:var(--r-mono);font-size:14px;line-height:1.25}" +
    ".dgr,.dgr *{box-sizing:border-box}" +
    // The card itself; the page places it. Its pickers and popovers sit against it, above, or below with is-below.
    "#dgr-card{position:relative;padding:8px;border:1px solid var(--r-line-strong);border-radius:8px;background:var(--r-surface);user-select:none;-webkit-user-select:none}" +
    "#dgr-card[hidden],#dgr-queue[hidden]{display:none}" +
    "#dgr-card.is-compact{padding:6px 8px;border:0;border-radius:0}#dgr-card.is-compact .dgr-actions{margin-top:0}" +
    ".dgr-head{display:flex;align-items:stretch;gap:6px}" +
    ".dgr-grip{flex:none;display:flex;align-items:center;justify-content:center;width:12px;margin-left:-2px;color:var(--r-faint)}" +
    // The dot-matrix display: what plays, and under it the requester, the time and the link lamp.
    ".dgr-lcd{flex:1;min-width:0;padding:6px 7px 4px;border:1px solid var(--r-line);border-radius:6px;background:#0a0f16}" +
    ".dgr-dots{height:21px;overflow:hidden}.dgr-dots canvas{display:block}" +
    ".dgr-sub{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:4px;color:var(--r-muted);font-size:11.5px;letter-spacing:.04em;white-space:nowrap}" +
    ".dgr-req{min-width:0;overflow:hidden;text-overflow:ellipsis}.dgr-req b{font-weight:400;color:var(--r-accent-soft)}" +
    ".dgr-clock{flex:none;font-variant-numeric:tabular-nums}" +
    ".dgr-count{flex:none;display:inline-flex;align-items:center;gap:4px;color:var(--r-muted);font-variant-numeric:tabular-nums;cursor:pointer}.dgr-count:hover{color:var(--r-text)}.dgr-count[hidden]{display:none}" +
    ".dgr .dgr-lamp{flex:none;gap:5px;height:18px;margin:0 -4px 0 0;padding:0 4px;border-color:transparent;background:transparent;color:var(--r-faint);font-size:11.5px;letter-spacing:.04em}" +
    ".dgr .dgr-lamp:hover:not(:disabled){border-color:var(--r-line-strong);background:transparent}" +
    ".dgr-lamp i{width:6px;height:6px;border-radius:50%;background:currentColor}" +
    ".dgr .dgr-lamp.is-live{color:var(--r-success)}.dgr .dgr-lamp.is-quiet{color:var(--r-amber)}" +
    // How far the track is: a thin row of segments.
    ".dgr-seg{display:flex;gap:2px;margin-top:8px}.dgr-seg i{flex:1;height:4px;border-radius:1px;background:#1d2733}.dgr-seg i.is-on{background:var(--r-accent)}" +
    ".dgr-row{display:flex;align-items:center;gap:6px;min-width:0;margin-top:8px}.dgr-row[hidden]{display:none}" +
    ".dgr-gap{flex:1;min-width:0}" +
    ".dgr-row>a{font-size:13px;white-space:nowrap}" +
    ".dgr button,.dgr .dgr-btn{box-sizing:border-box;display:inline-flex;flex:none;align-items:center;justify-content:center;gap:6px;height:30px;margin:0;padding:0 9px;" +
    "border:1px solid var(--r-line-strong);border-radius:6px;background:var(--r-surface);color:var(--r-text);font:inherit;font-size:13px;line-height:1;cursor:pointer;text-decoration:none !important;" +
    "transition:background-color 140ms ease,border-color 140ms ease,color 140ms ease}" +
    ".dgr button:hover:not(:disabled),.dgr a.dgr-btn:hover{border-color:var(--r-hover-line);background:var(--r-raised)}" +
    ".dgr button:focus-visible,.dgr a:focus-visible,.dgr input:focus-visible{outline:2px solid var(--r-accent);outline-offset:2px}" +
    ".dgr button:disabled{cursor:not-allowed;opacity:.5}" +
    ".dgr .dgr-svg{display:inline-flex;flex:none}.dgr svg{display:block;width:12px;height:12px}" +
    ".dgr .dgr-word{font-family:var(--r-display);font-size:18px;letter-spacing:.01em}" +
    ".dgr .dgr-icon{width:30px;padding:0}" +
    ".dgr .dgr-up.is-active{border-color:var(--r-success-line);background:var(--r-success-bg);color:var(--r-success)}" +
    ".dgr .dgr-down.is-active{border-color:var(--r-danger-line);background:var(--r-danger-bg);color:var(--r-danger)}" +
    ".dgr .dgr-vote:disabled{cursor:default}" +
    ".dgr-save{display:inline-flex;flex:none;align-items:stretch}" +
    ".dgr .dgr-heart{padding:0 8px;border-top-right-radius:0;border-bottom-right-radius:0}" +
    ".dgr .dgr-heart.is-saved{border-color:var(--r-danger-line);color:var(--r-danger)}" +
    ".dgr .dgr-more{margin-left:-1px;padding:0 5px;border-top-left-radius:0;border-bottom-left-radius:0}" +
    ".dgr .dgr-more.is-saved{color:var(--r-danger)}" +
    ".dgr .dgr-queue.is-active{border-color:var(--r-accent);color:var(--r-accent-soft)}" +
    // The station selector: its name in the mono face, a pixel chevron, flat; its list against the card.
    ".dgr .dgr-station{flex:0 1 auto;min-width:0;max-width:120px;gap:4px;padding:0 6px;border-color:transparent;background:transparent;color:var(--r-muted);font-size:12px;letter-spacing:.04em;text-transform:uppercase;white-space:nowrap}" +
    ".dgr span.dgr-station{display:inline-block;overflow:hidden;text-overflow:ellipsis;line-height:30px}" +
    ".dgr .dgr-station>span:first-child{min-width:0;overflow:hidden;text-overflow:ellipsis}" +
    ".dgr button.dgr-station:hover:not(:disabled),.dgr .dgr-station[aria-expanded=true]{border-color:var(--r-line-strong);background:transparent;color:var(--r-text)}" +
    ".dgr-stations{position:absolute;right:-1px;bottom:calc(100% + 6px);z-index:1;min-width:180px;max-height:min(18rem,50vh);overflow:auto;padding:4px;" +
    "border:1px solid var(--r-line-strong);border-radius:8px;background:var(--r-surface);box-shadow:0 2px 8px rgba(0,0,0,.45);cursor:default}" +
    ".dgr-stations.is-below{bottom:auto;top:calc(100% + 6px)}" +
    ".dgr .dgr-stations button{display:flex;width:100%;justify-content:space-between;gap:12px;height:28px;padding:0 8px;border-color:transparent;background:transparent;font-size:13px;text-align:left}" +
    ".dgr .dgr-stations button:hover{border-color:transparent;background:var(--r-raised)}" +
    ".dgr .dgr-stations button.is-current{color:var(--r-accent-soft)}" +
    ".dgr-stations small{color:var(--r-faint);font-size:12px}" +
    ".dgr a{color:var(--r-accent-soft)}" +
    ".dgr-notice{display:flex;align-items:flex-start;gap:6px;margin-top:8px;font-size:13px;color:var(--r-danger);cursor:default}" +
    ".dgr-notice>span{flex:1;min-width:0}.dgr-notice.is-info{color:var(--r-text)}" +
    // The room's next track, under the display: one line, cut to fit.
    ".dgr .dgr-nextline{display:flex;width:100%;height:auto;min-height:24px;margin-top:6px;padding:2px 8px;gap:8px;justify-content:flex-start;border-color:var(--r-line);font-size:12px;color:var(--r-muted);text-align:left}" +
    ".dgr-nextline b{flex:none;font-weight:400;color:var(--r-faint);letter-spacing:.05em}" +
    ".dgr-nextline-track{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--r-text)}" +
    ".dgr-nextline-me{flex:none;color:var(--r-accent-soft)}" +
    ".dgr-still{display:flex;align-items:center;gap:8px;margin-top:8px;padding:6px 6px 6px 8px;border:1px solid var(--r-accent);border-radius:6px;background:var(--r-accent-bg);color:var(--r-text);font-size:13px}" +
    ".dgr-still>span:first-child{flex:1;min-width:0}" +
    ".dgr-still-sec{white-space:nowrap;color:var(--r-accent-soft);font-variant-numeric:tabular-nums}.dgr-still-sec:empty{display:none}" +
    ".dgr .dgr-keep{border-color:var(--r-accent);color:var(--r-text)}" +
    ".dgr .dgr-dismiss{width:22px;height:22px;padding:0;border-color:transparent;background:transparent;color:var(--r-muted)}" +
    // The transport: play or pause, silent until the next track, the volume fader, minimise; or how to get them.
    // Pressed stays pressed under the pointer too.
    ".dgr button.dgr-snooze[aria-pressed=true]{border-color:var(--r-accent);background:var(--r-accent-bg);color:var(--r-accent-soft)}" +
    ".dgr-vol{flex:1;min-width:70px;display:flex;align-items:center;gap:8px;color:var(--r-muted)}" +
    ".dgr-vol>span{font-size:10px;letter-spacing:.1em}" +
    ".dgr-vol input{flex:1;min-width:40px;height:16px;margin:0;background:transparent;cursor:pointer;-webkit-appearance:none;appearance:none}" +
    ".dgr-vol input::-webkit-slider-runnable-track{height:4px;border-radius:2px;background:linear-gradient(to right,var(--r-accent) var(--v,50%),#2a2d31 var(--v,50%))}" +
    ".dgr-vol input::-moz-range-track{height:4px;border-radius:2px;background:#2a2d31}.dgr-vol input::-moz-range-progress{height:4px;border-radius:2px;background:var(--r-accent)}" +
    ".dgr-vol input::-webkit-slider-thumb{-webkit-appearance:none;width:8px;height:16px;margin-top:-6px;border:0;border-radius:2px;background:#c9ccd2}" +
    ".dgr-vol input::-moz-range-thumb{width:8px;height:16px;border:0;border-radius:2px;background:#c9ccd2}" +
    ".dgr-remote [hidden]{display:none !important}" +
    ".dgr-remote p{flex:1;min-width:0;margin:0;color:var(--r-muted);font-size:12px}" +
    ".dgr-remote p.is-error{color:var(--r-danger)}" +
    // The lamp's popover: the connection, and its log to copy. Against the card, like the picker.
    ".dgr-pop{position:absolute;left:-1px;right:-1px;bottom:calc(100% + 6px);z-index:1;padding:10px;border:1px solid var(--r-line-strong);border-radius:8px;" +
    "background:var(--r-surface);box-shadow:0 2px 8px rgba(0,0,0,.45);cursor:default;user-select:text;-webkit-user-select:text}" +
    ".dgr-pop[hidden]{display:none}.dgr-pop.is-below{bottom:auto;top:calc(100% + 6px)}" +
    ".dgr-pop>div{display:flex;align-items:flex-start;gap:8px}.dgr-pop p{flex:1;min-width:0;margin:0;font-size:13px}" +
    ".dgr-pop .dgr-pop-x{width:22px;height:22px;padding:0;border-color:transparent;background:transparent;color:var(--r-muted)}" +
    ".dgr-details{max-height:150px;overflow:auto;margin:8px 0;padding:6px;border:1px solid var(--r-line);border-radius:6px;background:var(--r-input);color:var(--r-muted);font:11px/1.35 var(--r-mono);white-space:pre-wrap;word-break:break-word}" +
    // The playlist picker: DGG Radio's dialog, small, against the card (above it, or below
    // when the card is in the window's top half).
    ".dgr-pick{position:absolute;left:-1px;right:-1px;bottom:calc(100% + 6px);z-index:1;max-height:min(24rem,60vh);overflow:auto;" +
    "padding:12px;border:1px solid var(--r-line-strong);border-radius:8px;background:var(--r-surface);box-shadow:0 4px 14px rgba(0,0,0,.5);cursor:default;touch-action:auto;user-select:text;-webkit-user-select:text}" +
    ".dgr-pick.is-below{bottom:auto;top:calc(100% + 6px)}" +
    ".dgr-pick header{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding-bottom:9px;border-bottom:1px solid var(--r-line)}" +
    ".dgr-pick header>div{min-width:0}" +
    ".dgr-pick h2{margin:0;font-family:var(--r-display);font-size:20px;font-weight:400;letter-spacing:.01em;color:var(--r-text)}" +
    ".dgr-pick header p{margin:0;overflow:hidden;color:var(--r-muted);font-size:12px;text-overflow:ellipsis;white-space:nowrap}" +
    ".dgr-pick header button{width:28px;height:28px;padding:0}" +
    ".dgr-list{display:flex;flex-direction:column;padding:6px 0}.dgr-list>p{margin:0;padding:9px 0;color:var(--r-muted);font-size:13px}" +
    ".dgr-list label{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:10px;min-height:36px;margin:0;border-bottom:1px solid var(--r-line);font-size:13px;font-weight:400;cursor:pointer}" +
    ".dgr-list label>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dgr-list small{color:var(--r-faint);font-size:12px}" +
    ".dgr-list em{color:var(--r-muted);font-style:normal}" +
    ".dgr input[type=checkbox]{margin:0;accent-color:var(--r-accent)}" +
    ".dgr-form{padding-top:10px}.dgr-form>label{display:block;margin:0 0 5px;color:var(--r-muted);font-size:12px;font-weight:400}" +
    ".dgr-form>div{display:flex;gap:8px}" +
    ".dgr input[type=text]{flex:1;min-width:0;box-sizing:border-box;height:30px;margin:0;padding:0 8px;border:1px solid var(--r-line-strong);border-radius:6px;background:var(--r-input);color:var(--r-text);font:inherit;font-size:13px}" +
    ".dgr input[type=text]::placeholder{color:var(--r-faint)}" +
    ".dgr-error{margin:9px 0 0;color:var(--r-danger);font-size:13px}" +
    // The Queue: over the whole page, on DGG Radio's dimmed backdrop.
    "#dgr-queue{position:fixed;inset:0;z-index:2147483550;display:grid;place-items:center;padding:16px;background:rgba(0,0,0,.65)}" +
    ".dgr-dialog{display:flex;flex-direction:column;box-sizing:border-box;width:min(30rem,100%);max-width:100%;max-height:calc(100vh - 32px);border:1px solid var(--r-line-strong);border-radius:8px;background:var(--r-surface);overflow:hidden}" +
    // Wider and taller with the window, and the corner drags it to any size.
    "@media (min-width:760px){.dgr-dialog{width:clamp(30rem,52vw,64rem);height:min(48rem,calc(100vh - 32px));min-width:22rem;min-height:18rem;resize:both}}" +
    ".dgr-dialog>header{display:flex;align-items:center;gap:8px;padding:10px 10px 10px 14px;border-bottom:1px solid var(--r-line)}" +
    ".dgr-dialog>header h2{flex:1;min-width:0;margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--r-display);font-size:24px;font-weight:400;letter-spacing:.01em;color:var(--r-text)}" +
    ".dgr-dialog>header h2 small{margin-left:.4em;font-family:var(--r-mono);font-size:13px;color:var(--r-muted)}" +
    ".dgr-dialog>header button{width:30px;padding:0}" +
    ".dgr-scroll{flex:1;min-height:0;overflow-y:auto;scrollbar-width:thin;scrollbar-color:var(--r-line-strong) transparent}" +
    ".dgr-part{padding:10px 14px;border-bottom:1px solid var(--r-line)}.dgr-part:empty{display:none}" +
    ".dgr-part h3{display:flex;align-items:center;gap:8px;margin:0 0 6px;font-family:var(--r-display);font-size:19px;font-weight:400;letter-spacing:.01em;color:var(--r-text)}" +
    ".dgr-part h3 small{font-family:var(--r-mono);font-size:12px;color:var(--r-muted)}" +
    ".dgr-part p{margin:4px 0;color:var(--r-muted);font-size:13px}" +
    ".dgr-part .dgr-error{margin:6px 0}.dgr-part .dgr-ok{margin:6px 0;color:var(--r-text)}" +
    ".dgr-panel-notice{display:flex;gap:6px;align-items:flex-start;margin:0 0 6px;padding:6px 8px;border:1px solid var(--r-danger-line);border-radius:6px;background:var(--r-danger-bg);color:var(--r-danger);font-size:13px}" +
    ".dgr-panel-notice>span{flex:1;min-width:0}" +
    ".dgr-track{display:flex;align-items:center;gap:8px;min-height:36px;border-bottom:1px solid var(--r-line)}.dgr-track:last-child{border-bottom:0}" +
    ".dgr-track>div{flex:1;min-width:0;display:flex;flex-direction:column}" +
    ".dgr-track strong,.dgr-track span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
    ".dgr-track strong{font-weight:400;font-size:13px;color:var(--r-text)}.dgr-track span{font-size:12px;color:var(--r-muted)}" +
    ".dgr-track .dgr-mine{color:var(--r-accent-soft)}.dgr-track .dgr-over{color:var(--r-amber)}.dgr .dgr-adding .dgr-limit{margin:9px 0 6px}" +
    // Your own row in Up next, and one whose turn is passed over.
    ".dgr-next .dgr-track.is-mine{margin:0 -6px;padding:0 6px;border-radius:4px;background:var(--r-accent-bg)}.dgr-next .dgr-track.is-away{opacity:.55}" +
    ".dgr-part p.dgr-turn{color:var(--r-accent-soft)}" +
    // The three lists' tabs, as the Glorp app's: the picked one underlined.
    ".dgr-tabs{display:flex;flex:none;border-bottom:1px solid var(--r-line)}" +
    ".dgr .dgr-tabs button{flex:1 1 0;min-width:0;height:40px;padding:0 6px;border:0;border-radius:0;background:none;color:var(--r-muted);font-size:13px;box-shadow:inset 0 -2px transparent;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:block}" +
    ".dgr .dgr-tabs button:hover:not(:disabled){background:var(--r-raised);color:var(--r-text)}" +
    ".dgr .dgr-tabs button[aria-selected=true]{color:var(--r-text);box-shadow:inset 0 -2px var(--r-accent)}" +
    ".dgr-list[hidden]{display:none}" +
    // What played before: when it started, and its votes.
    ".dgr-past-when{flex:none;font-size:12px;color:var(--r-muted)}" +
    ".dgr-past-votes{display:inline-flex;flex:none;align-items:center;gap:3px;font-size:12px;color:var(--r-faint)}.dgr-past-votes .dgr-svg~.dgr-svg{margin-left:4px}" +
    ".dgr-past .dgr-track.is-skipped strong{color:var(--r-muted)}" +
    ".dgr-part p.dgr-past-more{display:flex;justify-content:center;margin:8px 0 0}" +
    ".dgr-track time{flex:none;font-size:12px;color:var(--r-faint)}" +
    ".dgr-track button{height:26px}.dgr-track .dgr-icon{width:26px}" +
    ".dgr-filter{display:inline-flex;margin-top:8px}.dgr .dgr-filter button{height:26px;padding:0 9px;border-radius:0;font-size:12px}" +
    ".dgr .dgr-filter button:first-child{border-radius:6px 0 0 6px}.dgr .dgr-filter button:last-child{border-radius:0 6px 6px 0}" +
    ".dgr .dgr-filter button+button{margin-left:-1px}.dgr .dgr-filter button[aria-pressed=true]{position:relative;border-color:var(--r-accent);color:var(--r-text)}" +
    ".dgr-results{margin-top:6px}.dgr-results .dgr-track{flex-wrap:wrap}.dgr-results .dgr-track>div{flex-basis:0}" +
    ".dgr .dgr-track a.dgr-icon{display:inline-grid;place-items:center;box-sizing:border-box;height:26px;border:1px solid var(--r-line-strong);border-radius:6px;color:var(--r-muted)}" +
    ".dgr .dgr-track a.dgr-icon:hover{color:var(--r-text)}.dgr .dgr-track button[aria-pressed=true]{border-color:var(--r-accent)}" +
    ".dgr-results .dgr-track>.dgr-preview{display:block;flex:1 0 100%;padding:0 0 8px}.dgr-preview iframe{display:block;width:100%;max-width:480px;border:0;border-radius:6px;background:#000}" +
    ".dgr-preview-youtube iframe{aspect-ratio:16/9}.dgr-preview-soundcloud iframe{height:120px}" +
    ".dgr-yt{color:var(--r-youtube)}.dgr-sc{color:var(--r-soundcloud)}" +
    ".dgr .dgr-primary{border-color:var(--r-accent);background:var(--r-accent);color:#fff}" +
    ".dgr .dgr-primary:hover:not(:disabled){border-color:var(--r-accent-hover);background:var(--r-accent-hover)}" +
    ".dgr-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px;font-size:13px}" +
    ".dgr .dgr-signout{height:26px;padding:0 8px;border-color:transparent;background:transparent;color:var(--r-muted);font-size:12px}.dgr-signout[hidden]{display:none}";

  // ---- the card's state
  // One card per page. opts: what start was given, with the defaults filled in.
  // radio: what the card knows while it's on (see start), null once stopped, so a
  // callback from a card that was stopped (a request answered late) sees radio !== r.
  var opts = null;
  var radio = null;

  function noop() {}
  function guard(where, fn) { return opts ? opts.guard(where, fn) : fn; }
  function el(tag, attrs, children) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === "text") e.textContent = attrs[k];
      else if (k.indexOf("on") === 0) e.addEventListener(k.slice(2), guard(tag + " " + k, attrs[k]));
      else e.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) { if (c) e.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return e;
  }
  function log(text) { try { opts.log(text); } catch (e) { /* the log never breaks anything */ } }
  function logError(e) { return ((e && e.name) || "Error") + ": " + String((e && e.message) || e).slice(0, 100); }
  function logLines() { return opts.logLines(); }
  function copyText(text, button, label) {
    var done = function () { button.textContent = label; };
    var fallback = function () {
      var area = el("textarea", { style: "position:fixed;left:-9999px" });
      area.value = text; document.body.appendChild(area); area.select();
      try { document.execCommand("copy"); done(); } catch (e) { button.textContent = "Couldn't copy"; }
      area.remove();
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fallback); else fallback();
  }
  function radioVisible() { return opts.visible(); }
  function radioCall(method, path, body) { return opts.request(method, path, body); }
  function radioPath(slug, rest) { return "/api/stations/" + encodeURIComponent(slug) + (rest || ""); }
  function radioMe() { return radio && radio.snap ? radio.snap.me : null; }
  function radioOpenText(name, slug) { return slug === "main" ? "Open DGG Radio" : "Open " + name + " on DGG Radio"; }
  function radioStationName() { return radio && radio.snap ? radio.snap.station.name : opts.stationName || "DGG Radio"; }
  function radioTime(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    var h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60;
    return (h ? h + ":" + ("0" + m).slice(-2) : m) + ":" + ("0" + s).slice(-2);
  }
  /** A long nick cut for the display's second line, so the time, the count and the lamp still fit. */
  function radioShortNick(nick) { return nick.length > 12 ? nick.slice(0, 10) + ".." : nick; }
  function radioChanged() { opts.onChange(); }
  function radioMemoryPrefs() {
    var kept = {};
    return { get: function (k) { return kept[k]; }, set: function (k, v) { kept[k] = v; } };
  }

  /**
   * The station picked on the card: the linked radio tab is told to tune to it too
   * (set-station), so listening carries on without a reload, and the page starts the
   * card again on it (onStation), handing over the tab (handOver).
   */
  function radioSwitch(slug) {
    var s = (radioStations.list || []).filter(function (x) { return x.slug === slug; })[0];
    radio.stationsOpen = false;
    if (!s || slug === radio.slug) { renderRadio(); return; }
    if (radioRemoteLive(radio.remote, Date.now())) radioCommand("set-station", { slug: slug });
    opts.onStation(s.slug, s.name);
  }

  /**
   * Puts the card on the page and starts asking the station. Options:
   *   request(method, path, body): one request to the API (path from /api), resolving
   *     with radioAnswer's reading or null when it didn't get through. Required.
   *   doc, win: the page the card goes on (this script's own by default); its station
   *     tab is opened from win, so it's the tab's opener.
   *   docs, wins: other documents and windows to listen on as well (a frame's, when
   *     the card sits on the page around it).
   *   mount(card, panel): puts the card and the Queue panel on the page (by default
   *     both at the end of doc's body).
   *   slug, stationName: the station, and its name until the station answers.
   *   site: the station's site, ending in a slash, where its tab opens and whose
   *     messages count (https://strawwaffle.dev/dgg-radio/ by default).
   *   keep: what a card on another station handed over (handOver), to keep its tab.
   *   signIn: { href, onClick(event) } for the sign-in links; DGG Radio's own sign-in
   *     in a new tab by default; null for none (a page where signing in can't work).
   *   signOut: { text, onClick() }, a button at the foot of the Queue panel while
   *     signed in; none by default.
   *   prefs: { get(key), set(key, value) }, kept between visits: countSplit (the count
   *     shown apart), nextLine (false hides the room's next track under the display),
   *     queueTab (the Queue's tab last picked: next, mine or past).
   *   log(text), logLines(), logTitle: the connection log, its last lines for the
   *     lamp's popover, and the first line of the copied log.
   *   guard(where, fn): wraps every handler (the page's error log); none by default.
   *   visible(): whether the page is on screen.
   *   minimise: a function (true) that hides the card, which shows its minimise
   *     buttons; none by default.
   *   grip: shows a grip at the display's left, for a page that drags the card.
   *   compact: only the row of actions (votes, saving, Queue) and its notices, for a
   *     strip under a player that shows the track itself: no display, no station
   *     tab controls, no station picker.
   *   stationPicker: false hides the station picker (always hidden when compact).
   *   preview: false leaves Preview off the Queue's search results, for a page whose
   *     Content-Security-Policy doesn't let YouTube's or SoundCloud's players in.
   *   fonts: false when the page already has Share Tech Mono and VT323.
   *   popupSite: the site to allow pop-ups for, named when the browser blocks the tab.
   *   onStation(slug, name): another station was picked on the card, or the one shown
   *     was deleted ("main"). The page keeps it and starts the card again on it.
   *   onSnapshot(before, snap): every new snapshot of the station, after the card's own.
   *   onListeners(listeners): who's listening changed (radioListeners' reading).
   *   onChange(): anything the page may show of the card changed (the snapshot, who's
   *     listening, the card shown or hidden).
   *   onLayout(): the card was drawn again or changed size; the page places it.
   *   openQueue(): QUEUE was pressed. Returns true when the page shows the Queue
   *     itself (another frame of the card over the whole page), false to open it
   *     here as usual.
   *   onQueueClose(): the Queue panel was closed.
   *   playStream: { text, title, onClick(key) } for a page that can play the station's
   *     stream itself (key "kick/dggjams"): a button beside Open while it doesn't.
   *   onPreview(playing): a search result's preview opened (true) or closed (false).
   *     The page silences the station for this listener meanwhile; the station
   *     itself plays on.
   * Returns the card's handle (see the end of start).
   */
  function start(o) {
    if (radio) stop();
    var doc = o.doc || document;
    opts = {
      request: o.request,
      doc: doc,
      win: o.win || doc.defaultView,
      docs: o.docs || [],
      wins: o.wins || [],
      mount: o.mount || function (card, panel) { doc.body.appendChild(card); doc.body.appendChild(panel); },
      stationName: o.stationName || "DGG Radio",
      signIn: o.signIn === null ? null : o.signIn || { href: RADIO_LOGIN },
      signOut: o.signOut || null,
      prefs: o.prefs || radioMemoryPrefs(),
      log: o.log || noop,
      logLines: o.logLines || function () { return []; },
      logTitle: o.logTitle || "DGG Radio connection",
      guard: o.guard || function (where, fn) { return fn; },
      visible: o.visible || function () { return document.visibilityState === "visible"; },
      minimise: o.minimise || null,
      grip: o.grip === true,
      compact: o.compact === true,
      stationPicker: o.stationPicker !== false && o.compact !== true,
      preview: o.preview !== false,
      popupSite: o.popupSite || location.hostname.replace(/^www\./, ""),
      onStation: o.onStation || noop,
      onSnapshot: o.onSnapshot || noop,
      onListeners: o.onListeners || noop,
      onChange: o.onChange || noop,
      onLayout: o.onLayout || noop,
      openQueue: o.openQueue || null,
      onQueueClose: o.onQueueClose || noop,
      onPreview: o.onPreview || noop,
      playStream: o.playStream || null,
    };
    if (o.site) {
      RADIO_SITE = o.site;
      RADIO_ORIGIN = new URL(o.site).origin;
    }
    var slug = o.slug || "main", keep = o.keep, win = opts.win;
    if (!doc.getElementById("dgr-style")) {
      var st = doc.createElement("style"); st.id = "dgr-style"; st.textContent = RADIO_CSS;
      (doc.head || doc.documentElement).appendChild(st);
    }
    if (o.fonts !== false && !doc.querySelector('link[href="' + RADIO_FONTS + '"]')) {
      var fl = doc.createElement("link"); fl.rel = "stylesheet"; fl.href = RADIO_FONTS;
      (doc.head || doc.documentElement).appendChild(fl);
    }
    // Left by a frame that reloaded: its listeners are gone with it.
    ["dgr-card", "dgr-queue"].forEach(function (id) { var old = doc.getElementById(id); if (old) old.remove(); });
    radio = { slug: slug, doc: doc, win: win, snap: null, offset: 0, trouble: null, busy: false, notice: null, queueNotice: null,
      lib: null, libFor: null, libError: null, pick: false, pickBelow: false, pickError: null, signInAt: 0, lastFocus: 0, tick: null,
      results: null, query: null, provider: "all", preview: null, searchTimes: [], searchRest: 0, panelMsg: null, panelOk: null, card: null, panel: null, button: null, off: [],
      remote: keep ? keep.remote : radioRemote(), watched: keep ? keep.watched : null, stationsOpen: false, remoteBox: null, ping: null, sliding: false, volume: null, display: null, dyn: null, pop: false,
      listeners: null, listenersTag: null, listenersAsking: false, refreshedFor: null, still: null,
      past: { entries: [], page: 0, more: false, key: null, loading: false, error: null }, streamHere: false, presence: null };
    radio.card = el("div", { id: "dgr-card", "class": "dgr", role: "region", "aria-label": "DGG Radio" });
    buildRadioCard();
    buildRadioPanel();
    opts.mount(radio.card, radio.panel);
    radioListen();
    var r = radio;
    radio.poller = radioPoller({
      revision: function () { return radioCall("GET", radioPath(slug, "/revision")); },
      snapshot: function () { return radioCall("GET", radioPath(slug)); },
      visible: radioVisible,
      // Signed out after following the sign-in link: the revision doesn't move when
      // someone signs in, so the station is asked each time for ten minutes.
      eager: function () { return r.signInAt > 0 && !(r.snap && r.snap.me) && Date.now() - r.signInAt < 10 * 60000; },
      onSnapshot: function (a) { if (radio === r) radioTake(a.body); },
      onRevision: function (body) { if (radio === r) radioRevision(body); },
      onTrouble: function (a) { if (radio === r) radioTrouble(a); },
      now: function () { return Date.now(); },
      later: function (fn, ms) { return setTimeout(fn, ms); },
      cancel: function (t) { clearTimeout(t); },
      every: function () { return RADIO_EVERY + Math.random() * RADIO_JITTER; },
    });
    radioShown();
    radio.poller.start();
    radioLoadListeners();
    radioLoadStations();

    var handle = {
      card: radio.card,
      panel: radio.panel,
      stop: stop,
      /** What a card on another station takes over (start's keep): the station's tab. */
      handOver: function () { return r === radio ? { remote: r.remote, watched: r.watched } : null; },
      /** The card was hidden or shown by the page: pickers close, the display scrolls only while it shows. */
      shown: function () { if (r === radio) { r.pick = false; r.pop = false; radioShown(); } },
      /** Pickers and popovers open below the card (true) or above it. */
      setBelow: function (below) {
        if (r !== radio) return;
        r.pickBelow = below;
        r.card.querySelectorAll(".dgr-pick,.dgr-pop,.dgr-stations").forEach(function (p) { p.classList.toggle("is-below", below); });
      },
      /** The station's last snapshot (null until it answers), and the server's clock less this one's. */
      snap: function () { return r === radio ? r.snap : null; },
      offset: function () { return r === radio ? r.offset : 0; },
      /** "Keep my spot?" as it stands now (radioStillHere), or null. */
      stillHere: function () { return r === radio ? radioStillHere(r.snap, r.offset, Date.now()) : null; },
      /** Who's listening (radioListeners' reading), null until known. */
      listeners: function () { return r === radio ? r.listeners : null; },
      stationName: function () { return radioStationName(); },
      /** What the linked station tab last said while it's live, else null. */
      tabState: function () { return r === radio && radioRemoteLive(r.remote, Date.now()) ? r.remote.state : null; },
      /** Asks the station again now (the page came back, someone signed in). */
      refresh: function () { if (r === radio) r.poller.refresh(); },
      /** Opens the Queue panel (a page that shows only the Queue opens it at once). */
      openQueue: function () { if (r === radio) { var own = opts.openQueue; opts.openQueue = null; openRadioQueue(); opts.openQueue = own; } },
      /** The channel the station streams to, as destiny.gg spells an embed ("kick/dggjams"), or null. */
      stream: function () { return r === radio ? radioStationStream() : null; },
      /** The page plays the station's stream with sound (true), or stopped (false): see radioStreamHere. */
      streamHere: function (on) { if (r === radio) radioStreamHere(on); },
      /** Draws the card and the Queue again, after the page changed one of its prefs. */
      redraw: function () { if (r === radio) { renderRadio(); renderRadioPanel(); } },
      /** A short line on the card for the listener (null clears it), as the card's own notices. */
      say: function (text) { if (r === radio) radioSay(text, true); },
    };
    return handle;
  }
  function stop() {
    if (!radio) return;
    radioPreview(null);
    radio.poller.stop();
    clearTimeout(radio.tick);
    clearInterval(radio.ping);
    if (radio.presence) { clearInterval(radio.presence); radioPresence(false); }
    if (radio.display) radio.display.stop();
    radio.off.forEach(function (f) { f(); });
    [radio.card, radio.panel].forEach(function (x) { if (x) x.remove(); });
    radio = null;
  }
  /** Listeners on the card's page and the others it was given, undone at stop. */
  function radioListen() {
    var r = radio;
    function on(target, type, f) {
      var g = guard("radio " + type, f);
      target.addEventListener(type, g);
      r.off.push(function () { target.removeEventListener(type, g); });
    }
    var docs = [r.doc].concat(opts.docs.filter(function (d) { return d !== r.doc; }));
    var wins = [r.win].concat(opts.wins.filter(function (w) { return w !== r.win; }));
    // Coming back to the page: look again (the revision), and signed out, the whole station,
    // since signing in happens in another tab and doesn't move the revision.
    docs.forEach(function (d) { on(d, "visibilitychange", function () { r.poller.wake(); radioTick(); r.display.wake(); }); });
    wins.forEach(function (w) {
      on(w, "focus", function () {
        if (r.snap && !r.snap.me && Date.now() - r.lastFocus > RADIO_WAKE_GAP) { r.lastFocus = Date.now(); r.poller.refresh(); }
        else r.poller.wake();
      });
    });
    on(r.win, "resize", function () { opts.onLayout(); });
    // The station's tab writes to its opener, the page the card opened it from; the
    // other windows are heard as well.
    wins.forEach(function (w) { on(w, "message", function (e) { if (radio === r) radioRemoteMessage(e); }); });
    // Asked for its state now and then, which keeps both sides counting it as connected,
    // and the card notices a tab that closed or went quiet.
    r.ping = setInterval(guard("radio ping", function () {
      if (radio !== r) return;
      if (!radioRemoteGone(r.remote)) radioRemoteSend(r.remote, "get-state");
      radioWatch();
      renderRadioRemote();
    }), RADIO_REMOTE_PING);
    // Placed again when it changes size (its fonts arriving, a notice); the display
    // counts its columns again when its width changes.
    var RO = r.win.ResizeObserver;
    if (RO) {
      var sizes = new RO(function () { opts.onLayout(); r.display.resize(); });
      sizes.observe(r.card);
      r.off.push(function () { sizes.disconnect(); });
    }
    docs.forEach(function (d) {
      on(d, "keydown", function (e) {
        if (e.key !== "Escape" || e.defaultPrevented) return;
        if (!r.panel.hidden) { e.preventDefault(); closeRadioQueue(); }
        else if (r.pick) { e.preventDefault(); r.pick = false; renderRadio(); }
        else if (r.stationsOpen) { e.preventDefault(); r.stationsOpen = false; renderRadio(); }
        else if (r.pop) { e.preventDefault(); r.pop = false; renderRadioRemote(); }
      });
      // A click elsewhere closes the playlist picker and the lamp's popover.
      on(d, "click", function (e) {
        var t = e.target;
        if (r.pick && !(t.closest && t.closest(".dgr-pick"))) { r.pick = false; renderRadio(); }
        if (r.stationsOpen && !(t.closest && t.closest(".dgr-stations,.dgr-station"))) { r.stationsOpen = false; renderRadio(); }
        if (r.pop && !(t.closest && t.closest(".dgr-pop,.dgr-lamp"))) { r.pop = false; renderRadioRemote(); }
      });
    });
  }
  /** Drawn for being shown or hidden: the display scrolls and the clock ticks only while it shows. */
  function radioShown() {
    radioChanged();
    renderRadio();
    radio.display.resize();
    radio.display.wake();
  }
  /**
   * How many are with the station, on the display's second line: hidden when it's none or
   * not known. A click shows the site and the stream apart ("8+5") or together.
   */
  function radioRenderCount() {
    var c = radio && radio.head && radio.head.count;
    if (!c) return;
    var l = radio.listeners, n = l ? l.count : 0;
    var short = function (k) { return k > 999 ? "999+" : String(k); };
    var split = opts.prefs.get("countSplit") === true;
    c.hidden = n === 0;
    c.lastChild.textContent = !l ? "" : split ? short(l.site) + "+" + short(l.stream) : short(n);
    c.title = !l ? "" : radioListenersSummary(l, radioStationName()) + "\nClick to show them " + (split ? "together." : "apart: on the site + watching the stream.");
    c.setAttribute("aria-label", c.title);
  }
  function radioToggleCount() {
    opts.prefs.set("countSplit", opts.prefs.get("countSplit") !== true);
    radioRenderCount();
  }

  /** The revision says how many listen and a tag that moves with their names: the names are asked for only then. */
  function radioRevision(body) {
    var l = body && body.listeners;
    if (!l || typeof l.tag !== "string" || l.tag === radio.listenersTag) return;
    radioLoadListeners(l.tag);
  }
  function radioLoadListeners(tag) {
    var r = radio;
    if (r.listenersAsking) return;
    r.listenersAsking = true;
    radioCall("GET", radioPath(r.slug, "/listeners")).then(function (a) {
      if (radio !== r) return;
      r.listenersAsking = false;
      var got = radioOk(a) ? radioListeners(a.body) : null;
      if (!got) return;
      if (tag) r.listenersTag = tag;
      r.listeners = got;
      radioRenderCount();
      opts.onListeners(got);
      radioChanged();
    });
  }
  /**
   * The display, the progress segments and the time, from the snapshot alone (no requests),
   * drawn every second while the card shows and the tab is on screen.
   */
  function radioTick() {
    if (!radio) return;
    clearTimeout(radio.tick);
    radio.tick = null;
    var snap = radio.snap, h = radio.head;
    var g = snap && snap.onAir ? radioProgress(snap.current, radio.offset, Date.now()) : null;
    if (h) {
      var segs = radio.seg.children, lit = g ? Math.round(segs.length * g.elapsed / g.total) : 0;
      for (var i = 0; i < segs.length; i++) segs[i].classList.toggle("is-on", i < lit);
      h.clock.textContent = g ? radioTime(g.elapsed) + " / " + radioTime(g.total) : "";
      if (g) { radio.seg.setAttribute("aria-valuenow", String(Math.round(g.elapsed))); radio.seg.setAttribute("aria-valuemax", String(g.total)); }
      else radio.seg.removeAttribute("aria-valuenow");
    }
    var ask = radio.still ? radioStillHere(snap, radio.offset, Date.now()) : null;
    if (radio.still && (!ask || ask.open !== radio.still.open)) { renderRadio(); return; }
    if (ask) radio.still.sec.textContent = ask.open ? ask.seconds + " s left" : "";
    // The wait in the Queue counts down with the track on air.
    if (radio.panel && !radio.panel.hidden) {
      var turn = radioTurnText(radioMyTurn(snap, radio.offset, Date.now()));
      radio.panel.querySelectorAll(".dgr-turn-text").forEach(function (x) { if (turn) x.textContent = turn + "."; });
    }
    if (!radio.card.hidden && radioVisible() && ((g && g.elapsed < g.total) || (ask && ask.open))) radio.tick = setTimeout(radioTick, 1000);
  }
  function radioTrouble(a) {
    // The station was deleted: back to the main one.
    if (a && a.status === 404 && a.error && a.error.code === "STATION_NOT_FOUND" && radio.slug !== "main") {
      opts.onStation("main", "DGG Radio");
      return;
    }
    radio.trouble = a && a.status === 429 ? "DGG Radio asked to wait a moment." : "DGG Radio isn't answering.";
    renderRadio();
  }
  /** A new snapshot of the station; the page hears of it after the card (onSnapshot). */
  function radioTake(snap) {
    var before = radio.snap;
    radio.snap = snap;
    radio.trouble = null;
    var server = Date.parse(snap.serverTime);
    radio.offset = isNaN(server) ? 0 : server - Date.now();
    // Reading the snapshot cleared it on the server, so it's shown until dismissed.
    if (snap.queueNotice) radio.queueNotice = snap.queueNotice;
    var cur = snap.current;
    if (!cur || !before || !before.current || before.current.id !== cur.id) { radio.notice = null; radio.pick = false; }
    var media = cur && snap.me ? cur.media.id : null;
    if (media !== radio.libFor) { radio.libFor = media; radio.lib = null; radio.libError = null; if (media) radioLoadLib(); }
    if (!snap.me) radio.lib = null;
    renderRadio();
    renderRadioPanel();
    opts.onSnapshot(before, snap);
    radioChanged();
  }
  function radioSignedOut() {
    if (radio.snap) radio.snap = Object.assign({}, radio.snap, { me: null, myQueue: [], inQueue: false, queueNotice: null, myNotices: [] });
    radio.lib = null; radio.libFor = null; radio.pick = false;
  }
  /** Which playlists hold the track on air. */
  function radioLoadLib() {
    var r = radio, media = radio.libFor;
    return radioCall("GET", "/api/playlists?mediaIds=" + encodeURIComponent(media)).then(function (a) {
      if (radio !== r || r.libFor !== media) return;
      if (a && a.status === 401) { radioSignedOut(); if (r.poller) r.poller.refresh(); }
      else if (radioOk(a) && a.body && Array.isArray(a.body.playlists)) { r.lib = a.body; r.libError = null; }
      else r.libError = radioErrorText(a);
      renderRadio();
    });
  }
  /**
   * One of the bar's writes. Afterwards the station is asked again, since the answer
   * doesn't carry the new state; a 401 shows the sign-in link.
   */
  function radioWrite(method, path, body) {
    var r = radio;
    r.busy = true; renderRadio(); renderRadioPanel();
    return radioCall(method, path, body).then(function (a) {
      if (radio !== r) return a;
      r.busy = false;
      if (a && a.status === 401) radioSignedOut();
      r.poller.refresh();
      renderRadio(); renderRadioPanel();
      return a;
    });
  }
  function radioSay(text, info) {
    radio.notice = text ? { text: text, info: !!info } : null;
    renderRadio();
  }

  function radioVote(value) {
    var cur = radio.snap && radio.snap.current;
    if (!cur || radio.busy) return;
    // The same button again takes the vote back, as on the site.
    var v = cur.myVote === value ? 0 : value;
    // Shown at once; the next snapshot has the real counts.
    var shown = Object.assign({}, cur, { myVote: v,
      upvotes: cur.upvotes - (cur.myVote === 1 ? 1 : 0) + (v === 1 ? 1 : 0),
      downvotes: cur.downvotes - (cur.myVote === -1 ? 1 : 0) + (v === -1 ? 1 : 0) });
    radio.snap = Object.assign({}, radio.snap, { current: shown });
    radio.notice = null;
    radioWrite("POST", "/api/queue/" + encodeURIComponent(cur.id) + "/vote", { value: v }).then(function (a) {
      if (!radio || radioOk(a)) return;
      var code = a && a.error && a.error.code;
      radio.snap = Object.assign({}, radio.snap, { current: radio.snap.current && radio.snap.current.id === cur.id ? cur : radio.snap.current });
      if (code === "OWN_TRACK") radioSay("You can't vote on your own request.");
      else if (code === "NOT_PLAYING") radioSay("That track ended before the vote arrived.");
      else radioSay(radioErrorText(a));
    });
  }
  function radioLiked() {
    var lib = radio.lib;
    var liked = lib && lib.playlists.filter(function (p) { return p.builtIn; })[0];
    var held = lib && radio.libFor && lib.memberships ? lib.memberships[radio.libFor] || [] : [];
    return { liked: liked || null, held: held, isLiked: !!liked && held.indexOf(liked.id) >= 0 };
  }
  /** Puts the track on air in a playlist, or takes it out; says why not in the picker. */
  function radioKeep(playlistId, keep) {
    var media = radio.libFor;
    if (!media || radio.busy) return;
    radio.pickError = null;
    radioWrite(keep ? "PUT" : "DELETE", "/api/playlists/" + encodeURIComponent(playlistId) + "/tracks/" + encodeURIComponent(media)).then(function (a) {
      if (!radio) return;
      if (!radioOk(a)) { radio.pickError = radioErrorText(a); if (a && a.status !== 401) radio.pick = true; renderRadio(); }
      if (radioMe()) radioLoadLib();
    });
  }
  function radioCreate(name) {
    var media = radio.libFor;
    name = name.trim();
    if (!media || !name || radio.busy) return Promise.resolve(false);
    radio.pickError = null;
    return radioWrite("POST", "/api/playlists", { name: name.slice(0, 80) }).then(function (a) {
      if (!radio) return false;
      if (!radioOk(a) || !a.body || !a.body.id) { radio.pickError = radioErrorText(a); renderRadio(); return false; }
      return radioWrite("PUT", "/api/playlists/" + encodeURIComponent(a.body.id) + "/tracks/" + encodeURIComponent(media)).then(function (b) {
        if (!radio) return false;
        if (!radioOk(b)) radio.pickError = radioErrorText(b);
        radioLoadLib();
        return radioOk(b);
      });
    });
  }

  /** The parts made once: the head with the display, the segments, the controls, and a box for the rest. */
  function buildRadioCard() {
    var r = radio;
    if (opts.compact) {
      // Under a player that shows the track itself: the row of actions and its notices only.
      r.card.classList.add("is-compact");
      r.display = { set: noop, resize: noop, wake: noop, stop: noop };
      r.dyn = el("div", { "class": "dgr-dyn" });
      r.card.appendChild(r.dyn);
      return;
    }
    var canvas = el("canvas", { "aria-hidden": "true" });
    var dots = el("div", { "class": "dgr-dots" }, [canvas]);
    var req = el("span", { "class": "dgr-req" });
    var clock = el("span", { "class": "dgr-clock" });
    var lamp = el("button", { type: "button", "class": "dgr-lamp", "aria-haspopup": "dialog", "aria-expanded": "false",
      onclick: function (e) { e.stopPropagation(); r.pop = !r.pop; r.pick = false; renderRadio(); } }, [el("i"), el("span")]);
    var count = el("span", { "class": "dgr-count", role: "button", tabindex: "0", hidden: "", onclick: radioToggleCount, onkeydown: function (e) {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); radioToggleCount(); }
    } }, [radioIcon("listeners"), el("span")]);
    var lcd = el("div", { "class": "dgr-lcd", role: "status" }, [dots, el("div", { "class": "dgr-sub" }, [req, clock, count, lamp])]);
    r.head = { lcd: lcd, req: req, clock: clock, count: count, lamp: lamp };
    r.card.appendChild(el("div", { "class": "dgr-head" }, [opts.grip ? el("span", { "class": "dgr-grip", title: "Drag to move" }, [radioIcon("grip")]) : null, lcd]));
    r.seg = el("div", { "class": "dgr-seg", role: "progressbar", "aria-label": "Track position", "aria-valuemin": "0" });
    for (var i = 0; i < 40; i++) r.seg.appendChild(el("i"));
    r.card.appendChild(r.seg);
    r.display = radioDisplay(canvas, dots, r);
    buildRadioRemote();
    r.dyn = el("div", { "class": "dgr-dyn" });
    r.card.appendChild(r.dyn);
  }
  /**
   * The dot-matrix line on [canvas]: still when the text fits, else scrolling one column
   * about every RADIO_STEP ms on screen frames (radioPacer), only while the card shows and
   * the tab is on screen; with reduced motion asked for, still and cut short. Drawn at the
   * screen's own pixel density.
   */
  function radioDisplay(canvas, box, r) {
    var d = { text: "", strip: [], cols: 0, off: 0, timer: null, width: 0 }, pace = radioPacer();
    function reduced() { try { return r.win.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (e) { return false; } }
    function scrolls() { return d.strip.length > d.cols && !reduced(); }
    function build() {
      var fits = radioStrip(d.text).length - 1 <= d.cols;
      d.strip = fits ? radioStrip(d.text) : reduced() ? radioStrip(radioTruncate(d.text, d.cols)) : radioStrip(d.text + RADIO_GAP);
      d.off = 0;
    }
    function draw() {
      var g = canvas.getContext && canvas.getContext("2d");
      if (!g || !d.cols) return;
      var dpr = canvas.width / (d.cols * RADIO_DOT), p = RADIO_DOT * dpr, rad = p * 0.38;
      var cols = radioWindow(d.strip, d.cols, d.off), lit = new Path2D(), dim = new Path2D();
      g.clearRect(0, 0, canvas.width, canvas.height);
      for (var x = 0; x < d.cols; x++) {
        for (var y = 0; y < 7; y++) {
          var path = (cols[x] >> y) & 1 ? lit : dim, cx = x * p + p / 2, cy = y * p + p / 2;
          path.moveTo(cx + rad, cy); path.arc(cx, cy, rad, 0, 2 * Math.PI);
        }
      }
      g.fillStyle = "#141c26"; g.fill(dim);
      g.fillStyle = "#5fb6ff"; g.fill(lit);
    }
    function step(now) {
      d.timer = null;
      if (!d.visible()) { d.wake(); return; }
      if (pace.frame(now)) {
        d.off = (d.off + 1) % d.strip.length;
        draw();
      }
      d.timer = r.win.requestAnimationFrame(guard("radio display", step));
    }
    d.visible = function () { return radio === r && !r.card.hidden && radioVisible(); };
    d.set = function (text) {
      if (text === d.text) return;
      d.text = text;
      canvas.parentNode.parentNode.title = text;
      build(); draw(); d.wake();
    };
    d.resize = function () {
      var w = box.clientWidth;
      if (!w) return;
      // Shown again at the same width (after minimising): nothing to measure, but the scroll starts again.
      if (w === d.width) { d.wake(); return; }
      d.width = w;
      var dpr = Math.max(1, Math.round(r.win.devicePixelRatio || 1));
      d.cols = Math.max(6, Math.floor(w / RADIO_DOT));
      canvas.width = d.cols * RADIO_DOT * dpr; canvas.height = 7 * RADIO_DOT * dpr;
      canvas.style.width = d.cols * RADIO_DOT + "px"; canvas.style.height = 7 * RADIO_DOT + "px";
      build(); draw(); d.wake();
    };
    d.wake = function () {
      var run = scrolls() && d.visible();
      if (run && d.timer === null) { pace.reset(); d.timer = r.win.requestAnimationFrame(guard("radio display", step)); }
      else if (!run && d.timer !== null) { r.win.cancelAnimationFrame(d.timer); d.timer = null; }
    };
    d.stop = function () { if (d.timer !== null) r.win.cancelAnimationFrame(d.timer); d.timer = null; };
    return d;
  }

  /** The card, drawn again from what's known: the display's words, then the votes row, notices and the picker. */
  function renderRadio() {
    if (!radio || !radio.card) return;
    var card = radio.card, snap = radio.snap, me = snap && snap.me, cur = snap && snap.onAir ? snap.current : null, h = radio.head;
    var typing = card.querySelector(".dgr-pick input[type=text]");
    var typed = typing ? typing.value : "";
    var focused = typing && radio.doc.activeElement === typing;
    var stationName = radioStationName();
    if (!h) radio.trackLine = null;
    else if (cur) {
      radio.trackLine = cur.media.title + (cur.media.artist ? " · " + cur.media.artist : "");
      h.req.textContent = "";
      h.req.appendChild(document.createTextNode("REQ "));
      h.req.appendChild(el("b", { text: cur.requestedBy ? radioShortNick(cur.requestedBy.username) : "HIDDEN" }));
      h.req.title = cur.requestedBy ? "Requested by " + cur.requestedBy.username : "The station hides who asked for it until its last seconds";
      h.lcd.setAttribute("aria-label", cur.media.title + (cur.media.artist ? " by " + cur.media.artist : "") + (cur.requestedBy ? ", requested by " + cur.requestedBy.username : ""));
    } else {
      radio.trackLine = null;
      radio.display.set(!snap ? (radio.trouble ? "No answer" : stationName) : !snap.onAir ? stationName + " · off air" : stationName + " · nothing playing");
      h.req.textContent = !snap ? (radio.trouble || "Loading…") : "";
      h.req.title = "";
      h.lcd.setAttribute("aria-label", h.req.textContent || stationName);
    }

    var dyn = radio.dyn;
    dyn.textContent = "";
    var upNext = radioNextLine(snap);
    if (upNext) dyn.appendChild(upNext);
    var actions = el("div", { "class": "dgr-row dgr-actions" });
    if (cur && me) {
      var own = !!(cur.requestedBy && cur.requestedBy.id === me.id);
      [[1, "up", "Like", cur.upvotes], [-1, "down", "Dislike", cur.downvotes]].forEach(function (v) {
        var on = cur.myVote === v[0];
        var b = el("button", { type: "button", "class": "dgr-vote dgr-" + v[1] + (on ? " is-active" : ""), "aria-pressed": String(on),
          "aria-label": v[2] + ", " + v[3], title: own ? "Your own request" : on ? "Take the vote back" : v[2],
          onclick: function () { radioVote(v[0]); } }, [radioIcon(v[1], on), String(v[3])]);
        b.disabled = own || radio.busy;
        actions.appendChild(b);
      });
      var k = radioLiked();
      var heart = el("button", { type: "button", "class": "dgr-heart" + (k.isLiked ? " is-saved" : ""), "aria-pressed": String(k.isLiked),
        "aria-label": (k.isLiked ? "Unlike " : "Like ") + cur.media.title,
        title: k.isLiked ? "In your Liked playlist. Click to take it out." : "Add to your Liked playlist",
        onclick: function () { if (k.liked) radioKeep(k.liked.id, !k.isLiked); } }, [radioIcon("heart", k.isLiked)]);
      heart.disabled = !k.liked || radio.busy;
      var more = el("button", { type: "button", "class": "dgr-more" + (k.held.some(function (id) { return !k.liked || id !== k.liked.id; }) ? " is-saved" : ""),
        "aria-label": "Save " + cur.media.title + " to a playlist", "aria-expanded": String(radio.pick), title: "Save to another playlist",
        onclick: function (e) { e.stopPropagation(); radio.pick = !radio.pick; radio.pop = false; radio.pickError = null; renderRadio(); } }, [radioIcon("chevron")]);
      actions.appendChild(el("span", { "class": "dgr-save" }, [heart, more]));
    } else if (snap && !me && opts.signIn) {
      actions.appendChild(el("a", { "class": "dgr-signin", href: opts.signIn.href, target: "_blank", rel: "noopener", text: "Sign in to DGG Radio",
        title: "To vote, save and queue", onclick: radioSignIn }));
      actions.appendChild(el("button", { type: "button", "class": "dgr-refresh", text: "Refresh", title: "Look again, once you've signed in", onclick: function () { radio.poller.refresh(); } }));
    }
    actions.appendChild(el("span", { "class": "dgr-gap" }));
    if (opts.stationPicker) actions.appendChild(radioStationPicker());
    radio.button = el("button", { type: "button", "class": "dgr-queue" + (radio.panel && !radio.panel.hidden ? " is-active" : ""),
      title: "Up next in the room, and your queue", "aria-label": "Queue", "aria-haspopup": "dialog",
      onclick: function (e) { e.stopPropagation(); openRadioQueue(); } }, ["QUEUE"]);
    actions.appendChild(radio.button);
    dyn.appendChild(actions);

    // Something to say: the station's one-time notice first (it's gone once read), then the card's own.
    var say = radio.queueNotice ? { text: radio.queueNotice, keep: true } : radio.notice;
    if (say) {
      dyn.appendChild(el("div", { "class": "dgr-notice" + (say.info ? " is-info" : ""), role: "status" }, [
        el("span", { text: say.text }),
        el("button", { type: "button", "class": "dgr-dismiss", title: "Dismiss", "aria-label": "Dismiss",
          onclick: function () { if (say.keep) radio.queueNotice = null; else radio.notice = null; renderRadio(); renderRadioPanel(); } }, [radioIcon("x")]),
      ]));
    }
    // "Keep my spot?": the station asks before an idle listener's turn; answering here clears it on the site too.
    var ask = me ? radioStillHere(snap, radio.offset, Date.now()) : null;
    radio.still = null;
    if (ask) {
      var keep = el("button", { type: "button", "class": "dgr-keep", text: "KEEP MY SPOT", title: "Keep your place in the queue",
        onclick: function () {
          radioKeepSpot(radioWrite, radio.slug).then(function (a) { if (radio && !radioOk(a)) radioSay(radioErrorText(a)); });
        } });
      keep.disabled = radio.busy;
      var sec = el("span", { "class": "dgr-still-sec" });
      radio.still = { open: ask.open, sec: sec };
      dyn.appendChild(el("div", { "class": "dgr-still", role: "status" }, [el("span", {}, [ask.text + " ", sec]), keep]));
    }
    if (radio.stationsOpen) dyn.appendChild(radioStationList());
    if (radio.pick && cur && me) {
      var pick = radioPicker(cur, typed);
      if (radio.pickBelow) pick.classList.add("is-below");
      dyn.appendChild(pick);
      if (focused) { var back = card.querySelector(".dgr-pick input[type=text]"); if (back) back.focus({ preventScroll: true }); }
    }
    renderRadioRemote();
    // The time and segments first: the card's height places it.
    radioTick();
    opts.onLayout();
  }
  /**
   * The room's next track under the display, with who asked for it and the listener's own
   * place when it's further back; a click opens the Queue. Off with prefs nextLine false,
   * and never on the compact strip.
   */
  function radioNextLine(snap) {
    if (opts.compact || opts.prefs.get("nextLine") === false || !snap || !snap.onAir || !snap.queue || !snap.queue.length) return null;
    var item = snap.queue[0], m = item.media || item, me = snap.me;
    var mine = !!(me && item.requestedBy && item.requestedBy.id === me.id);
    var who = mine ? "you" : item.requestedBy ? item.requestedBy.username : null;
    var turn = radioMyTurn(snap, radio.offset, Date.now());
    var mark = turn && turn.place > 1 ? "you're " + radioOrdinal(turn.place) : null;
    var label = "Up next: " + m.title + (m.artist ? " by " + m.artist : "") + (who ? ", requested by " + who : "") + (mark ? ". " + radioTurnText(turn) : "");
    return el("button", { type: "button", "class": "dgr-nextline", title: label + "\nClick for the whole queue", "aria-label": label + ". Open the queue",
      onclick: function (e) { e.stopPropagation(); openRadioQueue("next"); } }, [
      el("b", { text: "NEXT" }),
      el("span", { "class": "dgr-nextline-track", text: m.title + (who ? " · " + who : "") }),
      mark ? el("span", { "class": "dgr-nextline-me", text: mark }) : null,
    ]);
  }
  // ---- the station's tab
  /**
   * Opens the station in its own tab from a click, or goes to the one already open. The
   * tab is opened by name and empty first: an existing one comes back as it is, playing,
   * rather than loaded again, and a new one is pointed at the station. It's opened from
   * start's win, which becomes its opener: on destiny.gg's bigscreen the top page, so a
   * reload of the page keeps the tab's opener (a frame would be replaced, and the opener
   * with it).
   */
  function radioOpen() {
    var r = radio, rem = r.remote;
    if (!radioRemoteGone(rem)) {
      log("open: going to the tab already held (" + (radioRemoteLive(rem, Date.now()) ? "live" : "not heard from in a minute") + ")");
      try { rem.handle.focus(); } catch (e) { /* the browser decides */ }
      radioRemoteSend(rem, "get-state");
      return;
    }
    var w = null;
    try { w = r.win.open("", RADIO_WINDOW); } catch (e) { log("open: refused, " + logError(e)); }
    if (!w) { log("open: blocked by the browser"); radioSay("The browser blocked the radio's tab. Allow pop-ups for " + opts.popupSite + ", or open DGG Radio yourself."); return; }
    var fresh = false, seen = "";
    try { seen = String(w.location.href); fresh = seen === "about:blank" || seen === ""; } catch (e) { seen = "unreadable"; /* the station's page: another site */ }
    if (fresh) w.location.href = radioStationUrl(r.slug);
    log(fresh ? "open: new tab, station " + r.slug + (r.win === window ? "" : ", opened from the top page") : "open: found the tab by name (" + (seen === "unreadable" ? "address unreadable" : "at " + seen.split(/[?#]/)[0].slice(0, 60)) + ")");
    radioRemoteOpen(rem, w);
    r.watched = { gone: false, live: false };
    // A tab that was already open answers now; a new one says hello once it has loaded.
    if (!fresh) {
      radioRemoteSend(rem, "get-state");
      // Some userscript managers (Tampermonkey) can't read even a new, empty tab's address,
      // so a tab taken for the station's may be blank: one that hasn't answered in a few
      // seconds is pointed at the station.
      var slug = r.slug;
      setTimeout(function () {
        if (rem.handle !== w || rem.heard > 0 || radioRemoteGone(rem)) return;
        log("open: no answer from the tab found by name, pointing it at station " + slug);
        try { w.location.href = radioStationUrl(slug); } catch (e) { log("open: couldn't point it, " + logError(e)); }
      }, 3000);
    }
    renderRadioRemote();
  }
  function radioRemoteMessage(e) {
    var r = radio, d = e.data;
    if (!radioRemoteOurs(d, e.origin)) return;
    var type = d && typeof d === "object" && typeof d.type === "string" ? d.type.slice(0, 40) : typeof d;
    var why = radioRemoteWhy(d, e.origin);
    if (why) { log("rejected " + type + " from " + e.origin + ": " + why); return; }
    var m = radioRemoteRead(d, e.origin), before = r.remote.handle, wasState = r.remote.state;
    var got = radioRemoteTake(r.remote, e.source, m, Date.now());
    if (!got) {
      log("rejected " + type + ": " + (!e.source ? "no source window" : radioRemoteLive(r.remote, Date.now()) ? "another tab while the one held is live" : "not from the tab the card holds"));
      return;
    }
    if (got === "hello") log(r.remote.handle !== before ? "heard hello from a tab not held: took it" : "heard hello");
    if (got === "state" && (!wasState || wasState.state !== m.state || r.remote.handle !== before)) log("heard state: " + m.state);
    if (got === "skip") log("heard skip result: " + (m.ok ? "done" : "refused"));
    if (got === "hello") radioRemoteSend(r.remote, "get-state");
    if (got === "skip" && !m.ok) radioSay(m.error);
    // The tab plays a new track before the next poll would see it: look now, once per track.
    var heard = got === "state" && m.track ? m.track.title + "\n" + m.track.artist : null;
    var shown = r.snap && r.snap.current ? r.snap.current.media.title + "\n" + r.snap.current.media.artist : null;
    if (heard && heard !== shown && heard !== r.refreshedFor) { r.refreshedFor = heard; r.poller.refresh(); }
    radioWatch();
    renderRadioRemote();
  }
  /** Writes the tab closing, and going quiet or coming back, to the log. */
  function radioWatch() {
    var r = radio, rem = r.remote;
    if (!rem.handle) return;
    var now = { gone: radioRemoteGone(rem), live: radioRemoteLive(rem, Date.now()) };
    var was = r.watched || { gone: false, live: false };
    if (now.gone && !was.gone) log("the tab was closed");
    else if (!now.gone && was.live !== now.live) log(now.live ? "connected" : "no word from the tab for a minute");
    r.watched = now;
  }
  var radioVolumeNoted = 0;
  function radioCommand(type, extra) {
    var sent = radioRemoteSend(radio.remote, type, extra);
    // A dragged slider sends ten a second: one line every few seconds is enough.
    if (type !== "set-volume" || Date.now() - radioVolumeNoted > 3000) {
      if (type === "set-volume") radioVolumeNoted = Date.now();
      log((sent ? "sent " : "couldn't send (no tab) ") + type);
    }
    if (sent) return;
    renderRadioRemote();
  }
  /** The controls, made once and changed in place (renderRadioRemote): the transport row, or how to get it, and the lamp's popover. */
  function buildRadioRemote() {
    var r = radio;
    var sendVolume = radioThrottle(function (v) { radioCommand("set-volume", { volume: v }); }, RADIO_VOLUME_EVERY,
      function () { return Date.now(); }, function (f, ms) { return setTimeout(f, ms); }, clearTimeout);
    var slider = el("input", { type: "range", min: "0", max: "100", step: "1", "aria-label": "Volume in the radio tab",
      oninput: function () { r.volume = Number(slider.value) / 100; slider.style.setProperty("--v", slider.value + "%"); sendVolume(r.volume); },
      onpointerdown: function () { r.sliding = true; },
      onchange: function () { r.sliding = false; renderRadioRemote(); } });
    // A drag let go outside the slider ends there too.
    var letGo = function () { if (r.sliding) { r.sliding = false; renderRadioRemote(); } };
    r.win.addEventListener("pointerup", letGo);
    r.off.push(function () { r.win.removeEventListener("pointerup", letGo); });
    var toggle = el("button", { type: "button", "class": "dgr-icon dgr-toggle",
      onclick: function () { var st = r.remote.state; radioCommand(st && st.state === "playing" ? "pause" : "play"); } });
    var snooze = el("button", { type: "button", "class": "dgr-icon dgr-snooze", title: "Silent until next track", "aria-label": "Silent until next track",
      onclick: function () { var st = r.remote.state; radioCommand(st && st.snoozed ? "unsnooze" : "snooze"); } }, [radioIcon("silent")]);
    // Only where the page can hide the card (start's minimise).
    var minimise = function () {
      return opts.minimise ? el("button", { type: "button", "class": "dgr-icon dgr-minimise", title: "Minimise", "aria-label": "Minimise the DGG Radio card",
        onclick: function () { opts.minimise(true); } }, [radioIcon("minus")]) : null;
    };
    var skip = el("button", { type: "button", "class": "dgr-skip", text: "Skip my song",
      onclick: function () {
        var st = r.remote.state;
        if (!st || !st.canSkip || !st.track) return;
        if (!r.win.confirm("Skip " + st.track.title + "? It stops for everyone now.")) return;
        radioCommand("skip-mine");
      } });
    var said = el("p", { role: "status" });
    var listen = el("button", { type: "button", "class": "dgr-listen", onclick: function () { radioOpen(); } }, [radioIcon("open"), "Open"]);
    // The page plays the station's stream itself (start's playStream).
    var stream = opts.playStream ? el("button", { type: "button", "class": "dgr-listen dgr-stream", text: opts.playStream.text, title: opts.playStream.title || "",
      onclick: function () { var k = radioStationStream(); if (k) opts.playStream.onClick(k); } }) : null;
    // Both at once: the radio tab and the stream here.
    var hush = el("button", { type: "button", "class": "dgr-hush", text: "Pause tab", title: "Pause the radio tab: the stream here plays the same",
      onclick: function () { radioCommand("pause"); } });
    var hint = el("p");
    var details = el("pre", { "class": "dgr-details", tabindex: "0", "aria-label": "Connection log" });
    var status = el("p", { role: "status" });
    var copyDetails = el("button", { type: "button", "class": "dgr-details-copy", text: "Copy connection log",
      onclick: function () { copyText(opts.logTitle + "\n" + logLines().join("\n"), copyDetails, "Copied"); } });
    var pop = el("section", { "class": "dgr-pop", role: "dialog", "aria-label": "Connection to the radio tab", hidden: "",
      onclick: function (e) { e.stopPropagation(); } }, [
      el("div", {}, [status, el("button", { type: "button", "class": "dgr-pop-x", title: "Close", "aria-label": "Close",
        onclick: function () { r.pop = false; renderRadioRemote(); } }, [radioIcon("x")])]),
      details,
      copyDetails,
    ]);
    r.remoteBox = el("div", { "class": "dgr-remote" }, [
      el("div", { "class": "dgr-row dgr-controls" }, [toggle, snooze,
        el("label", { "class": "dgr-vol" }, [el("span", { text: "VOL", "aria-hidden": "true" }), slider]), minimise()]),
      el("div", { "class": "dgr-row dgr-said" }, [said, hush, skip]),
      el("div", { "class": "dgr-row dgr-away" }, [hint, stream, listen, minimise()]),
      pop,
    ]);
    r.remoteParts = { slider: slider, toggle: toggle, snooze: snooze, skip: skip, said: said, hint: hint, stream: stream, hush: hush, details: details, status: status, copyDetails: copyDetails, pop: pop };
    r.card.appendChild(r.remoteBox);
  }
  /** The controls and the lamp as the station's tab last said, or how to get them. */
  function renderRadioRemote() {
    if (!radio || !radio.remoteBox) return;
    var r = radio, p = r.remoteParts, rem = r.remote, st = rem.state, now = Date.now();
    var live = radioRemoteLive(rem, now) && !!st;
    var lamp = radioLamp(live, st), waiting = !radioRemoteGone(rem) && !rem.heard;
    if (r.trackLine) r.display.set(radioDisplayLine(r.trackLine, live, st));
    var lampEl = r.head.lamp;
    // No tab, but the station's stream plays here: lit, and named for it.
    var onStream = lamp === "off" && r.streamHere;
    lampEl.className = "dgr-lamp" + (lamp === "live" || onStream ? " is-live" : lamp === "quiet" ? " is-quiet" : "");
    lampEl.lastChild.textContent = onStream ? "STREAM" : lamp === "off" ? "NO LINK" : "LINK";
    lampEl.title = onStream ? "Listening on the station's stream here" : "Connection to the radio tab";
    lampEl.setAttribute("aria-label", (lamp === "live" ? "Linked to the radio tab, playing" : lamp === "quiet" ? "Linked to the radio tab, quiet" : onStream ? "Listening on the station's stream here, no radio tab linked" : "No radio tab linked") + ". Connection details");
    lampEl.setAttribute("aria-expanded", String(!!r.pop));
    p.pop.hidden = !r.pop;
    p.pop.classList.toggle("is-below", !!r.pickBelow);
    if (r.pop) {
      p.status.textContent = live ? "Linked to the radio tab: " + (st.state === "playing" ? (st.snoozed ? "silent until the next track." : "playing.") : st.state === "error" ? "it can't play." : st.state + ".") +
        " Last word " + Math.round((now - rem.heard) / 1000) + " s ago." :
        waiting ? "Waiting for the radio tab to answer…" : radioRemoteGone(rem) ? "No radio tab linked. Open the radio from the card to control it." : "The radio tab hasn't answered for a minute.";
      var lines = logLines().slice(-30);
      p.details.textContent = lines.length ? lines.join("\n") : "Nothing yet. Press Open to open the radio.";
      p.details.scrollTop = p.details.scrollHeight;
    }
    r.remoteBox.querySelector(".dgr-controls").hidden = !live;
    r.remoteBox.querySelector(".dgr-away").hidden = live;
    var said = r.remoteBox.querySelector(".dgr-said");
    if (!live) {
      said.hidden = true;
      var key = radioStationStream();
      if (p.stream) p.stream.hidden = !key || r.streamHere;
      p.hint.textContent = waiting ? "Waiting for the radio tab…" : r.streamHere ? "Playing on its stream here" : "Open the radio from here to control it";
      return;
    }
    var playing = st.state === "playing";
    p.toggle.textContent = "";
    p.toggle.appendChild(radioIcon(playing ? "pause" : "play"));
    p.toggle.title = playing ? "Pause the radio tab" : "Play in the radio tab";
    p.toggle.setAttribute("aria-label", p.toggle.title);
    if (!r.sliding) { p.slider.value = String(Math.round(st.volume * 100)); p.slider.style.setProperty("--v", p.slider.value + "%"); }
    p.snooze.setAttribute("aria-pressed", String(st.snoozed));
    p.snooze.disabled = !st.track;
    var twice = r.streamHere && playing && !st.snoozed && (!st.station || st.station.slug === r.slug);
    var text = st.state === "error" ? st.error || "The radio tab can't play this." :
      st.station && st.station.slug !== r.slug ? "The radio tab plays " + st.station.name + "." :
      twice ? "Its stream plays here too." : "";
    p.said.textContent = text;
    p.said.classList.toggle("is-error", st.state === "error");
    p.skip.hidden = !st.canSkip;
    p.hush.hidden = !twice;
    said.hidden = !text && !st.canSkip;
  }
  // ---- end of the station's tab

  /** The station's name, and with more than one station a pixel chevron that opens the list. */
  function radioStationPicker() {
    var list = radioStations.list || [], name = radioStationName();
    if (list.length < 2) return el("span", { "class": "dgr-station", title: name, text: name });
    return el("button", { type: "button", "class": "dgr-station", title: "Station: " + name, "aria-haspopup": "listbox", "aria-expanded": String(!!radio.stationsOpen),
      onclick: function (e) { e.stopPropagation(); radio.stationsOpen = !radio.stationsOpen; radio.pick = false; radio.pop = false; if (radio.stationsOpen) radioLoadStations(); renderRadio(); } },
      [el("span", { text: name }), radioIcon("chevron")]);
  }
  /** The stations to pick from, against the card like the playlist picker. */
  function radioStationList() {
    var box = el("div", { "class": "dgr-stations" + (radio.pickBelow ? " is-below" : ""), role: "listbox", "aria-label": "Stations",
      onclick: function (e) { e.stopPropagation(); } });
    (radioStations.list || []).forEach(function (s) {
      var on = s.slug === radio.slug;
      box.appendChild(el("button", { type: "button", role: "option", "aria-selected": String(on), "class": on ? "is-current" : "",
        onclick: function () { radioSwitch(s.slug); } }, [el("span", { text: s.name }), s.onAir ? null : el("small", { text: "off air" })]));
    });
    return box;
  }

  /** DGG Radio's "Save to playlist" dialog, small, against the card. */
  function radioPicker(cur, typed) {
    var k = radioLiked();
    var list = el("div", { "class": "dgr-list" });
    if (!radio.lib) list.appendChild(el("p", { text: radio.libError || "Loading playlists…" }));
    else if (!radio.lib.playlists.length) list.appendChild(el("p", { text: "You have no playlists yet." }));
    else radio.lib.playlists.forEach(function (p) {
      var box = el("input", { type: "checkbox", onchange: function () { radioKeep(p.id, box.checked); } });
      box.checked = k.held.indexOf(p.id) >= 0;
      box.disabled = radio.busy;
      list.appendChild(el("label", {}, [box, el("span", {}, [p.name, p.builtIn ? el("em", { text: " · the heart" }) : null]), el("small", { text: String(p.trackCount) })]));
    });
    var name = el("input", { type: "text", id: "dgr-new", maxlength: "80", placeholder: "Playlist name", spellcheck: "false" });
    name.value = typed;
    var create = el("button", { type: "submit" }, [radioIcon("plus"), "Create"]);
    create.disabled = radio.busy;
    var pick = el("section", { "class": "dgr-pick", role: "dialog", "aria-label": "Save " + cur.media.title + " to a playlist",
      onclick: function (e) { e.stopPropagation(); } }, [
      el("header", {}, [
        el("div", {}, [el("h2", { text: "Save to playlist" }), el("p", { text: cur.media.title })]),
        el("button", { type: "button", "aria-label": "Close", title: "Close", onclick: function () { radio.pick = false; renderRadio(); } }, [radioIcon("x")]),
      ]),
      list,
      el("form", { "class": "dgr-form", onsubmit: function (e) {
        e.preventDefault();
        radioCreate(name.value).then(function (ok) { if (ok && radio) { var n = radio.card.querySelector("#dgr-new"); if (n) n.value = ""; } });
      } }, [el("label", { "for": "dgr-new", text: "New playlist" }), el("div", {}, [name, create])]),
      radio.pickError ? el("p", { "class": "dgr-error", role: "status", text: radio.pickError }) : null,
    ]);
    return pick;
  }

  // ---- the Queue panel
  function buildRadioPanel() {
    var input = el("input", { type: "text", id: "dgr-add", placeholder: "A YouTube or SoundCloud link, or words to search", spellcheck: "false", autocomplete: "off" });
    var go = el("button", { type: "submit", "class": "dgr-primary" }, [el("span", { "class": "dgr-word", text: "Search" })]);
    input.addEventListener("input", function () { go.firstChild.textContent = radioLink(input.value) ? "Add" : "Search"; });
    var p = el("div", { id: "dgr-queue", "class": "dgr", hidden: "", onclick: function (e) { if (e.target === p) closeRadioQueue(); } }, [
      el("section", { "class": "dgr-dialog", role: "dialog", "aria-modal": "true", "aria-label": "Queue" }, [
        el("header", {}, [
          el("h2", {}, ["Queue", el("small", { "class": "dgr-station-name" })]),
          el("button", { type: "button", "class": "dgr-close", title: "Close (Esc)", "aria-label": "Close", onclick: function () { closeRadioQueue(); } }, [radioIcon("x")]),
        ]),
        // The three lists as tabs, as in the Glorp app: each starts at its own top, and the
        // tabs stay put while one scrolls.
        el("div", { "class": "dgr-tabs", role: "tablist", "aria-label": "Lists", onkeydown: radioTabKey }, RADIO_TABS.map(function (t) {
          return el("button", { type: "button", role: "tab", id: "dgr-tab-" + t, "data-tab": t, "aria-controls": "dgr-list-" + t, onclick: function () { radioTab(t); } });
        })),
        el("div", { "class": "dgr-scroll" }, [
          el("div", { "class": "dgr-part dgr-notices" }),
          el("div", { "class": "dgr-list", id: "dgr-list-next", role: "tabpanel", "aria-labelledby": "dgr-tab-next" }, [
            el("div", { "class": "dgr-part dgr-next" }),
          ]),
          el("div", { "class": "dgr-list", id: "dgr-list-mine", role: "tabpanel", "aria-labelledby": "dgr-tab-mine" }, [
            el("div", { "class": "dgr-part dgr-signin" }),
            el("div", { "class": "dgr-part dgr-adding" }, [
              el("form", { "class": "dgr-form", onsubmit: function (e) { e.preventDefault(); radioSubmit(input); } }, [el("div", {}, [input, go])]),
              el("div", { "class": "dgr-filter", role: "group", "aria-label": "Search where" }, RADIO_PROVIDERS.map(function (pr) {
                return el("button", { type: "button", "data-provider": pr[0], "aria-pressed": "false", text: pr[1], onclick: function () { radioFilter(pr[0]); } });
              })),
              el("p", { "class": "dgr-limit" }),
              el("div", { "class": "dgr-msg" }),
              el("div", { "class": "dgr-results" }),
            ]),
            el("div", { "class": "dgr-part dgr-yours" }),
          ]),
          el("div", { "class": "dgr-list", id: "dgr-list-past", role: "tabpanel", "aria-labelledby": "dgr-tab-past" }, [
            el("div", { "class": "dgr-part dgr-past" }),
          ]),
        ]),
        el("div", { "class": "dgr-foot" }, [el("a", { "class": "dgr-site", target: "_blank", rel: "noopener" }),
          opts.signOut ? el("button", { type: "button", "class": "dgr-signout", text: opts.signOut.text, onclick: function () { opts.signOut.onClick(); } }) : null]),
      ]),
    ]);
    p._input = input;
    radio.panel = p;
    radio.doc.body.appendChild(p);
  }
  /** Opens the Queue panel, on [tab] when given (else the one last picked). */
  function openRadioQueue(tab) {
    if (!radio || !radio.panel.hidden) return;
    // The page shows the Queue somewhere bigger than this card's own page (another frame over it).
    if (opts.openQueue && opts.openQueue()) return;
    if (tab) radioTab(tab, true);
    radio.pick = false;
    radio.panel.hidden = false;
    radio.poller.refresh();
    renderRadioPanel();
    renderRadio();
    var first = radioQueueTab() === "mine" && radio.snap && radio.snap.me ? radio.panel._input : radio.panel.querySelector(".dgr-tabs [aria-selected=true]");
    try { first.focus({ preventScroll: true }); } catch (e) { /* not focusable yet */ }
  }
  /** The Queue's tabs: the room's queue, your own (with the search), and what played. */
  var RADIO_TABS = ["next", "mine", "past"];
  /** The tab picked, kept in prefs (queueTab); Up next until one is. */
  function radioQueueTab() {
    var t = opts.prefs.get("queueTab");
    return RADIO_TABS.indexOf(t) >= 0 ? t : "next";
  }
  function radioTab(tab, quiet) {
    if (RADIO_TABS.indexOf(tab) < 0) return;
    opts.prefs.set("queueTab", tab);
    if (quiet) return;
    renderRadioPanel();
    var b = radio.panel.querySelector("#dgr-tab-" + tab);
    try { b.focus({ preventScroll: true }); } catch (e) { /* not focusable */ }
    radio.panel.querySelector(".dgr-scroll").scrollTop = 0;
  }
  /** Arrows, Home and End move between the tabs, as tabs do. */
  function radioTabKey(e) {
    var at = RADIO_TABS.indexOf(radioQueueTab()), n = RADIO_TABS.length;
    var to = e.key === "ArrowRight" ? (at + 1) % n : e.key === "ArrowLeft" ? (at + n - 1) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    radioTab(RADIO_TABS[to]);
  }
  /**
   * What played before, newest first (DGG Radio's public GET /api/history, 20 a page):
   * asked for only while that tab shows, again when the track on air changes, and a page
   * further on each "Older". The track playing now is on the display, so it's left out.
   */
  function radioLoadPast(more) {
    var r = radio, past = r.past;
    var key = r.slug + "/" + (r.snap && r.snap.current ? r.snap.current.id : "");
    if (past.loading || (!more && past.key === key)) return;
    var page = more ? past.page + 1 : 1;
    past.key = key; past.loading = true; past.error = null;
    radioCall("GET", "/api/history?station=" + encodeURIComponent(r.slug) + "&limit=" + RADIO_PAST_PAGE + "&page=" + page).then(function (a) {
      if (radio !== r) return;
      past.loading = false;
      if (!radioOk(a) || !a.body || !Array.isArray(a.body.entries)) {
        past.error = radioErrorText(a);
        if (!more) past.key = null;
      } else {
        var got = a.body.entries.filter(function (x) { return x && x.media && x.media.title && x.status !== "playing"; });
        var have = more ? past.entries : [];
        past.entries = have.concat(got.filter(function (x) { return !have.some(function (h) { return h.id === x.id; }); }));
        past.page = page;
        past.more = page * RADIO_PAST_PAGE < (a.body.total | 0);
      }
      renderRadioPanel();
    });
  }
  var RADIO_PAST_PAGE = 20;
  /** When a track started, as this computer's clock reads it: the time today, else the date too. */
  function radioWhen(iso, now) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    var time = ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2);
    var today = new Date(now);
    return d.toDateString() === today.toDateString() ? time : d.getDate() + " " + "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ")[d.getMonth()] + " " + time;
  }
  function closeRadioQueue() {
    if (!radio || radio.panel.hidden) return;
    radio.panel.hidden = true;
    radioPreview(null);
    opts.onQueueClose();
    renderRadio();
    try { radio.button.focus({ preventScroll: true }); } catch (e) { /* the card is minimised */ }
  }
  function radioTrackRow(item, extra) {
    var m = item.media || item;
    var by = item.requestedBy ? item.requestedBy.username : null;
    var mine = !!(item.requestedBy && radioMe() && item.requestedBy.id === radioMe().id);
    var over = radioLimitNote(radioLimit(radio && radio.snap), m.durationSeconds);
    var provider = m.provider === "youtube" ? el("span", { "class": "dgr-yt", text: "YouTube" }) : m.provider === "soundcloud" ? el("span", { "class": "dgr-sc", text: "SoundCloud" }) : null;
    return el("div", { "class": "dgr-track" }, [
      el("div", {}, [
        m.canonicalUrl || m.url ? el("a", { href: m.canonicalUrl || m.url, target: "_blank", rel: "noopener noreferrer", style: "color:inherit;text-decoration:none;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap", title: m.title }, [el("strong", { text: m.title })]) : el("strong", { text: m.title }),
        el("span", {}, [m.artist || "", by ? el("span", { "class": mine ? "dgr-mine" : "", text: (m.artist ? " · " : "") + (mine ? "you" : by) }) : null,
          !by && provider ? (m.artist ? " · " : "") : null, !by ? provider : null]),
        over ? el("span", { "class": "dgr-over", text: over }) : null,
      ]),
      el("time", { text: radioTime(m.durationSeconds) }),
    ].concat(extra || []));
  }
  /** The Queue panel, drawn again from what's known. Its input keeps what's typed. */
  function renderRadioPanel() {
    if (!radio || !radio.panel) return;
    var p = radio.panel, snap = radio.snap, me = snap && snap.me;
    var name = radioStationName();
    p.querySelector(".dgr-station-name").textContent = name;
    var site = p.querySelector(".dgr-site");
    site.href = radioStationUrl(radio.slug); site.textContent = radioOpenText(name, radio.slug);
    var out = p.querySelector(".dgr-signout");
    if (out) out.hidden = !me;
    if (radio.button) radio.button.classList.toggle("is-active", !p.hidden);

    var notes = p.querySelector(".dgr-notices");
    notes.textContent = "";
    if (radio.queueNotice) {
      notes.appendChild(el("div", { "class": "dgr-panel-notice", role: "status" }, [el("span", { text: radio.queueNotice }),
        el("button", { type: "button", "class": "dgr-dismiss", title: "Dismiss", "aria-label": "Dismiss", onclick: function () { radio.queueNotice = null; renderRadio(); renderRadioPanel(); } }, [radioIcon("x")])]));
    }
    ((snap && snap.myNotices) || []).forEach(function (n) {
      notes.appendChild(el("div", { "class": "dgr-panel-notice", role: "status" }, [el("span", { text: "“" + n.title + "”: " + n.message }),
        el("button", { type: "button", "class": "dgr-dismiss", title: "Dismiss", "aria-label": "Dismiss", onclick: function () {
          radioWrite("DELETE", "/api/queue/" + encodeURIComponent(n.queueItemId) + "/notice");
        } }, [radioIcon("x")])]));
    });

    var adding = p.querySelector(".dgr-adding");
    adding.hidden = !me;
    var limit = radioLimit(snap), limitLine = p.querySelector(".dgr-limit");
    limitLine.hidden = !limit;
    limitLine.textContent = limit ? radioLimitText(limit) : "";
    var msg = p.querySelector(".dgr-msg");
    msg.textContent = "";
    if (radio.panelMsg) msg.appendChild(el("p", { "class": radio.panelOk ? "dgr-ok" : "dgr-error", role: "status" }, radio.panelMsg));
    // Signed out with a preview open: it closes (and draws the panel again).
    if (!me && radio.preview) return radioPreview(null);
    var results = p.querySelector(".dgr-results");
    // Drawn again only when they change: a new frame would restart a preview that's playing.
    var drawn = [radio.results, radio.preview, radio.busy, !!me, limit && limit.max, limit && limit.now];
    var same = radio.resultsDrawn && drawn.every(function (x, i) { return x === radio.resultsDrawn[i]; });
    radio.resultsDrawn = drawn;
    if (!same) results.textContent = "";
    if (!same && me && radio.results) {
      if (!radio.results.length) results.appendChild(el("p", { text: "Nothing found." }));
      radio.results.forEach(function (r) {
        var open = radio.preview === r.url;
        var add = el("button", { type: "button", "class": "dgr-icon", title: "Add to your queue", "aria-label": "Add " + r.title + " to your queue",
          onclick: function () { radioAdd(r.url, r.title); } }, [radioIcon("plus")]);
        add.disabled = radio.busy || radioTooLong(limit, r.durationSeconds);
        var source = opts.preview ? radioPreviewSource(r) : null;
        var row = radioTrackRow(r, [
          source ? el("button", { type: "button", "class": "dgr-icon", "aria-pressed": open ? "true" : "false",
            title: open ? "Close the preview" : "Preview here. The station is muted for you while it plays.",
            "aria-label": (open ? "Close the preview of " : "Preview ") + r.title,
            onclick: function () { radioPreview(open ? null : r.url); } }, [radioIcon(open ? "x" : "play")]) : null,
          el("a", { "class": "dgr-icon", href: r.url, target: "_blank", rel: "noopener noreferrer",
            title: "Open the original on " + (r.provider === "soundcloud" ? "SoundCloud" : "YouTube"), "aria-label": "Open " + r.title + " on " + (r.provider === "soundcloud" ? "SoundCloud" : "YouTube") }, [radioIcon("open")]),
          add,
        ]);
        if (open && source) {
          row.appendChild(el("div", { "class": "dgr-preview dgr-preview-" + r.provider }, [
            el("iframe", { src: source, title: "Preview of " + r.title, allow: "autoplay; encrypted-media" }),
          ]));
        }
        results.appendChild(row);
      });
    }
    p.querySelectorAll(".dgr-adding button").forEach(function (b) { if (b.type === "submit") b.disabled = radio.busy; });
    p.querySelectorAll(".dgr-filter button").forEach(function (b) {
      b.setAttribute("aria-pressed", b.getAttribute("data-provider") === radio.provider ? "true" : "false");
      b.disabled = radio.busy;
    });

    var signin = p.querySelector(".dgr-signin");
    signin.textContent = "";
    if (snap && !me && opts.signIn) {
      signin.appendChild(el("p", {}, [el("a", { href: opts.signIn.href, target: "_blank", rel: "noopener", text: "Sign in to DGG Radio", onclick: radioSignIn }),
        " to add tracks and see your queue."].concat(limit ? [" " + radioLimitText(limit)] : [])));
    }

    // The tabs, with how many wait in each queue.
    var tab = radioQueueTab(), mine = (me && snap.myQueue) || [];
    var labels = { next: "Up next" + (snap && snap.queue.length ? " · " + snap.queue.length : ""), mine: "Your queue" + (mine.length ? " · " + mine.length : ""), past: "Played before" };
    RADIO_TABS.forEach(function (t) {
      var b = p.querySelector("#dgr-tab-" + t), on = t === tab;
      b.textContent = labels[t];
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
      p.querySelector("#dgr-list-" + t).hidden = !on;
    });

    var turn = radioTurnText(radioMyTurn(snap, radio.offset, Date.now()));
    var yours = p.querySelector(".dgr-yours");
    yours.textContent = "";
    if (me) {
      var elsewhere = snap.tunedStation && snap.tunedStation.slug !== snap.station.slug;
      if (elsewhere && mine.length) {
        yours.appendChild(el("p", {}, ["Your tracks wait at " + snap.tunedStation.name + ". ",
          el("a", { href: radioStationUrl(snap.tunedStation.slug), target: "_blank", rel: "noopener", text: "Open it" })]));
      } else if (snap.inQueue) {
        var leave = el("button", { type: "button", text: "Leave queue", title: "Give up your seat in the rotation", onclick: function () { radioSeat(false); } });
        leave.disabled = radio.busy;
        yours.appendChild(el("p", {}, [el("span", { "class": "dgr-turn-text", text: turn + "." }), " ", leave]));
      } else if (mine.length) {
        var join = el("button", { type: "button", "class": "dgr-primary", onclick: function () { radioSeat(true); } }, [el("span", { "class": "dgr-word", text: "Join queue" })]);
        join.disabled = radio.busy || !snap.onAir;
        yours.appendChild(el("p", {}, ["Nothing of yours plays until you join. ", join]));
      }
      if (!mine.length) yours.appendChild(el("p", { text: "Nothing waiting. Add a link or search above." }));
      mine.forEach(function (item, i) {
        // The top one plays first on your turn: move one there, or a place up or down.
        var moves = [
          ["top", "Move to top", "Move " + item.media.title + " to the top of your queue", 0, i === 0],
          ["chevronUp", "Move up", "Move " + item.media.title + " up", i - 1, i === 0],
          ["chevron", "Move down", "Move " + item.media.title + " down", i + 1, i === mine.length - 1],
        ].map(function (m) {
          var b = el("button", { type: "button", "class": "dgr-icon", title: m[1], "aria-label": m[2], onclick: function () { radioMove(item, m[3]); } }, [radioIcon(m[0])]);
          b.disabled = radio.busy || m[4];
          return b;
        });
        var w = el("button", { type: "button", "class": "dgr-icon", title: "Withdraw", "aria-label": "Withdraw " + item.media.title,
          onclick: function () { radioWithdraw(item); } }, [radioIcon("x")]);
        w.disabled = radio.busy;
        yours.appendChild(radioTrackRow(item, moves.concat(w)));
      });
    }

    var next = p.querySelector(".dgr-next");
    next.textContent = "";
    if (snap) {
      if (turn) next.appendChild(el("p", { "class": "dgr-turn dgr-turn-text", text: turn + "." }));
      if (!snap.onAir) next.appendChild(el("p", { text: "The station is off air." }));
      else if (!snap.queue.length) next.appendChild(el("p", { text: "Nobody's waiting." }));
      snap.queue.forEach(function (item) {
        var row = radioTrackRow(item);
        if (me && item.requestedBy && item.requestedBy.id === me.id) row.classList.add("is-mine");
        if (item.away) { row.classList.add("is-away"); row.title = "Their turn is being passed over: they seem away"; }
        next.appendChild(row);
      });
    } else next.appendChild(el("p", { text: radio.trouble || "Loading…" }));

    // What played before: asked for only while its tab shows.
    if (tab === "past" && !p.hidden) radioLoadPast(false);
    var past = p.querySelector(".dgr-past"), pa = radio.past;
    past.textContent = "";
    if (pa.error) past.appendChild(el("p", { "class": "dgr-error", role: "status", text: pa.error }));
    else if (!pa.entries.length) past.appendChild(el("p", { text: pa.loading || !pa.key ? "Loading what played…" : "Nothing has played yet." }));
    pa.entries.forEach(function (item) {
      var m = item.media, url = m.canonicalUrl || m.url;
      var add = me && url ? el("button", { type: "button", "class": "dgr-icon", title: "Add to your queue", "aria-label": "Add " + m.title + " to your queue",
        onclick: function () { radioAdd(url, m.title); } }, [radioIcon("plus")]) : null;
      if (add) add.disabled = radio.busy || radioTooLong(limit, m.durationSeconds);
      var votes = el("span", { "class": "dgr-past-votes", title: item.upvotes + " up, " + item.downvotes + " down", "aria-label": item.upvotes + " up, " + item.downvotes + " down" },
        [radioIcon("up"), String(item.upvotes), radioIcon("down"), String(item.downvotes)]);
      var row = radioTrackRow(item, [votes, add]);
      var when = radioWhen(item.startedAt, Date.now());
      if (when) row.insertBefore(el("span", { "class": "dgr-past-when", title: "Started " + new Date(item.startedAt).toLocaleString(), text: when }), row.querySelector("time"));
      if (item.status === "skipped") { row.classList.add("is-skipped"); row.title = "Skipped"; }
      past.appendChild(row);
    });
    if (pa.more && !pa.error) {
      var older = el("button", { type: "button", text: pa.loading ? "Loading…" : "Older", onclick: function () { radioLoadPast(true); renderRadioPanel(); } });
      older.disabled = pa.loading;
      past.appendChild(el("p", { "class": "dgr-past-more" }, [older]));
    }
  }
  function radioPanelSay(text, ok) {
    radio.panelMsg = text ? [].concat(text) : null;
    radio.panelOk = !!ok;
    renderRadioPanel();
  }
  function radioSubmit(input) {
    var text = input.value.trim();
    if (!text || radio.busy) return;
    var link = radioLink(text);
    if (link) { radioAdd(link, null).then(function (ok) { if (ok) { input.value = ""; input.dispatchEvent(new Event("input")); } }); return; }
    if (text.length < 2) return radioPanelSay("Type at least two letters.");
    radioSearch(text.slice(0, 120));
  }
  /** All, YouTube or SoundCloud: a search already shown is asked again, else it's the next one's. */
  function radioFilter(provider) {
    if (!radio || radio.busy || radio.provider === provider) return;
    radio.provider = provider;
    if (radio.query && radio.results) radioSearch(radio.query);
    else renderRadioPanel();
  }
  /** Opens a result's preview (its url), or closes the open one (null). Nothing is added; the station plays on. */
  function radioPreview(url) {
    if (!radio || radio.preview === url) return;
    var was = radio.preview;
    radio.preview = url;
    if (!url || !was) opts.onPreview(!!url);
    if (radio.panel) renderRadioPanel();
  }
  /** Search, on submit only: each one costs the station a YouTube lookup, 10 a minute at most. */
  function radioSearch(q) {
    var wait = Math.max(radioSearchWait(radio.searchTimes, Date.now()), radio.searchRest - Date.now());
    if (wait > 0) return radioPanelSay("That's ten searches this minute. Search again in " + Math.ceil(wait / 1000) + " s.");
    radio.searchTimes = radio.searchTimes.filter(function (t) { return Date.now() - t < 60000; }).concat(Date.now());
    var r = radio;
    r.query = q;
    radioPreview(null);
    r.busy = true; radioPanelSay("Searching…", true);
    radioCall("GET", "/api/search?q=" + encodeURIComponent(q) + "&provider=" + r.provider).then(function (a) {
      if (radio !== r) return;
      r.busy = false;
      if (a && a.status === 401) { radioSignedOut(); r.results = null; radioPanelSay("Signed out of DGG Radio."); renderRadio(); return; }
      if (a && a.status === 429) r.searchRest = Date.now() + a.wait;
      if (!radioOk(a) || !a.body || !Array.isArray(a.body.results)) { r.results = null; radioPanelSay(radioErrorText(a)); return; }
      r.results = a.body.results.filter(function (x) { return x && x.url && x.title; }).slice(0, 20);
      radioPanelSay(a.body.youtube === "failed" ? "YouTube didn't answer; these are from SoundCloud." : a.body.youtube === "empty" ? "YouTube gave nothing for that, signed out." : null);
    });
  }
  function radioAdd(url, title) {
    var r = radio;
    return radioWrite("POST", radioPath(r.slug, "/queue"), { url: url }).then(function (a) {
      if (radio !== r) return false;
      if (radioOk(a)) {
        var seated = r.snap && r.snap.inQueue;
        radioPanelSay((title ? "Added “" + title + "”." : "Added to your queue.") + (seated ? "" : " It plays once you join the queue."), true);
        return true;
      }
      var code = a && a.error && a.error.code;
      if (code === "QUEUED_ELSEWHERE") radioPanelSay([radioErrorText(a) + " ", el("a", { href: radioStationUrl(r.slug), target: "_blank", rel: "noopener", text: "Move them on DGG Radio" })]);
      else radioPanelSay(radioErrorText(a));
      return false;
    });
  }
  /** One of your tracks to place [to], counted from the top of the rest of your queue. */
  function radioMove(item, to) {
    if (radio.busy) return;
    radioWrite("PATCH", "/api/queue/order", { ids: [item.id], to: Math.max(0, to) }).then(function (a) {
      if (radio && !radioOk(a)) radioPanelSay(radioErrorText(a));
    });
  }
  function radioWithdraw(item) {
    radioWrite("POST", "/api/queue/withdraw", { ids: [item.id] }).then(function (a) {
      if (radio && !radioOk(a)) radioPanelSay(radioErrorText(a));
    });
  }
  function radioSeat(join) {
    radioWrite(join ? "PUT" : "DELETE", radioPath(radio.slug, "/queue/seat")).then(function (a) {
      if (!radio || radioOk(a)) return;
      radioPanelSay(a && a.error && a.error.code === "QUEUE_EMPTY" ? "Add a track first: there's nothing of yours to play." : radioErrorText(a));
    });
  }


  // The station list, for the card's station selector: asked when the card starts and
  // when the selector opens, at most once in five minutes.
  var radioStations = { list: null, at: 0, asking: false };
  function radioLoadStations() {
    if (radioStations.asking || Date.now() - radioStations.at < 5 * 60000) return;
    radioStations.asking = true;
    radioCall("GET", "/api/stations").then(function (a) {
      radioStations.asking = false;
      radioStations.at = Date.now();
      if (radioOk(a) && a.body && Array.isArray(a.body.stations)) {
        radioStations.list = a.body.stations.filter(function (s) { return s && typeof s.slug === "string" && /^[a-z0-9][a-z0-9-]{1,31}$/.test(s.slug) && typeof s.name === "string"; })
          .map(function (s) { return { slug: s.slug, name: s.name.slice(0, 80), onAir: s.onAir !== false, stream: radioStreamKey(s.streamChannel) }; });
      }
      if (radio) { renderRadio(); renderRadioRemote(); radioChanged(); }
    });
  }
  /**
   * The channel a station streams to (its streamChannel, set by its admin), as destiny.gg
   * spells an embed: "kick/dggjams", the id in lower case; null for none or anything else.
   */
  function radioStreamKey(c) {
    if (!c || typeof c !== "object" || RADIO_STREAM_PLATFORMS.indexOf(c.platform) < 0 || typeof c.id !== "string" || !/^[\w.-]{1,64}$/.test(c.id)) return null;
    return c.platform + "/" + c.id.toLowerCase();
  }
  var RADIO_STREAM_PLATFORMS = ["kick", "youtube", "twitch", "angelthump"];
  /** The stream of the station shown, once the stations list is in; null for none. */
  function radioStationStream() {
    var me = radio && (radioStations.list || []).filter(function (s) { return s.slug === radio.slug; })[0];
    return me ? me.stream : null;
  }
  /**
   * The page says the station's stream plays here with sound (true) or not. Meanwhile a
   * signed-in listener is counted with the station as the Glorp app is (POST presence:
   * listening for 90 s after each true, so once a minute; false when it stops), the lamp
   * says so, and a radio tab playing too can be paused from the card.
   */
  function radioStreamHere(on) {
    var r = radio;
    on = !!on;
    if (r.streamHere === on) return;
    r.streamHere = on;
    log("the station's stream " + (on ? "plays here" : "stopped here"));
    clearInterval(r.presence);
    r.presence = null;
    if (on) {
      radioPresence(true);
      r.presence = setInterval(guard("radio presence", function () { if (radio === r) radioPresence(true); }), RADIO_PRESENCE_EVERY);
    } else if (r.snap && r.snap.me) radioPresence(false);
    renderRadioRemote();
    radioChanged();
  }
  var RADIO_PRESENCE_EVERY = 60000;
  function radioPresence(listening) {
    var r = radio;
    if (!r.snap || !r.snap.me) return;
    radioCall("POST", radioPath(r.slug, "/presence"), { listening: listening }).then(function (a) {
      if (radio !== r) return;
      if (a && a.status === 401) { radioSignedOut(); renderRadio(); }
      else if (radioOk(a)) r.poller.wake();
    });
  }
  /** A sign-in link was followed: the station is asked more often until the listener is signed in. */
  function radioSignIn(e) {
    radio.signInAt = Date.now();
    if (opts.signIn.onClick) opts.signIn.onClick(e);
  }

  return {
    start: start,
    stop: stop,
    API: RADIO_API,
    LOGIN: RADIO_LOGIN,
    ORIGIN: RADIO_ORIGIN,
    // For a userscript's requests, with the manager's GM.xmlHttpRequest (send(xhr, method, path, body)).
    send: radioSend,
    // For a page's requests: fetchSend(api, method, path, body, token or null, cookie (false: none)).
    fetchSend: radioFetch,
    stationUrl: radioStationUrl,
    pixels: RADIO_PIXELS,
    pixelSvg: radioPixelSvg,
  };
})();
