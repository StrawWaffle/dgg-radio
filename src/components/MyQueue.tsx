import { ArrowDownToLine, ArrowUpToLine, ChevronDown, ChevronUp, Search, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { QueueItem } from '../shared/contracts';
import QueueRow from './QueueRow';
import { placeFor, type MoveDestination } from './reorder';
import {
  SelectionBar,
  SortableHint,
  SortableList,
  useDropOrder,
  useRowSelection,
  useSortableRow,
  type RowSelect,
} from './SortableRows';

interface MyQueueProps {
  items: QueueItem[];
  busy: boolean;
  /** The station's lower limit while its queue is busy, or null: a longer track is marked as waiting. */
  busyLimit?: { seconds: number; people: number } | null;
  /** Puts tracks, as one block in queue order, at a place counted from the top of the rest. */
  onMove: (ids: string[], to: number) => Promise<unknown>;
  /** Takes the tracks back out, all or none; answers whether it worked. */
  onWithdraw: (ids: string[]) => Promise<boolean>;
  /** A track to scroll to and mark for a moment; `at` makes asking twice for one track show it again. */
  reveal?: { id: string; at: number } | null;
  /** Whether the search bar is open, and how it closes. */
  searching?: boolean;
  onCloseSearch?: () => void;
}

/** Matching ignores case and accents: "beyonce" finds "Beyoncé". */
function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** How long a revealed track stays marked. */
const REVEAL_MS = 2_500;

/**
 * The listener's own queue: drag a track by its handle to reorder, click the
 * empty part of rows to select them, then drag them together, send them to the
 * top or bottom, or take them out at once. The selection lives in this page
 * only and forgets tracks that leave the queue.
 *
 * The search bar, while open, steps through the tracks whose title or artist
 * matches rather than filtering the list, so the list keeps its shape and
 * dragging still works.
 */
export default function MyQueue({
  items,
  busy,
  busyLimit = null,
  onMove,
  onWithdraw,
  reveal = null,
  searching = false,
  onCloseSearch,
}: MyQueueProps) {
  const byId = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const ids = useMemo(() => items.map(({ id }) => id), [items]);
  const { order, onDrop } = useDropOrder(ids, onMove);
  const selection = useRowSelection(order);

  const list = useRef<HTMLOListElement>(null);
  const scrollTo = useCallback((id: string) => {
    list.current?.querySelector(`[data-queue-item="${id}"]`)?.scrollIntoView({ block: 'nearest' });
  }, []);

  const [flashed, setFlashed] = useState<string | null>(null);
  useEffect(() => {
    if (!reveal) return;
    scrollTo(reveal.id);
    setFlashed(reveal.id);
    const timer = setTimeout(() => setFlashed(null), REVEAL_MS);
    return () => clearTimeout(timer);
  }, [reveal, scrollTo]);

  const [query, setQuery] = useState('');
  const [step, setStep] = useState(0);
  const matches = useMemo(() => {
    const wanted = fold(query.trim());
    if (!searching || !wanted) return [];
    return order.filter((id) => {
      const { media } = byId.get(id)!;
      return fold(`${media.title} ${media.artist}`).includes(wanted);
    });
  }, [searching, query, order, byId]);
  const current = matches.length > 0 ? matches[Math.min(step, matches.length - 1)] : null;
  useEffect(() => {
    if (current) scrollTo(current);
  }, [current, scrollTo]);
  useEffect(() => {
    if (!searching) setQuery('');
  }, [searching]);

  const stepBy = (by: number) => {
    if (matches.length === 0) return;
    setStep((Math.min(step, matches.length - 1) + by + matches.length) % matches.length);
  };
  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    // The list's own keys (Escape clears a selection) stay out of the search.
    event.stopPropagation();
    if (event.key === 'Enter') {
      event.preventDefault();
      stepBy(event.shiftKey ? -1 : 1);
    } else if (event.key === 'Escape') {
      onCloseSearch?.();
    }
  };

  const { selectedIds } = selection;
  const removeSelected = async () => {
    const count = selectedIds.length;
    if (count > 1 && !window.confirm(`Take ${count} tracks out of your queue?`)) return;
    if (await onWithdraw(selectedIds)) selection.clear();
  };

  return (
    <div className="my-queue" onKeyDown={selection.onKeyDown}>
      {searching && (
        <div className="queue-search" role="search">
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            aria-label="Search your queue"
            placeholder="Title or artist"
            autoFocus
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setStep(0);
            }}
            onKeyDown={onSearchKey}
          />
          <span className="queue-search-count" aria-live="polite">
            {query.trim() && (matches.length ? `${Math.min(step, matches.length - 1) + 1} of ${matches.length}` : 'None')}
          </span>
          <button type="button" className="icon-button" aria-label="Previous match" title="Previous (Shift+Enter)" disabled={matches.length < 2} onClick={() => stepBy(-1)}>
            <ChevronUp size={15} />
          </button>
          <button type="button" className="icon-button" aria-label="Next match" title="Next (Enter)" disabled={matches.length < 2} onClick={() => stepBy(1)}>
            <ChevronDown size={15} />
          </button>
          <button type="button" className="icon-button" aria-label="Close the search" title="Close (Esc)" onClick={onCloseSearch}>
            <X size={15} />
          </button>
        </div>
      )}
      <SelectionBar count={selectedIds.length} onClear={selection.clear}>
        <button type="button" disabled={busy} onClick={() => void onMove(selectedIds, 0)}>
          <ArrowUpToLine size={15} aria-hidden="true" /> Move to top
        </button>
        <button type="button" disabled={busy} onClick={() => void onMove(selectedIds, order.length - selectedIds.length)}>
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
        where="your queue"
      >
        <ol className="queue-list" ref={list}>
          {order.map((id, index) => (
            <SortableRow
              key={id}
              item={byId.get(id)!}
              index={index}
              length={order.length}
              busy={busy}
              waiting={busyLimit !== null && byId.get(id)!.media.durationSeconds > busyLimit.seconds ? busyLimit : null}
              selection={selection.rowSelect(id)}
              found={id === current || id === flashed}
              match={matches.includes(id)}
              onMove={(item, destination) => void onMove([item.id], placeFor(destination, index, order.length))}
              onWithdraw={(item) => void onWithdraw([item.id])}
            />
          ))}
        </ol>
      </SortableList>
      {order.length > 1 && selectedIds.length === 0 && <SortableHint />}
    </div>
  );
}

function SortableRow({
  item,
  index,
  length,
  busy,
  waiting,
  selection,
  found,
  match,
  onMove,
  onWithdraw,
}: {
  item: QueueItem;
  index: number;
  length: number;
  busy: boolean;
  waiting: { seconds: number; people: number } | null;
  selection: RowSelect;
  found: boolean;
  match: boolean;
  onMove: (item: QueueItem, destination: MoveDestination) => void;
  onWithdraw: (item: QueueItem) => void;
}) {
  const drag = useSortableRow(item.id, busy, item.media.title);
  return (
    <QueueRow
      item={item}
      index={index}
      canBlock={false}
      canRemove={false}
      busy={busy}
      onWithdraw={onWithdraw}
      onMove={onMove}
      canMoveUp={index > 0}
      canMoveDown={index < length - 1}
      canMoveTop={index > 0}
      canMoveBottom={index < length - 1}
      waiting={waiting}
      selection={selection}
      drag={drag}
      found={found}
      match={match}
    />
  );
}
