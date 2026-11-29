import { describe, expect, it } from 'vitest';
import { keepListed, NO_SELECTION, selectRow, type RowSelection } from './selection';

const order = ['a', 'b', 'c', 'd', 'e'];
const plain = { toggle: false, range: false };
const ctrl = { toggle: true, range: false };
const shift = { toggle: false, range: true };
const ids = (selection: RowSelection) => [...selection.ids].sort();

describe('selecting rows', () => {
  it('selects one row with a plain click, and clears it with a second', () => {
    const one = selectRow(NO_SELECTION, order, 'b', plain);
    expect(ids(one)).toEqual(['b']);
    expect(ids(selectRow(one, order, 'd', plain))).toEqual(['d']);
    expect(selectRow(one, order, 'b', plain)).toEqual(NO_SELECTION);
  });

  it('adds and removes single rows with Ctrl or Cmd', () => {
    let selection = selectRow(NO_SELECTION, order, 'a', plain);
    selection = selectRow(selection, order, 'c', ctrl);
    selection = selectRow(selection, order, 'e', ctrl);
    expect(ids(selection)).toEqual(['a', 'c', 'e']);
    expect(ids(selectRow(selection, order, 'c', ctrl))).toEqual(['a', 'e']);
  });

  it('selects a range from the last row clicked with Shift, either way', () => {
    const start = selectRow(NO_SELECTION, order, 'b', plain);
    expect(ids(selectRow(start, order, 'd', shift))).toEqual(['b', 'c', 'd']);
    const fromBelow = selectRow(NO_SELECTION, order, 'd', plain);
    expect(ids(selectRow(fromBelow, order, 'a', shift))).toEqual(['a', 'b', 'c', 'd']);
    // A second Shift-click reaches from the same row, replacing the range.
    const narrowed = selectRow(selectRow(start, order, 'e', shift), order, 'c', shift);
    expect(ids(narrowed)).toEqual(['b', 'c']);
  });

  it('adds a range to the selection with Ctrl and Shift together', () => {
    let selection = selectRow(NO_SELECTION, order, 'a', plain);
    selection = selectRow(selection, order, 'd', ctrl);
    selection = selectRow(selection, order, 'e', { toggle: true, range: true });
    expect(ids(selection)).toEqual(['a', 'd', 'e']);
  });

  it('treats Shift with nothing clicked yet as a plain click', () => {
    expect(ids(selectRow(NO_SELECTION, order, 'c', shift))).toEqual(['c']);
  });

  it('forgets rows that left the list, and keeps the same selection when none did', () => {
    const selection = selectRow(selectRow(NO_SELECTION, order, 'b', plain), order, 'd', shift);
    expect(keepListed(selection, order)).toBe(selection);
    const after = keepListed(selection, ['a', 'c', 'e']);
    expect(ids(after)).toEqual(['c']);
    expect(after.anchor).toBeNull();
  });
});
