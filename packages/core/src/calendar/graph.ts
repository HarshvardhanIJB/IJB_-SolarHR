import { createHash } from 'node:crypto';
import type { CalendarEventPayload } from '@solarhr/db';
import { isSingleMailbox } from '../notifications/email';
import { CalendarError, STAND_IN_EVENT, type CalendarWriter, type PutInput } from './writer';

/*
 * The Microsoft Graph writer, app-only (client credentials). The only hosts ever called are the two
 * below: no address comes from a setting or from data, and a redirect is an error. The tenant, the
 * client id and the secret are never logged and never put in an error; the token is kept in memory
 * only.
 */

export const MICROSOFT_LOGIN = 'https://login.microsoftonline.com';
export const MICROSOFT_GRAPH = 'https://graph.microsoft.com';

/** The extended property that marks an entry as this app's, with the entry's own id as its value. */
export const CALENDAR_MARKER = 'String {4f0a6b1e-9d52-4c7b-8a3e-1c6f2b9d7e54} Name SolarHRItem';

const TIMEOUT_MS = 15_000;

export interface GraphConfig {
  tenantId: string;
  clientId: string;
  clientSecret: string;
}

export interface GraphOptions {
  /** For tests: a fetch that leads to a local fake. The addresses asked for stay the real ones. */
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

interface Reply {
  status: number;
  body: Record<string, unknown>;
  /** The reply could not be read. */
  unreadable: boolean;
  retryAfterSeconds: number | undefined;
}

/** Only a short code of letters is ever kept of what Microsoft says. */
const code = (value: unknown) =>
  typeof value === 'string' && /^[A-Za-z0-9_.-]{1,100}$/.test(value) ? value : undefined;

const errorCode = (reply: Reply) =>
  code((reply.body['error'] as { code?: unknown } | undefined)?.code);

const NO_MAILBOX = new Set(['MailboxNotEnabledForRESTAPI', 'ErrorInvalidUser', 'ResourceNotFound']);

function retryAfter(headers: Headers, now: number): number | undefined {
  const value = headers.get('retry-after');
  if (!value) return undefined;
  if (/^\d+$/.test(value.trim())) return Number(value);
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, Math.ceil((at - now) / 1000));
}

/** What a refused or failed Graph call means. `create`: the call that may have made an entry. */
function failure(reply: Reply, create = false): CalendarError {
  const { status, retryAfterSeconds } = reply;
  const named = errorCode(reply);
  const said = `Microsoft answered ${status}${named ? ` ${named}` : ''}.`;
  if (named && NO_MAILBOX.has(named)) {
    return new CalendarError(`No mailbox was found. ${said}`, 'mailbox');
  }
  if (status === 401) return new CalendarError(`Sign-in was refused. ${said}`, 'auth');
  if (status === 403) return new CalendarError(`Access was refused. ${said}`, 'denied');
  // A code not known here is not guessed at: it is shown, with the status, for the person.
  if (status === 404) return new CalendarError(`Microsoft did not find it. ${said}`, 'mailbox');
  if (status === 429) {
    return new CalendarError(`Microsoft asked us to wait. ${said}`, 'throttled', {
      retryAfterSeconds,
    });
  }
  if (status < 400) {
    // A yes that cannot be used (no entry id, another status) is no yes.
    return new CalendarError(`Microsoft’s answer was not recognised. ${said}`, 'temporary', {
      maybeCreated: create,
      unrecognised: true,
    });
  }
  if (status >= 500 || status === 408 || status === 409 || status === 423) {
    return new CalendarError(`Microsoft could not do it just now. ${said}`, 'temporary', {
      retryAfterSeconds,
      // A server error or a conflict: it may be there.
      maybeCreated: create,
    });
  }
  return new CalendarError(`Microsoft refused this entry. ${said}`, 'rejected');
}

const eventBody = (event: CalendarEventPayload) => ({
  subject: event.title,
  start: { dateTime: event.start, timeZone: event.timeZone },
  end: { dateTime: event.end, timeZone: event.timeZone },
  isAllDay: event.allDay,
  showAs: event.showAs,
  isReminderOn: false,
  // Delegates and colleagues with leave to see details see the time taken, not the title.
  sensitivity: 'private',
});

export function createGraphCalendarWriter(
  config: GraphConfig,
  options: GraphOptions = {},
): CalendarWriter {
  const call = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  let token: { value: string; until: number } | undefined;

  async function send(url: string, init: RequestInit, create = false): Promise<Reply> {
    let response: Response;
    let text: string;
    try {
      response = await call(url, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
      text = await response.text();
    } catch {
      // The cause holds the address, and with it the tenant: it is not kept.
      throw new CalendarError('Microsoft could not be reached.', 'temporary', {
        maybeCreated: create,
      });
    }
    let body: Record<string, unknown> = {};
    let unreadable = false;
    if (text) {
      try {
        const parsed: unknown = JSON.parse(text);
        if (parsed && typeof parsed === 'object') body = parsed as Record<string, unknown>;
        else unreadable = true;
      } catch {
        unreadable = true;
      }
    }
    return {
      status: response.status,
      body,
      unreadable,
      retryAfterSeconds: retryAfter(response.headers, now()),
    };
  }

  async function accessToken(): Promise<string> {
    if (token && token.until > now()) return token.value;
    token = undefined;
    const reply = await send(
      `${MICROSOFT_LOGIN}/${encodeURIComponent(config.tenantId)}/oauth2/v2.0/token`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: config.clientId,
          client_secret: config.clientSecret,
          scope: `${MICROSOFT_GRAPH}/.default`,
        }).toString(),
      },
    );
    const value = reply.body['access_token'];
    if (reply.status === 200 && typeof value === 'string' && value) {
      const seconds = Number(reply.body['expires_in']) || 300;
      token = { value, until: now() + Math.max(30, seconds - 60) * 1000 };
      return value;
    }
    const number = (reply.body['error_codes'] as unknown[] | undefined)?.[0];
    const named = [
      code(reply.body['error']),
      typeof number === 'number' ? `AADSTS${number}` : undefined,
    ]
      .filter(Boolean)
      .join(' ');
    const said = `Microsoft answered ${reply.status}${named ? ` ${named}` : ''}.`;
    if (reply.status === 429) {
      throw new CalendarError(`Microsoft asked us to wait. ${said}`, 'throttled', {
        retryAfterSeconds: reply.retryAfterSeconds,
      });
    }
    if (reply.status >= 500 || reply.status === 408) {
      throw new CalendarError(`Microsoft could not sign us in just now. ${said}`, 'temporary', {
        retryAfterSeconds: reply.retryAfterSeconds,
      });
    }
    throw new CalendarError(`Sign-in was refused. ${said}`, 'auth');
  }

  async function graph(
    method: string,
    path: string,
    body?: unknown,
    create = false,
  ): Promise<Reply> {
    for (let attempt = 0; ; attempt += 1) {
      const bearer = await accessToken();
      const reply = await send(
        `${MICROSOFT_GRAPH}/v1.0${path}`,
        {
          method,
          headers: {
            authorization: `Bearer ${bearer}`,
            prefer: 'IdType="ImmutableId"',
            ...(body ? { 'content-type': 'application/json' } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        },
        create,
      );
      // A token that ran out early is asked for again, once.
      if (reply.status !== 401 || attempt > 0) return reply;
      token = undefined;
    }
  }

  function eventsPath(mailbox: string): string {
    // The address is data: it is one path segment and never anything else.
    // No slash either way round, even encoded: no work address has one.
    if (!isSingleMailbox(mailbox) || mailbox.startsWith('.') || /[\\/]/.test(mailbox)) {
      throw new CalendarError('The work e-mail address is not a valid address.', 'mailbox');
    }
    return `/users/${encodeURIComponent(mailbox)}/events`;
  }

  /** The entries of one mailbox that carry this item's mark: nothing else is ever listed. */
  async function findOwn(mailbox: string, itemId: string): Promise<string[]> {
    const value = itemId.replaceAll("'", "''");
    const query = new URLSearchParams({
      $filter: `singleValueExtendedProperties/Any(ep: ep/id eq '${CALENDAR_MARKER}' and ep/value eq '${value}')`,
      $select: 'id',
      $top: '10',
    });
    const reply = await graph('GET', `${eventsPath(mailbox)}?${query.toString()}`);
    const rows = reply.body['value'];
    if (reply.status !== 200 || !Array.isArray(rows)) throw failure(reply);
    return rows.flatMap((row) => {
      const id = (row as { id?: unknown }).id;
      return typeof id === 'string' && id ? [id] : [];
    });
  }

  /** False when there is no such entry. */
  async function update(
    mailbox: string,
    eventId: string,
    event: CalendarEventPayload,
  ): Promise<boolean> {
    const reply = await graph(
      'PATCH',
      `${eventsPath(mailbox)}/${encodeURIComponent(eventId)}`,
      eventBody(event),
    );
    if (reply.status === 200) return true;
    if (reply.status === 404 && !NO_MAILBOX.has(errorCode(reply) ?? '')) return false;
    throw failure(reply);
  }

  async function create(input: PutInput, transactionId: string): Promise<string> {
    const reply = await graph(
      'POST',
      eventsPath(input.mailbox),
      {
        ...eventBody(input.event),
        transactionId,
        singleValueExtendedProperties: [{ id: CALENDAR_MARKER, value: input.itemId }],
      },
      true,
    );
    const id = reply.body['id'];
    // Only the documented answer counts: 201 with the new entry's id.
    if (reply.status === 201 && typeof id === 'string' && id) return id;
    // Microsoft may answer a repeated transaction id with a conflict: the entry is then there.
    if (reply.status === 409) {
      try {
        const [existing] = await findOwn(input.mailbox, input.itemId);
        if (existing && (await update(input.mailbox, existing, input.event))) return existing;
      } catch (error) {
        if (!(error instanceof CalendarError)) throw error;
        // The conflict still stands: something may be there.
        throw new CalendarError(error.message, error.kind, {
          retryAfterSeconds: error.retryAfterSeconds,
          maybeCreated: true,
        });
      }
    }
    throw failure(reply, true);
  }

  async function remove(input: { mailbox: string; itemId: string; eventId: string | null }) {
    /** False when there is no entry by that id. */
    const drop = async (eventId: string) => {
      const reply = await graph(
        'DELETE',
        `${eventsPath(input.mailbox)}/${encodeURIComponent(eventId)}`,
      );
      if (reply.status === 204 || reply.status === 200) return true;
      if (reply.status === 404 && !NO_MAILBOX.has(errorCode(reply) ?? '')) return false;
      throw failure(reply);
    };
    const known = input.eventId?.startsWith(STAND_IN_EVENT) ? null : input.eventId;
    if (known && (await drop(known))) return;
    // Not there by that id: a replacement whose create was never answered may still be.
    for (const eventId of await findOwn(input.mailbox, input.itemId)) await drop(eventId);
  }

  async function put(input: PutInput): Promise<{ eventId: string }> {
    const known = input.eventId?.startsWith(STAND_IN_EVENT) ? null : input.eventId;
    if (known && (await update(input.mailbox, known, input.event))) return { eventId: known };
    // Before creating again, look for what an earlier try may have left.
    if (known || input.mayExist) {
      const [existing, ...extra] = await findOwn(input.mailbox, input.itemId);
      for (const eventId of extra) {
        await graph('DELETE', `${eventsPath(input.mailbox)}/${encodeURIComponent(eventId)}`);
      }
      if (existing && (await update(input.mailbox, existing, input.event))) {
        return { eventId: existing };
      }
    }
    // A create that replaces a vanished entry is a new one, with its own transaction id.
    const transactionId = known
      ? `${input.transactionId}-${createHash('sha256').update(known).digest('hex').slice(0, 12)}`
      : input.transactionId;
    return { eventId: await create(input, transactionId) };
  }

  return {
    name: 'graph',
    put,
    remove,
    async check({ mailbox, itemId, event }) {
      const { eventId } = await put({
        mailbox,
        itemId,
        eventId: null,
        transactionId: itemId,
        event,
        mayExist: false,
      });
      try {
        await remove({ mailbox, itemId, eventId });
        return { leftover: null };
      } catch {
        return { leftover: eventId };
      }
    },
  };
}
