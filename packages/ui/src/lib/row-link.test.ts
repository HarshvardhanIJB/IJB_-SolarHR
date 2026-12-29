import { describe, expect, it } from 'vitest';
import { newTabHref, type RowClick } from './row-link';

const cell = { closest: () => null } as unknown as EventTarget;
const link = { closest: () => ({}) } as unknown as EventTarget;
const click = (over: Partial<RowClick> = {}): RowClick => ({
  button: 0,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  target: cell,
  ...over,
});

describe('a row that stands for a page', () => {
  it('opens in a new tab on the middle button or with Cmd, Ctrl or Shift held', () => {
    for (const over of [{ button: 1 }, { metaKey: true }, { ctrlKey: true }, { shiftKey: true }]) {
      expect(newTabHref(click(over), '/staff/loans/1')).toBe('/staff/loans/1');
    }
  });

  it('is left to the row on a plain click, the right button or a row with no page', () => {
    expect(newTabHref(click(), '/staff/loans/1')).toBeNull();
    expect(newTabHref(click({ button: 2, ctrlKey: true }), '/staff/loans/1')).toBeNull();
    expect(newTabHref(click({ metaKey: true }), null)).toBeNull();
    expect(newTabHref(click({ metaKey: true }), undefined)).toBeNull();
  });

  it('leaves the clicks of a link or a control inside it alone', () => {
    expect(newTabHref(click({ metaKey: true, target: link }), '/staff/loans/1')).toBeNull();
  });
});
