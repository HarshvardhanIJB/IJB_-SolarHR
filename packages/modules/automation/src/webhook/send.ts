import { createHmac } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns';
import type { ClientRequest, IncomingMessage, RequestOptions } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { checkWebhookUrl, hostOf, isRefusedAddress } from './address';

/*
 * One signed POST. The name is resolved by us, every address it gives is checked, and the socket is
 * opened to the checked address (no second lookup to rebind). Redirects are never followed: a
 * redirect is a failure. The answer's body is thrown away.
 */

export const TIMEOUT_MS = 10_000;

/** The signature covers the time and the body: `v1=hex(HMAC-SHA256(secret, "<time>.<body>"))`. */
export function signBody(secret: string, timestamp: string, body: string): string {
  return `v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

export interface Resolved {
  address: string;
  family: number;
}

/**
 * The network, replaceable by tests only (a local receiver is exactly what production refuses).
 * Nothing in the environment or the database can change it.
 */
export interface WebhookNet {
  resolve(host: string): Promise<Resolved[]>;
  refused(address: string): boolean;
  request(
    url: URL,
    options: RequestOptions,
    onResponse: (response: IncomingMessage) => void,
  ): ClientRequest;
}

export const publicNet: WebhookNet = {
  resolve: (host) =>
    new Promise((resolve, reject) => {
      dnsLookup(host, { all: true, verbatim: true }, (error, addresses) =>
        error ? reject(error) : resolve(addresses),
      );
    }),
  refused: isRefusedAddress,
  request: (url, options, onResponse) => httpsRequest(url, options, onResponse),
};

export type SendResult =
  { ok: true; status: number } | { ok: false; status: number | null; error: SendError };

export type SendError =
  | 'address_refused'
  | 'name_not_found'
  | 'redirect_refused'
  | 'http_error'
  | 'timeout'
  | 'connection_failed';

class Refused extends Error {
  constructor(readonly reason: SendError) {
    super(reason);
  }
}

export async function sendSigned(
  input: {
    url: string;
    secret: string;
    body: string;
    deliveryId: string;
    event: string;
    at: Date;
  },
  net: WebhookNet = publicNet,
  timeoutMs: number = TIMEOUT_MS,
): Promise<SendResult> {
  const checked = checkWebhookUrl(input.url);
  if ('problem' in checked) return { ok: false, status: null, error: 'address_refused' };
  const { url } = checked;
  const host = hostOf(url);
  // An address literal is never looked up by Node, so it is checked here as well as in the URL.
  if (isIP(host) && net.refused(host)) {
    return { ok: false, status: null, error: 'address_refused' };
  }

  const lookup: LookupFunction = (hostname, options, callback) => {
    const done = callback as (
      error: NodeJS.ErrnoException | null,
      address?: string | Resolved[],
      family?: number,
    ) => void;
    net.resolve(hostname).then(
      (addresses) => {
        const first = addresses[0];
        if (!first) return done(new Refused('name_not_found'));
        // One refused address refuses the name: which one is used must not be a matter of luck.
        if (addresses.some((a) => net.refused(a.address))) {
          return done(new Refused('address_refused'));
        }
        if ((options as { all?: boolean }).all) return done(null, [first]);
        done(null, first.address, first.family);
      },
      () => done(new Refused('name_not_found')),
    );
  };

  const timestamp = String(Math.floor(input.at.getTime() / 1000));
  return new Promise<SendResult>((resolve) => {
    let settled = false;
    const finish = (result: SendResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const request = net.request(
      url,
      {
        method: 'POST',
        // A new connection each time: a pooled one would skip the lookup.
        agent: false,
        lookup,
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(input.body),
          'user-agent': 'SolarHR-Webhooks',
          'x-solarhr-event': input.event,
          'x-solarhr-delivery': input.deliveryId,
          'x-solarhr-timestamp': timestamp,
          'x-solarhr-signature': signBody(input.secret, timestamp, input.body),
        },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        response.destroy();
        if (status >= 200 && status < 300) return finish({ ok: true, status });
        if (status >= 300 && status < 400) {
          return finish({ ok: false, status, error: 'redirect_refused' });
        }
        finish({ ok: false, status, error: 'http_error' });
      },
    );
    const timer = setTimeout(() => {
      finish({ ok: false, status: null, error: 'timeout' });
      request.destroy();
    }, timeoutMs);
    request.on('error', (error) =>
      finish({
        ok: false,
        status: null,
        error: error instanceof Refused ? error.reason : 'connection_failed',
      }),
    );
    request.end(input.body);
  });
}
