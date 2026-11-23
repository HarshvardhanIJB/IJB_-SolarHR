import { createServer, type Server } from 'node:http';
import { timingSafeEqual } from 'node:crypto';

/*
 * The worker's only network surface, started only when QUIET_WHEN_IDLE is on:
 *   POST /wake   Authorization: Bearer <WORKER_WAKE_TOKEN>   → "someone is here"
 *   GET  /health                                              → 200 (no database, no token)
 * It sends nothing by itself, so an idle worker generates no outbound traffic.
 */

export function tokensMatch(given: string | undefined, expected: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createWakeServer(options: {
  token: string;
  touch: (reason: string) => Promise<unknown>;
  state: () => 'running' | 'stopped';
}): Server {
  return createServer((request, response) => {
    const path = (request.url ?? '/').split('?', 1)[0];
    if (request.method === 'GET' && path === '/health') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true, worker: options.state() }));
      return;
    }
    if (request.method === 'POST' && path === '/wake') {
      const header = request.headers.authorization ?? '';
      const given = header.startsWith('Bearer ') ? header.slice(7) : undefined;
      if (!tokensMatch(given, options.token)) {
        response.writeHead(401).end();
        return;
      }
      request.resume();
      options.touch('wake call').then(
        () => {
          response.writeHead(204).end();
        },
        () => {
          response.writeHead(503).end();
        },
      );
      return;
    }
    response.writeHead(404).end();
  });
}
