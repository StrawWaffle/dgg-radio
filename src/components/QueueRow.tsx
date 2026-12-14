import {
  ArrowDownToLine,
  ArrowUpToLine,
  Ban,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  ListMusic,
  Trash2,
  UserMinus,
} from 'lucide-react';
import type { QueueItem } from '../shared/contracts';
import { formatDuration, waitingNote } from '../shared/duration';
import { sitePath } from '../client/paths';
import { userClass } from './flair';
import type { MoveDestination } from './reorder';
import { listRowProps, SelectCheckbox, type RowDrag, type RowSelect } from './SortableRows';
import { smallThumbnail } from '../client/thumbnails';

export interface QueueRowProps {
  item: QueueItem;
  index: number;
  canBlock: boolean;
  canRemove: boolean;
  /** Taking the whole listener out of the rotation, not this one track. */
  canKick?: boolean;
  busy: boolean;
  onModerate?: (action: 'remove' | 'block' | 'kick', item: QueueItem) => void;
  onWithdraw?: (item: QueueItem) => void;
  onMove?: (item: QueueItem, destination: MoveDestination) => void;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  canMoveTop?: boolean;
  canMoveBottom?: boolean;
  /** Set on the track of whoever is playing now, which waits at the back. */
  onAirNote?: string;
  /** Over the station's limit while the queue is busy, so it waits: that limit, or null. */
  waiting?: { seconds: number; people: number } | null;
  /** Its requester is away, so the rotation passes over their turn until they are back. */
  away?: boolean;
  /** For the listener's own queue: whether this row is selected, and how a click on its empty area changes that. */
  selection?: RowSelect;
  /** A drag handle ahead of the artwork, with what the sortable list needs on the row. */
  drag?: RowDrag;
  /** The track a search or a refused duplicate is pointing at. */
  found?: boolean;
  /** One of the tracks a search matches. */
  match?: boolean;
}

/** One track in a queue: the station's, or the listener's own. */
export default function QueueRow({
  item,
  index,
  canBlock,
  canRemove,
  canKick = false,
  busy,
  onModerate,
  onWithdraw,
  onMove,
  canMoveUp,
  canMoveDown,
  canMoveTop,
  canMoveBottom,
  onAirNote,
  waiting = null,
  away = false,
  selection,
  drag,
  found = false,
  match = false,
}: QueueRowProps) {
  const className = [
    'queue-row',
    onAirNote && 'queue-row-on-air',
    drag && 'queue-row-sortable',
    match && 'queue-row-match',
    found && 'queue-row-found',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <li {...listRowProps(className, selection, drag)} data-queue-item={item.id}>
      {drag?.handle}
      {selection && <SelectCheckbox selection={selection} label={item.media.title} />}
      {/* The place in line is a badge on the artwork, so the title keeps the width. */}
      <span className="queue-thumb">
        {item.media.thumbnailUrl ? (
          <img className="queue-art" src={smallThumbnail(item.media.thumbnailUrl)} alt="" loading="lazy" />
        ) : (
          <span className="queue-art queue-art-empty"><ListMusic size={17} /></span>
        )}
        <span className="queue-position">{index + 1}</span>
      </span>
      <div className="queue-copy">
        <a href={item.media.canonicalUrl} target="_blank" rel="noreferrer">
          {item.media.title} <ExternalLink size={12} aria-hidden="true" />
        </a>
        <span>
          {item.media.artist} · {formatDuration(item.media.durationSeconds)}
          {waiting && (
            <span className="queue-waits" title={waitingNote(waiting)}>
              {' '}
              ! waits, over {formatDuration(waiting.seconds)} for now
            </span>
          )}
        </span>
        <span className="requester">
          {item.requestedBy ? (
            <a
              className={userClass(item.requestedBy, 'profile-link')}
              href={sitePath(`/profile/${encodeURIComponent(item.requestedBy.username)}`)}
            >
              {item.requestedBy.username}
            </a>
          ) : (
            <em>requester hidden</em>
          )}
          {away && (
            <span
              className="queue-away"
              title="Not here for a while, so their turn is passed over until they come back"
            >
              away
            </span>
          )}
        </span>
        {onAirNote && <span className="queue-on-air-note">{onAirNote}</span>}
      </div>
      <div className="row-controls">
        {onMove && (
          <div className="row-actions row-actions-move">
            <button
              type="button"
              disabled={busy || !canMoveTop}
              onClick={() => onMove(item, 'top')}
              title="Move to top"
              aria-label={`Move ${item.media.title} to the top`}
            >
              <ArrowUpToLine size={15} />
            </button>
            <button
              type="button"
              disabled={busy || !canMoveUp}
              onClick={() => onMove(item, 'up')}
              title="Move up"
              aria-label={`Move ${item.media.title} up`}
            >
              <ChevronUp size={15} />
            </button>
            <button
              type="button"
              disabled={busy || !canMoveDown}
              onClick={() => onMove(item, 'down')}
              title="Move down"
              aria-label={`Move ${item.media.title} down`}
            >
              <ChevronDown size={15} />
            </button>
            <button
              type="button"
              disabled={busy || !canMoveBottom}
              onClick={() => onMove(item, 'bottom')}
              title="Move to bottom"
              aria-label={`Move ${item.media.title} to the bottom`}
            >
              <ArrowDownToLine size={15} />
            </button>
          </div>
        )}
        {(canRemove || canBlock || canKick) && onModerate && (
          <div className="row-actions">
            {canRemove && (
              <button
                type="button"
                aria-label={`Remove ${item.media.title}`}
                title="Remove this track from the queue"
                disabled={busy}
                onClick={() => onModerate('remove', item)}
              >
                <Trash2 size={15} />
              </button>
            )}
            {canKick && (
              <button
                type="button"
                aria-label={`Kick ${item.requestedBy?.username ?? 'this listener'} from the queue`}
                title="Kick from queue: take this listener out of the rotation. Their own queue stays and they can join again."
                disabled={busy}
                onClick={() => onModerate('kick', item)}
              >
                <UserMinus size={15} />
              </button>
            )}
            {canBlock && (
              <button
                type="button"
                aria-label={`Block ${item.media.title}`}
                title="Block this track"
                disabled={busy}
                onClick={() => onModerate('block', item)}
              >
                <Ban size={15} />
              </button>
            )}
          </div>
        )}
        {onWithdraw && (
          <div className="row-actions">
            <button
              type="button"
              disabled={busy}
              onClick={() => onWithdraw(item)}
              title="Take this out of your queue"
              aria-label={`Take ${item.media.title} out of your queue`}
            >
              <Trash2 size={15} />
            </button>
          </div>
        )}
      </div>
    </li>
  );
}
