/** A click with Ctrl or Cmd adds to the selection; with Shift it reaches from the last one clicked. */
export interface SelectGesture {
  toggle: boolean;
  range: boolean;
}

/** Which rows of a list are selected, and the one a Shift-click reaches from. */
export interface RowSelection {
  ids: ReadonlySet<string>;
  anchor: string | null;
}

export const NO_SELECTION: RowSelection = { ids: new Set(), anchor: null };

/**
 * A click on a row, the way file lists do it. A plain click selects that row
 * alone, or clears it when it was the only one. Ctrl or Cmd adds or removes
 * one row. Shift selects every row from the last one clicked, replacing the
 * selection, or adding to it with Ctrl or Cmd held as well.
 */
export function selectRow(
  current: RowSelection,
  order: readonly string[],
  id: string,
  { toggle, range }: SelectGesture,
): RowSelection {
  const from = current.anchor === null ? -1 : order.indexOf(current.anchor);
  const to = order.indexOf(id);
  if (range && from >= 0 && to >= 0) {
    const reached = order.slice(Math.min(from, to), Math.max(from, to) + 1);
    return { ids: new Set([...(toggle ? current.ids : []), ...reached]), anchor: current.anchor };
  }
  if (toggle) {
    const ids = new Set(current.ids);
    if (ids.has(id)) ids.delete(id);
    else ids.add(id);
    return { ids, anchor: id };
  }
  if (current.ids.size === 1 && current.ids.has(id)) return NO_SELECTION;
  return { ids: new Set([id]), anchor: id };
}

/** The selection less any rows no longer in the list, kept as it was when nothing went. */
export function keepListed(current: RowSelection, order: readonly string[]): RowSelection {
  const listed = new Set(order);
  if ([...current.ids].every((id) => listed.has(id))) return current;
  return {
    ids: new Set([...current.ids].filter((id) => listed.has(id))),
    anchor: current.anchor !== null && listed.has(current.anchor) ? current.anchor : null,
  };
}
