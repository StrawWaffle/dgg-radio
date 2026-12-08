import { ArrowDownToLine, ArrowUpToLine, Trash2 } from 'lucide-react';
import { useMemo } from 'react';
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
}

/**
 * The listener's own queue: drag a track by its handle to reorder, click the
 * empty part of rows to select them, then drag them together, send them to the
 * top or bottom, or take them out at once. The selection lives in this page
 * only and forgets tracks that leave the queue.
 */
export default function MyQueue({ items, busy, busyLimit = null, onMove, onWithdraw }: MyQueueProps) {
  const byId = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const ids = useMemo(() => items.map(({ id }) => id), [items]);
  const { order, onDrop } = useDropOrder(ids, onMove);
  const selection = useRowSelection(order);

  const { selectedIds } = selection;
  const removeSelected = async () => {
    const count = selectedIds.length;
    if (count > 1 && !window.confirm(`Take ${count} tracks out of your queue?`)) return;
    if (await onWithdraw(selectedIds)) selection.clear();
  };

  return (
    <div className="my-queue" onKeyDown={selection.onKeyDown}>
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
        <ol className="queue-list">
          {order.map((id, index) => (
            <SortableRow
              key={id}
              item={byId.get(id)!}
              index={index}
              length={order.length}
              busy={busy}
              waiting={busyLimit !== null && byId.get(id)!.media.durationSeconds > busyLimit.seconds ? busyLimit : null}
              selection={selection.rowSelect(id)}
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
  onMove,
  onWithdraw,
}: {
  item: QueueItem;
  index: number;
  length: number;
  busy: boolean;
  waiting: { seconds: number; people: number } | null;
  selection: RowSelect;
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
    />
  );
}
