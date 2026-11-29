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
import type { CSSProperties, MouseEvent, Ref, ReactNode } from 'react';
import type { QueueItem } from '../shared/contracts';
import { sitePath } from '../client/paths';
import { userClass } from './flair';
import type { MoveDestination } from './reorder';

export function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}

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
  /** For the listener's own queue: whether this row is selected, and how a click on its empty area changes that. */
  selection?: { selected: boolean; onSelect: (gesture: SelectGesture) => void };
  /** A drag handle ahead of the artwork, with what the sortable list needs on the row. */
  drag?: { handle: ReactNode; ref: Ref<HTMLLIElement>; style: CSSProperties; dragging: boolean };
}

/** A click with Ctrl or Cmd adds to the selection; with Shift it reaches from the last one clicked. */
export interface SelectGesture {
  toggle: boolean;
  range: boolean;
}

/** Clicks that land on a control in the row are that control's, not a selection. */
function onControl(event: MouseEvent): boolean {
  return (event.target as Element).closest('a, button, input, label, summary') !== null;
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
  selection,
  drag,
}: QueueRowProps) {
  const className = [
    'queue-row',
    onAirNote && 'queue-row-on-air',
    drag && 'queue-row-sortable',
    drag?.dragging && 'queue-row-dragging',
    selection && 'queue-row-selectable',
    selection?.selected && 'queue-row-selected',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <li
      ref={drag?.ref}
      style={drag?.style}
      className={className}
      onMouseDown={(event) => {
        // Shift-click selects a range of rows, not a run of text.
        if (selection && event.shiftKey && !onControl(event)) event.preventDefault();
      }}
      onClick={(event) => {
        if (!selection || onControl(event)) return;
        selection.onSelect({ toggle: event.ctrlKey || event.metaKey, range: event.shiftKey });
        // Focus stays in the list, so Escape and the keyboard carry on from this row.
        event.currentTarget.querySelector<HTMLInputElement>('.queue-select')?.focus({ preventScroll: true });
      }}
    >
      {drag?.handle}
      {selection && (
        // The keyboard's way to select: a checkbox, seen only when focused.
        <input
          type="checkbox"
          className="queue-select"
          checked={selection.selected}
          aria-label={`Select ${item.media.title}`}
          onChange={() => {}}
          onClick={(event) => selection.onSelect({ toggle: true, range: event.shiftKey })}
        />
      )}
      {/* The place in line is a badge on the artwork, so the title keeps the width. */}
      <span className="queue-thumb">
        {item.media.thumbnailUrl ? (
          <img className="queue-art" src={item.media.thumbnailUrl} alt="" loading="lazy" />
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
