import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { QueueItem } from '../shared/contracts';
import QueueRow, { type SelectGesture } from './QueueRow';
import type { MoveDestination } from './reorder';
import { keepListed, NO_SELECTION, selectRow, type RowSelection } from './selection';

interface MyQueueProps {
  items: QueueItem[];
  busy: boolean;
  /** Puts one track at a place counted from the top. */
  onMove: (item: QueueItem, to: number) => Promise<unknown>;
  /** Takes the tracks back out, all or none; answers whether it worked. */
  onWithdraw: (ids: string[]) => Promise<boolean>;
}

/** Where a move button sends a track, as a place in the list. */
function placeFor(destination: MoveDestination, from: number, length: number): number {
  if (destination === 'top') return 0;
  if (destination === 'bottom') return length - 1;
  return destination === 'up' ? from - 1 : from + 1;
}

/**
 * The listener's own queue: drag a track by its handle to reorder, click the
 * empty part of rows to select them, and take a selection out at once. The
 * selection lives in this page only and forgets tracks that leave the queue.
 */
export default function MyQueue({ items, busy, onMove, onWithdraw }: MyQueueProps) {
  const [selection, setSelection] = useState<RowSelection>(NO_SELECTION);
  // A dropped track stays where it was dropped until the station answers.
  const [dropped, setDropped] = useState<string[] | null>(null);
  const byId = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const order = useMemo(() => {
    const ids = items.map(({ id }) => id);
    if (!dropped || dropped.length !== ids.length || !dropped.every((id) => byId.has(id))) return ids;
    return dropped;
  }, [items, byId, dropped]);

  useEffect(() => setSelection((current) => keepListed(current, order)), [order]);

  const sensors = useSensors(
    // A few pixels of travel before it counts as a drag, so a tap on the handle is not one.
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const titleOf = (id: string | number) => byId.get(String(id))?.media.title ?? 'the track';
  const placeOf = (id: string | number) => order.indexOf(String(id)) + 1;
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${titleOf(active.id)}, number ${placeOf(active.id)} in your queue.`,
    onDragOver: ({ active, over }) =>
      over ? `${titleOf(active.id)} is over number ${placeOf(over.id)}.` : `${titleOf(active.id)} is outside the queue.`,
    onDragEnd: ({ active, over }) =>
      over ? `Moved ${titleOf(active.id)} to number ${placeOf(over.id)}.` : `${titleOf(active.id)} stayed where it was.`,
    onDragCancel: ({ active }) => `${titleOf(active.id)} stayed where it was.`,
  };

  const onDragEnd = async ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = order.indexOf(String(active.id));
    const to = order.indexOf(String(over.id));
    const item = byId.get(String(active.id));
    if (from < 0 || to < 0 || !item) return;
    setDropped(arrayMove(order, from, to));
    await onMove(item, to);
    setDropped(null);
  };

  const select = (id: string, gesture: SelectGesture) =>
    setSelection((current) => selectRow(current, order, id, gesture));

  const selectedIds = order.filter((id) => selection.ids.has(id));
  const removeSelected = async () => {
    const count = selectedIds.length;
    if (count > 1 && !window.confirm(`Take ${count} tracks out of your queue?`)) return;
    if (await onWithdraw(selectedIds)) setSelection(NO_SELECTION);
  };

  return (
    <div
      className="my-queue"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && selection.ids.size > 0) setSelection(NO_SELECTION);
      }}
    >
      {selectedIds.length > 0 && (
        <div className="queue-selection" role="toolbar" aria-label="Selected tracks">
          <span>{selectedIds.length} selected</span>
          <button type="button" disabled={busy} onClick={() => void removeSelected()}>
            <Trash2 size={15} aria-hidden="true" /> Remove selected
          </button>
          <button type="button" className="text-button" onClick={() => setSelection(NO_SELECTION)}>
            Clear selection
          </button>
        </div>
      )}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        accessibility={{
          announcements,
          screenReaderInstructions: {
            draggable:
              'To move a track, press Space or Enter on its handle, use the arrow keys, then press Space or Enter again to drop it, or Escape to cancel.',
          },
        }}
        onDragEnd={(event) => void onDragEnd(event)}
      >
        <SortableContext items={order} strategy={verticalListSortingStrategy}>
          <ol className="queue-list">
            {order.map((id, index) => (
              <SortableRow
                key={id}
                item={byId.get(id)!}
                index={index}
                length={order.length}
                busy={busy}
                selected={selection.ids.has(id)}
                onSelect={(gesture) => select(id, gesture)}
                onMove={(item, destination) => void onMove(item, placeFor(destination, index, order.length))}
                onWithdraw={(item) => void onWithdraw([item.id])}
              />
            ))}
          </ol>
        </SortableContext>
      </DndContext>
      {order.length > 1 && selectedIds.length === 0 && (
        <p className="queue-hint">
          Drag a track by its handle to move it. Click a row to select it; Ctrl (Cmd on a Mac) or Shift selects more.
        </p>
      )}
    </div>
  );
}

function SortableRow({
  item,
  index,
  length,
  busy,
  selected,
  onSelect,
  onMove,
  onWithdraw,
}: {
  item: QueueItem;
  index: number;
  length: number;
  busy: boolean;
  selected: boolean;
  onSelect: (gesture: SelectGesture) => void;
  onMove: (item: QueueItem, destination: MoveDestination) => void;
  onWithdraw: (item: QueueItem) => void;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: item.id,
    disabled: busy,
  });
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
      selection={{ selected, onSelect }}
      drag={{
        ref: setNodeRef,
        style: { transform: CSS.Translate.toString(transform), transition },
        dragging: isDragging,
        handle: (
          <button
            ref={setActivatorNodeRef}
            type="button"
            className="queue-drag-handle"
            title="Drag to move"
            {...attributes}
            {...listeners}
            aria-label={`Move ${item.media.title}: drag, or press Space and use the arrow keys`}
          >
            <GripVertical size={16} aria-hidden="true" />
          </button>
        ),
      }}
    />
  );
}
