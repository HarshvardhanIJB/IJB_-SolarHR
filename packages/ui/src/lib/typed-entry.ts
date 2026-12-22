import { parseDayFirst, type ISODate } from './dates';

/** What a typed date is read against: today, and the field's bounds. */
export interface EntryLimits {
  today: ISODate;
  min?: ISODate | undefined;
  max?: ISODate | undefined;
}

export type Taken =
  | { kind: 'empty' }
  | { kind: 'taken'; day: ISODate }
  | { kind: 'refused'; problem: 'unread' | 'outside' };

/**
 * The text typed into a date picker and whether it has already been warned about. It lives in a
 * plain object, not in React state: a click right after a keystroke reaches the picker's handlers
 * before the next render has been committed, and a handler that reads state then sees the text and
 * the warning of the keystroke before. The object is changed the moment the person types.
 */
export class TypedEntry {
  text = '';
  /** The text could not be taken and the person has been told why. */
  warned = false;

  /** New text: nothing has been warned about yet. */
  set(text: string): void {
    this.text = text;
    this.warned = false;
  }

  /** Reads the text. Text that cannot be taken is warned about, once. */
  take(limits: EntryLimits): Taken {
    if (this.text.trim() === '') return { kind: 'empty' };
    const day = parseDayFirst(this.text, limits);
    const outside =
      day !== null && ((limits.min && day < limits.min) || (limits.max && day > limits.max));
    if (!day || outside) {
      this.warned = true;
      return { kind: 'refused', problem: day ? 'outside' : 'unread' };
    }
    return { kind: 'taken', day };
  }

  /**
   * A click or touch outside the calendar. It closes it, taking what was typed, except the first
   * time over text that cannot be taken: that only says why, and keeps the calendar open so the
   * text can be corrected. The next one closes.
   */
  leave(limits: EntryLimits): { close: boolean; taken: Taken | null } {
    if (this.warned) return { close: true, taken: null };
    const taken = this.take(limits);
    return { close: taken.kind !== 'refused', taken };
  }
}
