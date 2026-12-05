import { Copy, Upload } from 'lucide-react';
import { useState, type DragEvent } from 'react';
import { sitePath } from '../client/paths';
import { importRequests, initialChoice, isMix, mergeResults, playlistName } from '../client/playlistImport';
import {
  playlistFileSchema,
  type ApiErrorBody,
  type PlaylistFile,
  type PlaylistImportResult,
} from '../shared/contracts';
import { useToast } from './Toasts';
import { usePlaylistLibrary } from './usePlaylistLibrary';
import './PlaylistsPage.css';
import './ImportPage.css';

interface ImportPageProps {
  apiUrl: string;
}

const SOURCE_NAMES: Record<PlaylistFile['source'], string> = {
  'youtube-music': 'YouTube Music',
  queup: 'QueUp',
};

const SNIPPETS = {
  'youtube-music': sitePath('/youtube-music-export-playlists.js'),
  queup: sitePath('/queup-export-playlists.js'),
} as const;

type Outcome = PlaylistImportResult['playlists'][number];

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Moving a library in from elsewhere: how to export it with each source's
 * snippet, then the file, the playlists to bring, and what came across.
 */
export default function ImportPage({ apiUrl }: ImportPageProps) {
  const library = usePlaylistLibrary(apiUrl, []);
  const toast = useToast();
  const [file, setFile] = useState<PlaylistFile | null>(null);
  const [chosen, setChosen] = useState<Set<number>>(new Set());
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome[] | null>(null);
  const importing = progress !== null;
  const owned = new Set(library.playlists.map((playlist) => playlist.name.toLowerCase()));

  async function copySnippet(source: PlaylistFile['source']) {
    try {
      const response = await fetch(SNIPPETS[source]);
      if (!response.ok) throw new Error();
      await navigator.clipboard.writeText(await response.text());
      toast(`Copied the ${SOURCE_NAMES[source]} snippet.`, 'info');
    } catch {
      toast('Could not copy it. Open the snippet and copy it from there.');
    }
  }

  async function read(picked: File) {
    setError(null);
    setOutcome(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(await picked.text());
    } catch {
      setError('That file is not JSON. Use the file one of the snippets saved.');
      return;
    }
    const checked = playlistFileSchema.safeParse(parsed);
    if (!checked.success) {
      setError('That file is not one the snippets save. Run the snippet again and use the file it saves.');
      return;
    }
    setFile(checked.data);
    setChosen(initialChoice(checked.data));
  }

  function drop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    setDragging(false);
    const [picked] = event.dataTransfer.files;
    if (picked && !importing) void read(picked);
  }

  function toggle(index: number) {
    setChosen((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }

  /**
   * One request after another. The station limits imports per minute, so a
   * refusal is waited out rather than reported; anything else stops the
   * import and shows what had already come across.
   */
  async function start() {
    if (!file) return;
    const requests = importRequests(file, chosen);
    const results: PlaylistImportResult[] = [];
    setError(null);
    setOutcome(null);
    try {
      for (let index = 0; index < requests.length; ) {
        setProgress(
          requests.length > 1 ? `Importing part ${index + 1} of ${requests.length}...` : 'Importing...',
        );
        const response = await fetch(`${apiUrl}/api/playlists/import`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(requests[index]),
        });
        if (response.status === 429) {
          const seconds = Number(response.headers.get('Retry-After')) || 30;
          setProgress(`The station takes a few imports a minute. Carrying on in ${seconds} s...`);
          await wait(seconds * 1000);
          continue;
        }
        const payload = await response.json().catch(() => null);
        if (!response.ok) {
          throw new Error((payload as ApiErrorBody | null)?.error.message ?? 'The import failed.');
        }
        results.push(payload as PlaylistImportResult);
        index += 1;
      }
    } catch (cause) {
      setError(
        `${cause instanceof Error ? cause.message : 'The import failed.'}` +
          (results.length ? ' What came across before that is listed below; import the file again for the rest.' : ''),
      );
    } finally {
      setProgress(null);
    }
    if (results.length) {
      setOutcome(mergeResults(file, chosen, results));
      await library.refresh();
    }
  }

  const chosenTracks = file
    ? file.playlists.reduce((total, playlist, index) => total + (chosen.has(index) ? playlist.tracks.length : 0), 0)
    : 0;

  return (
    <div className="playlists-app">
      <main className="playlists-main import-main">
        <header className="playlists-heading">
          <h1>Import playlists</h1>
          <a href={sitePath('/playlists')}>Back to your playlists</a>
        </header>

        <p className="import-intro">
          Your playlists on another service can only be read by you, signed in there, so the export runs in your
          own browser: a short snippet you paste into that site's console reads your playlists and saves them to
          a file. It only reads. Then bring the file here. Importing again later adds what is new to playlists
          of the same name.
        </p>

        <div className="import-sources">
          <section>
            <h2>YouTube Music</h2>
            <ol>
              <li>
                Open <a href="https://music.youtube.com" target="_blank" rel="noreferrer">music.youtube.com</a>,
                signed in.
              </li>
              <li>
                Open the console: F12, or Ctrl+Shift+J in Chrome and Edge, Ctrl+Shift+K in Firefox (on a Mac,
                Cmd+Option+J or Cmd+Option+K).
              </li>
              <li>
                Paste the snippet and press Enter. If the browser refuses the paste, type <code>allow pasting</code>,
                press Enter, then paste the snippet again.
              </li>
              <li>
                It reads every playlist in your library, Liked Music included, and saves{' '}
                <code>youtube-music-playlists.json</code>.
              </li>
            </ol>
            <SnippetActions source="youtube-music" onCopy={copySnippet} />
            <p className="import-note">
              Songs you uploaded to YouTube Music yourself have no YouTube video, so they stay behind and are
              listed after the import.
            </p>
            <p className="import-note">
              On Spotify, Apple Music, Tidal or Deezer? Copy your playlists into YouTube Music first with{' '}
              <a href="https://www.tunemymusic.com/?mode=youtubemusic" target="_blank" rel="noreferrer">
                TuneMyMusic
              </a>
              , then run the snippet above. YouTube Music needs only a Google account, no subscription, and
              TuneMyMusic's transfers into it are free up to a limit per transfer.
            </p>
          </section>

          <section>
            <h2>QueUp</h2>
            <ol>
              <li>
                Open <a href="https://queup.net" target="_blank" rel="noreferrer">queup.net</a>, signed in.
              </li>
              <li>
                Open the console: F12, or Ctrl+Shift+J in Chrome and Edge, Ctrl+Shift+K in Firefox (on a Mac,
                Cmd+Option+J or Cmd+Option+K).
              </li>
              <li>
                Paste the snippet and press Enter. If the browser refuses the paste, type <code>allow pasting</code>,
                press Enter, then paste the snippet again.
              </li>
              <li>
                It reads all your playlists and saves <code>queup-playlists.json</code>.
              </li>
            </ol>
            <SnippetActions source="queup" onCopy={copySnippet} />
          </section>
        </div>

        {library.signedIn === false ? (
          <section className="playlists-signed-out">
            <p>Sign in with Destiny to import the file: the playlists go into your own library.</p>
            <a href={`${apiUrl}/api/auth/login`}>Sign in</a>
          </section>
        ) : (
          <>
            <section
              className={`playlist-import${dragging ? ' is-dragging' : ''}`}
              onDragOver={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={(event) => {
                // Moving between the panel's own children fires a leave for the
                // one being left, which is not a leave of the panel.
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
              }}
              onDrop={drop}
            >
              <label className="playlist-import-file">
                <Upload size={16} /> Choose the file
                <input
                  type="file"
                  accept="application/json,.json"
                  disabled={importing}
                  onChange={(event) => {
                    const picked = event.currentTarget.files?.[0];
                    // Cleared so choosing the same file twice still counts as a change.
                    event.currentTarget.value = '';
                    if (picked) void read(picked);
                  }}
                />
              </label>
              <p>Or drop the file the snippet saved here.</p>
              {dragging && <p className="playlist-import-drop">Drop the file to read it</p>}
            </section>

            {error && <p className="playlists-error">{error}</p>}

            {file && (
              <section className="import-choose" aria-label="Playlists in the file">
                <header>
                  <h2>
                    {file.playlists.length} playlist{file.playlists.length === 1 ? '' : 's'} from{' '}
                    {SOURCE_NAMES[file.source]}
                  </h2>
                  <div>
                    <button
                      type="button"
                      disabled={importing}
                      onClick={() => setChosen(new Set(file.playlists.map((_, index) => index)))}
                    >
                      All
                    </button>
                    <button type="button" disabled={importing} onClick={() => setChosen(new Set())}>
                      None
                    </button>
                  </div>
                </header>
                <ul>
                  {file.playlists.map((playlist, index) => (
                    <li key={`${playlist.name}-${index}`}>
                      <label>
                        <input
                          type="checkbox"
                          checked={chosen.has(index)}
                          disabled={importing}
                          onChange={() => toggle(index)}
                        />
                        <span>{playlist.name}</span>
                        <small>
                          {playlist.tracks.length} track{playlist.tracks.length === 1 ? '' : 's'}
                          {playlist.unavailable.length > 0 && `, ${playlist.unavailable.length} without a video`}
                          {playlist.about && ` · ${playlist.about}`}
                          {isMix(file, playlist) && ' · a YouTube Mix, a radio YouTube generates, so not ticked'}
                          {owned.has(playlistName(playlist.name).toLowerCase()) &&
                            ' · adds to your playlist of that name'}
                        </small>
                      </label>
                    </li>
                  ))}
                </ul>
                <footer>
                  <button type="button" disabled={importing || chosen.size === 0} onClick={() => void start()}>
                    Import {chosen.size} playlist{chosen.size === 1 ? '' : 's'} ({chosenTracks} tracks)
                  </button>
                  {progress && <span role="status">{progress}</span>}
                </footer>
              </section>
            )}

            {outcome && (
              <section className="playlist-import-result" aria-label="Import result">
                {outcome.map((entry) => (
                  <div key={entry.name}>
                    <strong>{entry.name}</strong>
                    <span>
                      {entry.saved} added{entry.created ? '' : ' to the playlist you had'}
                      {entry.duplicates > 0 && `, ${entry.duplicates} already saved`}
                      {entry.skipped.length > 0 && `, ${entry.skipped.length} skipped`}
                    </span>
                    {entry.skipped.length > 0 && (
                      <ul>
                        {entry.skipped.map((skip, index) => (
                          <li key={`${skip.title}-${index}`}>
                            {skip.title}: {skip.reason}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}

function SnippetActions({
  source,
  onCopy,
}: {
  source: PlaylistFile['source'];
  onCopy: (source: PlaylistFile['source']) => void;
}) {
  return (
    <p className="import-snippet">
      <button type="button" onClick={() => onCopy(source)}>
        <Copy size={15} /> Copy the snippet
      </button>
      <a href={SNIPPETS[source]} target="_blank" rel="noreferrer">
        Read it first
      </a>
    </p>
  );
}
