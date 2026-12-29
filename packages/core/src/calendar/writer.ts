import type { CalendarEventPayload } from '@solarhr/db';

/*
 * Writing one entry into one mailbox. Two implementations: Microsoft Graph (graph.ts) and a
 * stand-in that records and sends nothing (below), for tests, development and a demo site.
 */

export type CalendarFailure =
  /** No mailbox at that address: this person's own problem. */
  | 'mailbox'
  /** Refused for this mailbox: outside the allowed group, or the permission is missing. */
  | 'denied'
  /** Signing in was refused: our set-up. */
  | 'auth'
  /** Microsoft asked us to wait. */
  | 'throttled'
  /** Microsoft was busy, unwell or silent. */
  | 'temporary'
  /** This entry was refused for what it holds. */
  | 'rejected';

/** A failure in words of our own: nothing Microsoft or the network said is carried in it. */
export class CalendarError extends Error {
  readonly retryAfterSeconds: number | undefined;
  /** A create may have gone through: look for the entry before creating again. */
  readonly maybeCreated: boolean;
  /** An answer that says neither yes nor no: not tried for ever. */
  readonly unrecognised: boolean;

  constructor(
    message: string,
    readonly kind: CalendarFailure,
    options: {
      retryAfterSeconds?: number | undefined;
      maybeCreated?: boolean;
      unrecognised?: boolean;
    } = {},
  ) {
    super(message);
    this.name = 'CalendarError';
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.maybeCreated = options.maybeCreated ?? false;
    this.unrecognised = options.unrecognised ?? false;
  }
}

export interface PutInput {
  mailbox: string;
  /** The mark the entry carries, so that the app can tell its own. */
  itemId: string;
  /** The entry to update; null to create one. */
  eventId: string | null;
  /** The same for every try at one create. */
  transactionId: string;
  event: CalendarEventPayload;
  /** An earlier create may have gone through. */
  mayExist: boolean;
}

export interface CalendarWriter {
  readonly name: 'graph' | 'stand_in';
  /** Creates or updates one entry. */
  put(input: PutInput): Promise<{ eventId: string }>;
  /**
   * Removes one entry, and any other carrying its mark. One already gone is done; a mailbox that
   * is not there is a `mailbox` failure, for the caller to judge.
   */
  remove(input: { mailbox: string; itemId: string; eventId: string | null }): Promise<void>;
  /**
   * Writes a test entry into one mailbox and takes it out again. `leftover` is the entry's id when
   * it was written but could not be taken out.
   */
  check(input: {
    mailbox: string;
    itemId: string;
    event: CalendarEventPayload;
  }): Promise<{ leftover: string | null }>;
}

export type StandInCall =
  | { call: 'put'; input: PutInput }
  | { call: 'remove'; input: { mailbox: string; itemId: string; eventId: string | null } }
  | { call: 'check'; input: { mailbox: string; itemId: string; event: CalendarEventPayload } };

/** An entry id a stand-in made: a real writer treats the entry as never written. */
export const STAND_IN_EVENT = 'stand-in:';

/** How many calls a stand-in keeps: a demo site runs for weeks. */
const KEPT = 500;

/** Records what it is asked and sends nothing anywhere. */
export function createStandInCalendarWriter(): CalendarWriter & { calls: StandInCall[] } {
  const calls: StandInCall[] = [];
  const record = (call: StandInCall) => {
    calls.push(call);
    if (calls.length > KEPT) calls.shift();
  };
  return {
    name: 'stand_in',
    calls,
    async put(input) {
      record({ call: 'put', input });
      return { eventId: `${STAND_IN_EVENT}${input.itemId}` };
    },
    async remove(input) {
      record({ call: 'remove', input });
    },
    async check(input) {
      record({ call: 'check', input });
      return { leftover: null };
    },
  };
}
