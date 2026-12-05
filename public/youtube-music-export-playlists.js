/**
 * Exports your YouTube Music playlists to a JSON file you can import into DGG Radio.
 *
 * Private playlists and Liked Music are only readable while you are signed in,
 * so this asks YouTube Music the same questions its own pages ask, from its own
 * page, with your session. Nothing leaves your browser except those requests to
 * music.youtube.com.
 *
 * 1. Open https://music.youtube.com and sign in.
 * 2. Open the browser console: F12, or Ctrl+Shift+J in Chrome and Edge,
 *    Ctrl+Shift+K in Firefox (Cmd+Option+J or Cmd+Option+K on a Mac).
 * 3. Paste this whole file in and press Enter. If the browser refuses
 *    the paste, type "allow pasting", press Enter on its own, then paste again.
 *    That warning is worth reading, and this file is worth reading before you
 *    trust it.
 * 4. It saves `youtube-music-playlists.json` to your downloads. Import that
 *    file on DGG Radio's import page.
 *
 * It only reads. Nothing here writes to, renames, or deletes anything on YouTube.
 */

(async () => {
  /** DGG Radio keeps at most this many tracks in one playlist. */
  const MAX_TRACKS = 5000;
  /** A pause between requests, so a big library is read at a person's pace. */
  const PAUSE_MS = 150;

  if (location.origin !== 'https://music.youtube.com') {
    console.error('Run this on https://music.youtube.com, signed in.');
    return;
  }
  const config = window.ytcfg?.data_ ?? {};
  if (!config.INNERTUBE_CONTEXT) {
    console.error('This page has no YouTube Music session data. Reload music.youtube.com and run this again.');
    return;
  }

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /** The signed-in header YouTube's own pages send: a hash of the SAPISID cookie, the time and the origin. */
  const authorization = async () => {
    const cookie = (name) => document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]+)`))?.[1];
    const sapisid = cookie('SAPISID') ?? cookie('__Secure-3PAPISID');
    if (!sapisid) return null;
    const time = Math.floor(Date.now() / 1000);
    const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(`${time} ${sapisid} ${location.origin}`));
    const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    return `SAPISIDHASH ${time}_${hex}`;
  };

  const browse = async (body) => {
    await sleep(PAUSE_MS);
    const headers = {
      'Content-Type': 'application/json',
      'X-Origin': location.origin,
      'X-Goog-AuthUser': String(config.SESSION_INDEX ?? 0),
    };
    const auth = await authorization();
    if (auth) headers.Authorization = auth;
    if (config.VISITOR_DATA) headers['X-Goog-Visitor-Id'] = config.VISITOR_DATA;
    const response = await fetch('/youtubei/v1/browse?prettyPrint=false', {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({ context: config.INNERTUBE_CONTEXT, ...body }),
    });
    if (!response.ok) throw new Error(`YouTube Music answered ${response.status}.`);
    return response.json();
  };

  /** Every object in an answer. Its layout changes now and then; the renderer names change far less. */
  function* walk(node) {
    if (!node || typeof node !== 'object') return;
    yield node;
    for (const value of Object.values(node)) yield* walk(value);
  }
  const text = (field) => (field?.runs ?? []).map((run) => run.text).join('') || field?.simpleText || '';
  const first = (root, key) => {
    for (const node of walk(root)) if (node[key]) return node[key];
    return null;
  };
  /** The token for the next page of a list, in either of the two shapes YouTube uses. */
  const nextToken = (items) => {
    for (const node of walk(items)) {
      const token =
        node.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token ??
        node.nextContinuationData?.continuation;
      if (token) return token;
    }
    return null;
  };

  // ---- Which playlists: the library's Playlists page, every page of it.

  const libraryPlaylists = async () => {
    const found = new Map();
    const collect = (answer) => {
      for (const node of walk(answer)) {
        const item = node.musicTwoRowItemRenderer ?? node.musicResponsiveListItemRenderer;
        const browseId = item?.navigationEndpoint?.browseEndpoint?.browseId;
        if (!browseId?.startsWith('VL') || found.has(browseId)) continue;
        const name = text(item.title) || text(item.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text);
        const about = text(item.subtitle) || text(item.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text);
        if (name) found.set(browseId, { browseId, name, about });
      }
    };
    let answer = await browse({ browseId: 'FEmusic_liked_playlists' });
    collect(answer);
    for (let token = nextToken(answer); token; token = nextToken(answer)) {
      answer = await browse({ continuation: token });
      collect(answer);
    }
    // Liked Music is a playlist like the rest, but not always a tile in the library.
    if (!found.has('VLLM')) found.set('VLLM', { browseId: 'VLLM', name: 'Liked Music', about: 'Auto playlist' });
    // Episodes for later holds podcast episodes, not music.
    found.delete('VLSE');
    return [...found.values()];
  };

  // ---- What is in one playlist.

  const track = (item) => {
    const columns = (item.flexColumns ?? []).map((column) => column.musicResponsiveListItemFlexColumnRenderer?.text);
    const title = text(columns[0]);
    const artists = (columns[1]?.runs ?? [])
      .filter((run) => run.navigationEndpoint?.browseEndpoint)
      .map((run) => run.text);
    const byline = artists.length ? artists.join(', ') : text(columns[1]).split(' • ')[0];
    const videoId =
      item.playlistItemData?.videoId ??
      item.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint
        ?.watchEndpoint?.videoId;
    const length = text(item.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text);
    const durationSeconds = length
      ? length.split(':').reduce((total, part) => total * 60 + Number(part), 0)
      : null;
    return {
      videoId,
      title: [byline, title].filter(Boolean).join(' – '),
      artists: byline,
      name: title,
      durationSeconds: Number.isFinite(durationSeconds) ? durationSeconds : null,
    };
  };

  /**
   * A playlist page holds its tracks in one shelf, and below it suggestions
   * that are not in the playlist, so only that shelf and its own following
   * pages are read.
   */
  const playlistTracks = async (browseId) => {
    const answer = await browse({ browseId });
    const shelf = first(answer, 'musicPlaylistShelfRenderer') ?? first(answer, 'musicShelfRenderer');
    if (!shelf) return { tracks: [], unavailable: [] };
    let items = shelf.contents ?? [];
    let token = nextToken(items) ?? nextToken(shelf.continuations);
    const rows = [];
    const take = (list) => {
      for (const entry of list ?? []) if (entry.musicResponsiveListItemRenderer) rows.push(entry.musicResponsiveListItemRenderer);
    };
    take(items);
    while (token && rows.length < MAX_TRACKS) {
      const more = await browse({ continuation: token });
      items =
        more.onResponseReceivedActions?.flatMap((action) => action.appendContinuationItemsAction?.continuationItems ?? []) ??
        more.continuationContents?.musicPlaylistShelfContinuation?.contents ??
        [];
      take(items);
      token = nextToken(items) ?? nextToken(more.continuationContents?.musicPlaylistShelfContinuation?.continuations);
    }

    const tracks = [];
    const unavailable = [];
    for (const row of rows.slice(0, MAX_TRACKS)) {
      const parsed = track(row);
      if (!parsed.videoId) {
        unavailable.push({ title: parsed.title || 'Untitled' });
        continue;
      }
      tracks.push({
        provider: 'youtube',
        providerMediaId: parsed.videoId,
        title: parsed.title,
        artists: parsed.artists,
        name: parsed.name,
        durationSeconds: parsed.durationSeconds,
      });
    }
    return { tracks, unavailable };
  };

  try {
    const playlists = await libraryPlaylists();
    console.log(`${playlists.length} playlist(s) in your library to read.`);

    const exported = [];
    for (const playlist of playlists) {
      const { tracks, unavailable } = await playlistTracks(playlist.browseId);
      console.log(
        `  ${playlist.name}: ${tracks.length} tracks` +
          (unavailable.length ? ` (${unavailable.length} with no video: removed, or your own uploads)` : ''),
      );
      exported.push({
        id: playlist.browseId.slice(2),
        name: playlist.name,
        about: playlist.about,
        tracks,
        unavailable,
      });
    }

    const file = {
      source: 'youtube-music',
      kind: 'playlists',
      exportedAt: new Date().toISOString(),
      playlists: exported,
    };

    // Kept on the window as well, so `copy(youtubeMusicExport)` is there if the
    // download is blocked or lands somewhere unhelpful.
    window.youtubeMusicExport = file;
    const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 1)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'youtube-music-playlists.json';
    link.click();
    URL.revokeObjectURL(url);

    const total = exported.reduce((sum, playlist) => sum + playlist.tracks.length, 0);
    console.log(
      `Saved youtube-music-playlists.json — ${exported.length} playlist(s), ${total} tracks. ` +
        'Also available here as youtubeMusicExport; run copy(youtubeMusicExport) to put it on the clipboard.',
    );
  } catch (error) {
    console.error('Export failed:', error.message ?? error);
  }
})();
