import { ArrowDownToLine, ArrowUpToLine, ChevronDown, ChevronUp, ListMusic, ListStart, Play, Trash2 } from 'lucide-react';
import { useMemo } from 'react';
import type { PlaylistTrack } from '../shared/contracts';
import { formatDuration } from '../shared/duration';
import { placeFor, type MoveDestination } from './reorder';
import SaveToPlaylistButton from './SaveToPlaylistButton';
import {
  listRowProps,
  SelectCheckbox,
  SelectionBar,
  SortableHint,
  SortableList,
  useDropOrder,
  useRowSelection,
  useSortableRow,
  type RowSelect,
} from './SortableRows';
import type { PlaylistLibraryController } from './usePlaylistLibrary';
import { smallThumbnail } from '../client/thumbnails';

interface PlaylistTracksProps {
  name: string;
  /** The tracks shown, from the top; `trackCount` is all of them. */
  tracks: PlaylistTrack[];
  trackCount: number;
  busy: boolean;
  library: PlaylistLibraryController;
  onChanged: () => Promise<void>;
  /** Puts tracks, as one block in playlist order, at a place counted from the top. */
  onMove: (mediaIds: string[], to: number) => Promise<boolean>;
  /** Takes tracks out, all or none; each of these answers whether it worked. */
  onRemove: (mediaIds: string[]) => Promise<boolean>;
  /** Adds the tracks to the listener's queue in playlist order, in the background. */
  /** Adds the selected tracks in playlist order, at the bottom of the queue or, with `next`, the top. */
  onQueueSelected: (mediaIds: string[], next?: boolean) => Promise<boolean>;
  /** One track to the queue, at the back or next. */
  onQueueOne: (mediaId: string, next: boolean) => void;
}

/**
 * The tracks of one of the listener's own playlists, edited the way their
 * queue is: drag a track by its handle, click the empty part of rows to select
 * them, and act on the selection from the bar above.
 */
export default function PlaylistTracks({
  name,
  tracks,
  trackCount,
  busy,
  library,
  onChanged,
  onMove,
  onRemove,
  onQueueSelected,
  onQueueOne,
}: PlaylistTracksProps) {
  const byId = useMemo(() => new Map(tracks.map((track) => [track.media.id, track])), [tracks]);
  const ids = useMemo(() => tracks.map(({ media }) => media.id), [tracks]);
  const { order, onDrop } = useDropOrder(ids, onMove);
  const selection = useRowSelection(order);
  const { selectedIds } = selection;

  const removeSelected = async () => {
    const count = selectedIds.length;
    if (count > 1 && !window.confirm(`Remove ${count} tracks from "${name}"?`)) return;
    if (await onRemove(selectedIds)) selection.clear();
  };
  const queueSelected = async (next = false) => {
    if (await onQueueSelected(selectedIds, next)) selection.clear();
  };

  return (
    <div className="playlist-tracks" onKeyDown={selection.onKeyDown}>
      <SelectionBar count={selectedIds.length} onClear={selection.clear}>
        <button type="button" disabled={busy} onClick={() => void queueSelected()}>
          <Play size={15} aria-hidden="true" /> Add to queue
        </button>
        <button type="button" disabled={busy} onClick={() => void queueSelected(true)}>
          <ListStart size={15} aria-hidden="true" /> Add next
        </button>
        <button type="button" disabled={busy} onClick={() => void onMove(selectedIds, 0)}>
          <ArrowUpToLine size={15} aria-hidden="true" /> Move to top
        </button>
        <button type="button" disabled={busy} onClick={() => void onMove(selectedIds, trackCount)}>
          <ArrowDownToLine size={15} aria-hidden="true" /> Move to bottom
        </button>
        <button type="button" disabled={busy} onClick={() => void removeSelected()}>
          <Trash2 size={15} aria-hidden="true" /> Remove selected
        </button>
      </SelectionBar>
      <SortableList
        order={order}
        selectedIds={selectedIds}
        onDrop={onDrop}
        titleOf={(id) => byId.get(id)?.media.title ?? 'the track'}
        where={`"${name}"`}
      >
        <ol className="playlist-track-list">
          {order.map((id, index) => (
            <TrackRow
              key={id}
              track={byId.get(id)!}
              index={index}
              trackCount={trackCount}
              busy={busy}
              selection={selection.rowSelect(id)}
              library={library}
              onChanged={onChanged}
              onMove={(destination) => void onMove([id], placeFor(destination, index, trackCount))}
              onRemove={() => void onRemove([id])}
              onQueue={(next) => onQueueOne(id, next)}
            />
          ))}
        </ol>
      </SortableList>
      {order.length > 1 && selectedIds.length === 0 && <SortableHint />}
    </div>
  );
}

function TrackRow({
  track,
  index,
  trackCount,
  busy,
  selection,
  library,
  onChanged,
  onMove,
  onRemove,
  onQueue,
}: {
  track: PlaylistTrack;
  index: number;
  trackCount: number;
  busy: boolean;
  selection: RowSelect;
  library: PlaylistLibraryController;
  onChanged: () => Promise<void>;
  onMove: (destination: MoveDestination) => void;
  onRemove: () => void;
  onQueue: (next: boolean) => void;
}) {
  const { media } = track;
  const drag = useSortableRow(media.id, busy, media.title);
  const first = index === 0;
  const last = index === trackCount - 1;
  return (
    <li {...listRowProps('playlist-track', selection, drag)}>
      {drag.handle}
      <SelectCheckbox selection={selection} label={media.title} />
      {media.thumbnailUrl ? (
        <img src={smallThumbnail(media.thumbnailUrl)} alt="" loading="lazy" />
      ) : (
        <span className="playlist-art-empty"><ListMusic size={16} /></span>
      )}
      <div className="playlist-track-copy">
        <a href={media.canonicalUrl} target="_blank" rel="noreferrer">
          {media.title}
        </a>
        <span>{media.artist} · {formatDuration(media.durationSeconds)}</span>
      </div>
      <div className="playlist-track-move">
        <button type="button" disabled={busy || first} onClick={() => onMove('top')} title="Move to top" aria-label={`Move ${media.title} to the top`}><ArrowUpToLine size={14} /></button>
        <button type="button" disabled={busy || first} onClick={() => onMove('up')} title="Move up" aria-label={`Move ${media.title} up`}><ChevronUp size={14} /></button>
        <button type="button" disabled={busy || last} onClick={() => onMove('down')} title="Move down" aria-label={`Move ${media.title} down`}><ChevronDown size={14} /></button>
        <button type="button" disabled={busy || last} onClick={() => onMove('bottom')} title="Move to bottom" aria-label={`Move ${media.title} to the bottom`}><ArrowDownToLine size={14} /></button>
      </div>
      <div className="playlist-track-actions">
        <button type="button" disabled={busy} onClick={() => onQueue(false)} title="Add to queue" aria-label={`Add ${media.title} to your queue`}><Play size={15} /></button>
        <button type="button" disabled={busy} onClick={() => onQueue(true)} title="Add next: to the top of your queue, to play on your next turn" aria-label={`Add ${media.title} next`}><ListStart size={15} /></button>
        <SaveToPlaylistButton
          target={{ kind: 'media', mediaId: media.id, title: media.title }}
          library={library}
          compact
          onChanged={onChanged}
        />
        <button type="button" disabled={busy} onClick={onRemove} title="Remove from playlist" aria-label={`Remove ${media.title} from the playlist`}><Trash2 size={15} /></button>
      </div>
    </li>
  );
}
