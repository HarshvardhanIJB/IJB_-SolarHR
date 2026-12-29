import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { CALENDAR_MARKER, MICROSOFT_GRAPH, MICROSOFT_LOGIN } from './graph';

/*
 * A small fake of Microsoft's sign-in and of the calendar part of Graph, on this machine, for tests:
 * start it in the test and stop it there. It stands in for what the documentation says; it is not
 * Microsoft. The writer asks for the real addresses; `fetch` here leads them to the fake and refuses
 * any other host.
 */

export interface FakeRequest {
  host: 'login' | 'graph';
  method: string;
  path: string;
  query: string;
  headers: Record<string, string>;
  body: string;
}

export interface FakeEvent {
  id: string;
  mailbox: string;
  transactionId: string;
  marker: string;
  fields: Record<string, unknown>;
}

export interface FakeFailure {
  /** Which calls fail: `token`, or a Graph method. */
  on: 'token' | 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'graph';
  status: number;
  code?: string;
  retryAfter?: string;
  /** How many calls fail; every one when absent. */
  times?: number;
  /** Do what was asked and then drop the connection, as a lost reply does. */
  dropReply?: boolean;
}

export async function startFakeGraph(options: { mailboxes: string[] }) {
  const requests: FakeRequest[] = [];
  const events = new Map<string, FakeEvent>();
  const mailboxes = new Set(options.mailboxes.map((m) => m.toLowerCase()));
  const refused = new Set<string>();
  const failures: FakeFailure[] = [];
  let tokens = 0;
  let made = 0;
  /** What a repeated transaction id is answered with: the documentation does not say. */
  let duplicate: 'same' | 'conflict' = 'same';

  const take = (on: FakeFailure['on'][]) => {
    const found = failures.find((f) => on.includes(f.on) && f.times !== 0);
    if (found?.times !== undefined) found.times -= 1;
    return found;
  };

  const reply = (
    response: ServerResponse,
    status: number,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => {
    response.writeHead(status, { 'content-type': 'application/json', ...headers });
    response.end(body === undefined ? '' : JSON.stringify(body));
  };
  const refuse = (response: ServerResponse, failure: FakeFailure) =>
    reply(
      response,
      failure.status,
      { error: { code: failure.code ?? 'generalException', message: 'fake' } },
      failure.retryAfter ? { 'retry-after': failure.retryAfter } : {},
    );

  function handle(request: IncomingMessage, response: ServerResponse, body: string) {
    const url = new URL(request.url!, 'http://fake');
    const [, host, ...rest] = url.pathname.split('/') as [string, 'login' | 'graph', ...string[]];
    const path = `/${rest.join('/')}`;
    const method = request.method!;
    requests.push({
      host,
      method,
      path,
      query: url.search,
      headers: request.headers as Record<string, string>,
      body,
    });
    if (host === 'login') {
      const failure = take(['token']);
      if (failure) {
        return reply(response, failure.status, {
          error: failure.code ?? 'invalid_client',
          error_description: 'AADSTS7000215: fake description',
          error_codes: [7000215],
        });
      }
      tokens += 1;
      return reply(response, 200, {
        token_type: 'Bearer',
        expires_in: 3599,
        access_token: `fake-token-${tokens}`,
      });
    }
    const match = /^\/v1\.0\/users\/([^/]+)\/events(?:\/([^/]+))?$/.exec(path);
    if (!match) return reply(response, 404, { error: { code: 'ResourceNotFound' } });
    const mailbox = decodeURIComponent(match[1]!).toLowerCase();
    const eventId = match[2] ? decodeURIComponent(match[2]) : null;
    const failure = take([method as 'POST', 'graph']);
    if (failure && !failure.dropReply) return refuse(response, failure);
    if (refused.has(mailbox)) {
      return reply(response, 403, { error: { code: 'ErrorAccessDenied', message: 'fake' } });
    }
    if (!mailboxes.has(mailbox)) {
      return reply(response, 404, {
        error: { code: 'MailboxNotEnabledForRESTAPI', message: 'fake' },
      });
    }
    const existing = eventId ? events.get(eventId) : undefined;
    const gone = () => reply(response, 404, { error: { code: 'ErrorItemNotFound' } });

    if (method === 'GET') {
      const filter = url.searchParams.get('$filter') ?? '';
      const value = /ep\/value eq '([^']*)'/.exec(filter)?.[1];
      if (!filter.includes(CALENDAR_MARKER) || !value) {
        // The app lists nothing but what carries its mark.
        return reply(response, 400, { error: { code: 'BadRequest' } });
      }
      return reply(response, 200, {
        value: [...events.values()]
          .filter((e) => e.mailbox === mailbox && e.marker === value)
          .map((e) => ({ id: e.id })),
      });
    }
    if (method === 'POST') {
      const sent = JSON.parse(body) as Record<string, unknown>;
      const { transactionId, singleValueExtendedProperties, ...fields } = sent;
      const [property] = singleValueExtendedProperties as { id: string; value: string }[];
      const same = [...events.values()].find(
        (e) => e.mailbox === mailbox && e.transactionId === transactionId,
      );
      if (same) {
        if (duplicate === 'conflict') {
          return reply(response, 409, { error: { code: 'ErrorDuplicateTransactionId' } });
        }
        return reply(response, 201, { id: same.id, transactionId });
      }
      made += 1;
      const id = `AAMk-fake-${made}=`;
      events.set(id, {
        id,
        mailbox,
        transactionId: String(transactionId),
        marker: property!.value,
        fields,
      });
      if (failure?.dropReply) return void response.destroy();
      return reply(response, 201, { id, transactionId });
    }
    if (method === 'PATCH') {
      if (!existing || existing.mailbox !== mailbox) return gone();
      existing.fields = { ...existing.fields, ...(JSON.parse(body) as Record<string, unknown>) };
      if (failure?.dropReply) return void response.destroy();
      return reply(response, 200, { id: existing.id });
    }
    if (method === 'DELETE') {
      if (!existing || existing.mailbox !== mailbox) return gone();
      events.delete(existing.id);
      if (failure?.dropReply) return void response.destroy();
      response.writeHead(204);
      return void response.end();
    }
    return reply(response, 405);
  }

  const server = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => (body += chunk));
    request.on('end', () => handle(request, response, body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const redirected: typeof fetch = (input, init) => {
    const address = String(input);
    const to = address.startsWith(`${MICROSOFT_LOGIN}/`)
      ? `${base}/login${address.slice(MICROSOFT_LOGIN.length)}`
      : address.startsWith(`${MICROSOFT_GRAPH}/`)
        ? `${base}/graph${address.slice(MICROSOFT_GRAPH.length)}`
        : null;
    if (!to) throw new Error('Only Microsoft’s two hosts may be called');
    return fetch(to, init);
  };

  return {
    fetch: redirected,
    requests,
    /** The Graph calls, without the sign-ins. */
    graphCalls: () => requests.filter((r) => r.host === 'graph'),
    events: () => [...events.values()],
    mailboxes,
    refused,
    fail: (failure: FakeFailure) => failures.push(failure),
    heal: () => failures.splice(0),
    answerDuplicatesWith: (how: 'same' | 'conflict') => {
      duplicate = how;
    },
    /** The person deletes an entry themself. */
    drop: (id: string) => events.delete(id),
    async reset() {
      requests.length = 0;
      events.clear();
      failures.length = 0;
      refused.clear();
      duplicate = 'same';
    },
    stop: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export type FakeGraph = Awaited<ReturnType<typeof startFakeGraph>>;
