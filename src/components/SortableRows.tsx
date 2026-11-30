import {
  closestCenter,
  DndContext,
  getScrollableAncestors,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { restrictToFirstScrollableAncestor } from '@dnd-kit/modifiers';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical } from 'lucide-react';
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type Ref,
} from 'react';
import { dropBlock } from './reorder';
import { keepListed, NO_SELECTION, selectRow, type RowSelection, type SelectGesture } from './selection';
import './SortableRows.css';

/**
 * The pieces a list of tracks needs to be selected and dragged the way the
 * listener's own queue is: the selection, its bar, what each row needs to be
 * clicked or reached by keyboard, and a dnd-kit list whose drops stay put until
 * the server answers. The queue and the playlist editor both build on these.
 */

/** Whether one row is selected, and how a click on its empty area changes that. */
export interface RowSelect {
  selected: boolean;
  onSelect: (gesture: SelectGesture) => void;
}

/** A drag handle ahead of the artwork, with what the sortable list needs on the row. */
export interface RowDrag {
  handle: ReactNode;
  ref: Ref<HTMLLIElement>;
  style: CSSProperties;
  dragging: boolean;
  /** How many rows move with this one while its handle is dragged: the selection, or 1. */
  carrying: number;
  /** Selected, and going along with another selected row being dragged. */
  carried: boolean;
}

/**
 * The rows selected out of a list, in the list's order. The selection lives in
 * the page only and forgets rows that leave the list. `order` must keep its
 * identity between renders while the list is unchanged.
 */
export function useRowSelection(order: readonly string[]) {
  const [selection, setSelection] = useState<RowSelection>(NO_SELECTION);
  useEffect(() => setSelection((current) => keepListed(current, order)), [order]);
  const clear = () => setSelection(NO_SELECTION);
  return {
    selectedIds: order.filter((id) => selection.ids.has(id)),
    /** What one row needs to show and change its part of the selection. */
    rowSelect: (id: string): RowSelect => ({
      selected: selection.ids.has(id),
      onSelect: (gesture) => setSelection((current) => selectRow(current, order, id, gesture)),
    }),
    clear,
    /** For the list around the rows: Escape clears the selection. */
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key === 'Escape' && selection.ids.size > 0) clear();
    },
  };
}

/** Shown only while something is selected: the count, the actions, and a way out. */
export function SelectionBar({
  count,
  onClear,
  children,
}: {
  count: number;
  onClear: () => void;
  children: ReactNode;
}) {
  if (count === 0) return null;
  return (
    <div className="row-selection" role="toolbar" aria-label="Selected tracks">
      <span>{count} selected</span>
      {children}
      <button type="button" className="text-button" onClick={onClear}>
        Clear selection
      </button>
    </div>
  );
}

/** Clicks that land on a control in the row are that control's, not a selection. */
function onControl(event: MouseEvent): boolean {
  return (event.target as Element).closest('a, button, input, label, summary') !== null;
}

/** What a selectable, sortable row's `<li>` takes, on top of its own class names. */
export function listRowProps(className: string, selection?: RowSelect, drag?: RowDrag) {
  return {
    ref: drag?.ref,
    style: drag?.style,
    // Shown as a badge on the dragged row when it takes others along.
    'data-carrying': drag?.dragging && drag.carrying > 1 ? `${drag.carrying} tracks` : undefined,
    className: [
      className,
      drag?.dragging && 'row-dragging',
      drag?.carried && 'row-carried',
      selection && 'row-selectable',
      selection?.selected && 'row-selected',
    ]
      .filter(Boolean)
      .join(' '),
    onMouseDown: (event: MouseEvent) => {
      // Shift-click selects a range of rows, not a run of text.
      if (selection && event.shiftKey && !onControl(event)) event.preventDefault();
    },
    onClick: (event: MouseEvent<HTMLElement>) => {
      if (!selection || onControl(event)) return;
      selection.onSelect({ toggle: event.ctrlKey || event.metaKey, range: event.shiftKey });
      // Focus stays in the list, so Escape and the keyboard carry on from this row.
      event.currentTarget.querySelector<HTMLInputElement>('.row-select')?.focus({ preventScroll: true });
    },
  };
}

/** The keyboard's way to select a row: a checkbox, seen only when focused. */
export function SelectCheckbox({ selection, label }: { selection: RowSelect; label: string }) {
  return (
    <input
      type="checkbox"
      className="row-select"
      checked={selection.selected}
      aria-label={`Select ${label}`}
      onChange={() => {}}
      onClick={(event) => selection.onSelect({ toggle: true, range: event.shiftKey })}
    />
  );
}

/**
 * The list's order with a drop applied: dropped rows stay where they were
 * dropped until `onMove` settles and the list itself catches up. `ids` must
 * keep its identity between renders while the list is unchanged.
 */
export function useDropOrder(ids: string[], onMove: (ids: string[], to: number) => Promise<unknown>) {
  const [dropped, setDropped] = useState<string[] | null>(null);
  const order = useMemo(() => {
    const known = new Set(ids);
    if (!dropped || dropped.length !== ids.length || !dropped.every((id) => known.has(id))) return ids;
    return dropped;
  }, [ids, dropped]);
  /** `block` is what moves with the dragged row: the selection, when that row is in it. */
  const onDrop = async (block: string[], activeId: string, overId: string) => {
    const move = dropBlock(order, block, activeId, overId);
    if (!move) return;
    setDropped(move.order);
    await onMove(block, move.to);
    setDropped(null);
  };
  return { order, onDrop };
}

/** What moves when a row's handle is dragged: the whole selection when that row is in it, or the row alone. */
function blockOf(id: string, selectedIds: readonly string[]): string[] {
  return selectedIds.includes(id) ? [...selectedIds] : [id];
}

/** The rows going along with the one being dragged, for the rows to show it. */
const CarriedRows = createContext<{ activeId: string | null; carried: readonly string[] }>({
  activeId: null,
  carried: [],
});

/**
 * A vertical list sorted by dragging a row's handle, with the mouse, a finger
 * or the keyboard, announced to screen readers as places in `where`. Dragging
 * a selected row takes the whole selection along, in list order.
 */
export function SortableList({
  order,
  selectedIds,
  onDrop,
  titleOf,
  where,
  children,
}: {
  order: string[];
  selectedIds: readonly string[];
  onDrop: (block: string[], activeId: string, overId: string) => Promise<void>;
  titleOf: (id: string) => string;
  /** Where the rows are, as in "number 3 in your queue". */
  where: string;
  children: ReactNode;
}) {
  const sensors = useSensors(
    // A few pixels of travel before it counts as a drag, so a tap on the handle is not one.
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const [activeId, setActiveId] = useState<string | null>(null);
  /** The nearest area that scrolls the rows: the only one a drag scrolls. */
  const scroller = useRef<Element | null>(null);
  const carried = useMemo(() => (activeId ? blockOf(activeId, selectedIds) : []), [activeId, selectedIds]);
  const title = (id: string | number) => {
    const block = blockOf(String(id), selectedIds);
    return block.length > 1 ? `${block.length} tracks` : titleOf(String(id));
  };
  const placeOf = (id: string | number) => order.indexOf(String(id)) + 1;
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${title(active.id)}, number ${placeOf(active.id)} in ${where}.`,
    onDragOver: ({ active, over }) =>
      over ? `${title(active.id)} is over number ${placeOf(over.id)}.` : `${title(active.id)} is outside ${where}.`,
    onDragEnd: ({ active, over }) =>
      over ? `Moved ${title(active.id)} to number ${placeOf(over.id)}.` : `${title(active.id)} stayed where it was.`,
    onDragCancel: ({ active }) => `${title(active.id)} stayed where it was.`,
  };
  const onDragStart = ({ active, activatorEvent }: DragStartEvent) => {
    setActiveId(String(active.id));
    // The event lands on the handle's icon as often as on the handle; dnd-kit looks up from an HTML element only.
    const handle = activatorEvent.target instanceof Element ? activatorEvent.target.closest('.drag-handle') : null;
    scroller.current = getScrollableAncestors(handle, 1)[0] ?? null;
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setActiveId(null);
    if (!over) return;
    const id = String(active.id);
    void onDrop(blockOf(id, selectedIds), id, String(over.id));
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      // A list scrolling in a box of its own (the queue) scrolls that box alone,
      // never the page around it, and the page only when the list lives in it
      // (the playlist editor). The dragged row stays inside what that area
      // shows: a row pulled past it would lengthen the area under it, and the
      // area would keep scrolling on into blank space.
      autoScroll={{ canScroll: (element) => element === scroller.current }}
      modifiers={[restrictToFirstScrollableAncestor]}
      accessibility={{
        announcements,
        screenReaderInstructions: {
          draggable:
            'To move a track, press Space or Enter on its handle, use the arrow keys, then press Space or Enter again to drop it, or Escape to cancel. A selected track takes the rest of the selection with it.',
        },
      }}
      onDragStart={onDragStart}
      onDragCancel={() => setActiveId(null)}
      onDragEnd={onDragEnd}
    >
      <CarriedRows.Provider value={{ activeId, carried }}>
        <SortableContext items={order} strategy={verticalListSortingStrategy}>
          {children}
        </SortableContext>
      </CarriedRows.Provider>
    </DndContext>
  );
}

/** One row of a SortableList: what it needs on its `<li>`, and its handle. */
export function useSortableRow(id: string, disabled: boolean, title: string): RowDrag {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id,
    disabled,
  });
  const { activeId, carried } = useContext(CarriedRows);
  return {
    ref: setNodeRef,
    style: { transform: CSS.Translate.toString(transform), transition },
    dragging: isDragging,
    carrying: isDragging ? carried.length : 0,
    carried: activeId !== id && carried.includes(id),
    handle: (
      <button
        ref={setActivatorNodeRef}
        type="button"
        className="drag-handle"
        title="Drag to move"
        {...attributes}
        {...listeners}
        aria-label={`Move ${title}: drag, or press Space and use the arrow keys`}
      >
        <GripVertical size={16} aria-hidden="true" />
      </button>
    ),
  };
}

/** Under a list of more than one row while nothing is selected: how to use it. */
export function SortableHint() {
  return (
    <p className="sortable-hint">
      Drag a track by its handle to move it. Click a row to select it; Ctrl (Cmd on a Mac) or Shift selects more,
      and dragging any of them moves them all.
    </p>
  );
}
