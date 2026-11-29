import { ThumbsDown, ThumbsUp } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ApiErrorBody, QueueItem, StationUser } from '../shared/contracts';
import SaveToPlaylistButton from './SaveToPlaylistButton';
import { usePlaylistLibrary } from './usePlaylistLibrary';

interface ListenActionsProps {
  apiUrl: string;
  current: QueueItem;
  /** The signed-in listener, when the browser sent their session cookie. */
  me: StationUser | null;
  /** Loads the station again, for a vote's new counts. */
  refresh: () => Promise<void>;
}

/**
 * Voting and saving in the listen embed, for a listener signed in to DGG
 * Radio. The embed has no sign-in of its own: it uses the site's session
 * cookie, which only browsers that send third-party cookies (Chrome) include
 * here. Signed out, the counts show and a link signs in on the site itself.
 */
export default function ListenActions({ apiUrl, current, me, refresh }: ListenActionsProps) {
  const [notice, setNotice] = useState<string | null>(null);
  const [voting, setVoting] = useState(false);
  const library = usePlaylistLibrary(apiUrl, [current.media.id], me !== null);

  // A notice is about the track it was raised on.
  useEffect(() => setNotice(null), [current.id]);

  // Sign-in happens in another tab, so look again when the listener comes back.
  useEffect(() => {
    if (me) return;
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [me, refresh]);

  const vote = async (value: -1 | 1) => {
    setNotice(null);
    setVoting(true);
    try {
      const response = await fetch(`${apiUrl}/api/queue/${current.id}/vote`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        // The same button again takes the vote back.
        body: JSON.stringify({ value: current.myVote === value ? 0 : value }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as ApiErrorBody | null;
        setNotice(payload?.error.message ?? 'The vote did not count.');
      }
      await refresh();
    } catch {
      setNotice('The vote did not reach DGG Radio.');
    } finally {
      setVoting(false);
    }
  };

  return (
    <div className="listen-actions">
      <div className="listen-votes" aria-label="Vote on the current track">
        <button
          type="button"
          className={`listen-vote listen-vote-up${current.myVote === 1 ? ' is-active' : ''}`}
          aria-pressed={current.myVote === 1}
          aria-label={`Upvote, ${current.upvotes}`}
          title={me ? 'Upvote' : 'Sign in to vote'}
          disabled={!me || voting}
          onClick={() => void vote(1)}
        >
          <ThumbsUp size={15} fill={current.myVote === 1 ? 'currentColor' : 'none'} aria-hidden="true" />
          {current.upvotes}
        </button>
        <button
          type="button"
          className={`listen-vote listen-vote-down${current.myVote === -1 ? ' is-active' : ''}`}
          aria-pressed={current.myVote === -1}
          aria-label={`Downvote, ${current.downvotes}`}
          title={me ? 'Downvote' : 'Sign in to vote'}
          disabled={!me || voting}
          onClick={() => void vote(-1)}
        >
          <ThumbsDown size={15} fill={current.myVote === -1 ? 'currentColor' : 'none'} aria-hidden="true" />
          {current.downvotes}
        </button>
      </div>
      {me ? (
        <SaveToPlaylistButton
          key={current.media.id}
          compact
          target={{ kind: 'media', mediaId: current.media.id, title: current.media.title }}
          library={library}
        />
      ) : (
        <a className="listen-sign-in" href={`${apiUrl}/api/auth/login`} target="_blank" rel="noopener">
          Sign in to vote and save
        </a>
      )}
      {notice && (
        <span className="listen-notice" role="status" title={notice}>
          {notice}
        </span>
      )}
    </div>
  );
}
