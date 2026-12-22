import { describe, expect, it } from 'vitest';
import { TypedEntry } from './typed-entry';

const limits = { today: '2026-11-19', max: '2026-11-19' };

describe('a typed date and the click outside', () => {
  it('warns over text that cannot be read, once, and keeps the calendar open', () => {
    const entry = new TypedEntry();
    entry.set('31/02/1986');
    expect(entry.leave(limits)).toEqual({
      close: false,
      taken: { kind: 'refused', problem: 'unread' },
    });
    // The next click outside closes it.
    expect(entry.leave(limits)).toEqual({ close: true, taken: null });
  });

  it('warns again after new text, in the same tick as the typing', () => {
    const entry = new TypedEntry();
    entry.set('31/02/1986');
    entry.take(limits); // the box was left: warned once
    expect(entry.warned).toBe(true);
    // Typing again and then clicking outside before anything is rendered: the click must warn
    // and stay open, not read the warning of the text before as "already told".
    entry.set('14/3/198');
    expect(entry.warned).toBe(false);
    expect(entry.leave(limits)).toEqual({
      close: false,
      taken: { kind: 'refused', problem: 'unread' },
    });
  });

  it('takes what was typed when it is whole and allowed, and closes', () => {
    const entry = new TypedEntry();
    entry.set('14/3/1986');
    expect(entry.leave(limits)).toEqual({
      close: true,
      taken: { kind: 'taken', day: '1986-03-14' },
    });
  });

  it('refuses a date outside the bounds as not allowed', () => {
    const entry = new TypedEntry();
    entry.set('20/11/2026');
    expect(entry.take(limits)).toEqual({ kind: 'refused', problem: 'outside' });
  });

  it('closes over an empty box without a word', () => {
    const entry = new TypedEntry();
    expect(entry.leave(limits)).toEqual({ close: true, taken: { kind: 'empty' } });
  });

  it('reads a two-digit year only against the limits', () => {
    const entry = new TypedEntry();
    entry.set('14/3/86');
    expect(entry.take(limits)).toEqual({ kind: 'taken', day: '1986-03-14' });
  });
});
