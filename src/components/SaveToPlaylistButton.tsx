import { ChevronDown, Heart, Plus, X } from 'lucide-react';
import { useId, useState, type SubmitEvent } from 'react';
import type { PlaylistLibraryController, PlaylistSaveTarget } from './usePlaylistLibrary';
import './SaveToPlaylistButton.css';

interface SaveToPlaylistButtonProps {
  target: PlaylistSaveTarget;
  library: PlaylistLibraryController;
  compact?: boolean;
  onChanged?: () => void | Promise<void>;
  /**
   * Told which media row an archive track turned out to be, the first time
   * anyone saves it. Until then the station has no row for it and cannot say which
   * playlists it is in.
   */
  onResolved?: (mediaId: string) => void;
}

export default function SaveToPlaylistButton({
  target,
  library,
  compact = false,
  onChanged,
  onResolved,
}: SaveToPlaylistButtonProps) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const newPlaylistId = useId();
  const memberships =
    target.kind === 'media' ? library.memberships[target.mediaId] ?? [] : [];

  async function toggle(playlistId: string, checked: boolean) {
    setNotice(null);
    try {
      const outcome = await library.setMembership(playlistId, target, checked);
      if (outcome.mediaId && target.kind === 'legacy') onResolved?.(outcome.mediaId);
      await onChanged?.();
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : 'The track could not be saved.');
    }
  }

  async function create(event: SubmitEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    setNotice(null);
    try {
      const outcome = await library.create(trimmed, target);
      if (outcome.mediaId && target.kind === 'legacy') onResolved?.(outcome.mediaId);
      await onChanged?.();
      setName('');
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : 'The playlist could not be created.');
    }
  }

  // The heart is the Liked playlist: one click puts the track in or takes it out.
  const liked = library.playlists.find((playlist) => playlist.builtIn);
  const isLiked = liked !== undefined && memberships.includes(liked.id);

  async function toggleLiked() {
    if (!liked) return;
    setNotice(null);
    try {
      const outcome = await library.setMembership(liked.id, target, !isLiked);
      if (outcome.mediaId && target.kind === 'legacy') onResolved?.(outcome.mediaId);
      await onChanged?.();
    } catch (cause) {
      // Said in the picker, which is where the other playlists are anyway.
      setNotice(cause instanceof Error ? cause.message : 'The track could not be liked.');
      setOpen(true);
    }
  }

  return (
    <>
      <span className={`save-playlist${compact ? ' is-compact' : ''}`}>
        <button
          type="button"
          className={`save-playlist-button${isLiked ? ' is-saved' : ''}`}
          aria-pressed={isLiked}
          aria-label={isLiked ? `Unlike ${target.title}` : `Like ${target.title}`}
          title={isLiked ? 'In your Liked playlist. Click to take it out.' : 'Add to your Liked playlist'}
          disabled={!liked || library.busy}
          onClick={() => void toggleLiked()}
        >
          <Heart size={compact ? 15 : 17} fill={isLiked ? 'currentColor' : 'none'} />
          {!compact && <span>{isLiked ? 'Liked' : 'Like'}</span>}
        </button>
        <button
          type="button"
          className={`save-playlist-more${memberships.some((id) => id !== liked?.id) ? ' is-saved' : ''}`}
          aria-label={`Save ${target.title} to a playlist`}
          title="Save to another playlist"
          onClick={() => setOpen(true)}
        >
          <ChevronDown size={compact ? 13 : 15} />
        </button>
      </span>

      {open && (
        <div className="playlist-dialog-backdrop" role="presentation" onClick={() => setOpen(false)}>
          <section
            className="playlist-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={`Save ${target.title} to a playlist`}
            onClick={(event) => event.stopPropagation()}
          >
            <header>
              <div>
                <h2>Save to playlist</h2>
                <p>{target.title}</p>
              </div>
              <button type="button" aria-label="Close" onClick={() => setOpen(false)}>
                <X size={17} />
              </button>
            </header>

            <div className="playlist-dialog-list">
              {library.loading ? (
                <p>Loading playlists...</p>
              ) : library.playlists.length === 0 ? (
                <p>You have no playlists yet.</p>
              ) : (
                library.playlists.map((playlist) => (
                  <label key={playlist.id}>
                    <input
                      type="checkbox"
                      checked={memberships.includes(playlist.id)}
                      disabled={library.busy}
                      onChange={(event) => void toggle(playlist.id, event.currentTarget.checked)}
                    />
                    <span>{playlist.name}{playlist.builtIn && <em> · the heart</em>}</span>
                    <small>{playlist.trackCount}</small>
                  </label>
                ))
              )}
            </div>

            <form onSubmit={(event) => void create(event)}>
              <label htmlFor={newPlaylistId}>New playlist</label>
              <div>
                <input
                  id={newPlaylistId}
                  value={name}
                  maxLength={80}
                  placeholder="Playlist name"
                  onChange={(event) => setName(event.currentTarget.value)}
                />
                <button type="submit" disabled={library.busy || !name.trim()}>
                  <Plus size={15} /> Create
                </button>
              </div>
            </form>
            {(notice || library.error) && <p className="playlist-dialog-error">{notice ?? library.error}</p>}
          </section>
        </div>
      )}
    </>
  );
}
