import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DeliveryError, OutgoingMessage } from './channels';
import { createGatewaySender, gatewayBody, type GatewayConfig } from './gateway';

/* A local HTTPS fake with a certificate made for this run: no real gateway is ever called. */

const KEY = 'invented-gateway-key-77';
const PHONE = '+919000000999';

let folder: string;
let server: Server;
let url: string;
let ca: string;
let answer: { status: number; body: string; silent?: boolean; trickle?: boolean };
let trickles: NodeJS.Timeout[] = [];
let seen: { headers: Record<string, unknown>; body: string }[] = [];

const message: OutgoingMessage = {
  deliveryId: 'd1',
  channel: 'sms',
  to: PHONE,
  subject: null,
  body: 'Interview: tomorrow',
  template: { id: '1107000000000000001', values: ['Asha', 'Monday'] },
};

beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), 'solarhr-gateway-'));
  const key = join(folder, 'key.pem');
  const cert = join(folder, 'cert.pem');
  execFileSync(
    'openssl',
    [
      ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost'],
      ...['-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'],
      ...['-keyout', key, '-out', cert],
    ],
    { stdio: 'ignore' },
  );
  ca = readFileSync(cert, 'utf8');
  server = createServer({ key: readFileSync(key), cert: ca }, (request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      seen.push({ headers: request.headers, body });
      // Takes the message and never answers.
      if (answer.silent) return;
      // Answers a byte at a time and never finishes: the line is never silent.
      if (answer.trickle) {
        response.writeHead(200);
        trickles.push(setInterval(() => response.write(' '), 100));
        return;
      }
      response.writeHead(answer.status, { 'content-type': 'application/json' });
      response.end(answer.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `https://127.0.0.1:${(server.address() as AddressInfo).port}/send?apikey=${KEY}`;
}, 60_000);

afterAll(async () => {
  trickles.forEach(clearInterval);
  trickles = [];
  server?.closeAllConnections();
  await new Promise((resolve) => server?.close(resolve));
  if (folder) rmSync(folder, { recursive: true, force: true });
});

beforeEach(() => {
  seen = [];
  answer = { status: 200, body: '{"id":"msg-42"}' };
});

const sender = (trust = true, over: Partial<GatewayConfig> = {}) =>
  createGatewaySender(
    'sms',
    { url, authHeader: 'authkey', authValue: KEY, body: 'json', ...over },
    trust ? { ca, timeoutMs: 1_000 } : {},
  );

const failureOf = async (work: Promise<unknown>) =>
  (await work.then(
    () => undefined,
    (error: unknown) => error,
  )) as DeliveryError;

/** Nothing a failure says may hold the number, the key or the address called. */
const clean = (error: DeliveryError) => {
  for (const secret of [PHONE, PHONE.slice(3), KEY, '127.0.0.1']) {
    expect(`${error.message} ${error.reason}`).not.toContain(secret);
  }
};

describe('gateway sender', () => {
  it('hands the template, the number and the key to the gateway', async () => {
    await expect(sender().send(message)).resolves.toEqual({ providerMessageId: 'msg-42' });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.headers['authkey']).toBe(KEY);
    expect(seen[0]!.headers['idempotency-key']).toBe('d1');
    expect(JSON.parse(seen[0]!.body)).toEqual({
      to: PHONE,
      templateId: '1107000000000000001',
      variables: ['Asha', 'Monday'],
      message: 'Interview: tomorrow',
      reference: 'd1',
    });
  });

  it('writes the other two body shapes', () => {
    const form = new URLSearchParams(gatewayBody('form', message).body);
    expect(Object.fromEntries(form)).toMatchObject({
      to: PHONE,
      template_id: '1107000000000000001',
      var1: 'Asha',
      var2: 'Monday',
      reference: 'd1',
    });
    expect(JSON.parse(gatewayBody('whatsapp-template', message).body)).toMatchObject({
      messaging_product: 'whatsapp',
      to: PHONE.slice(1),
      template: {
        name: '1107000000000000001',
        components: [{ type: 'body', parameters: [{ text: 'Asha' }, { text: 'Monday' }] }],
      },
    });
  });

  it('refuses to send without a template', () => {
    expect(() => gatewayBody('json', { ...message, template: undefined as never })).toThrow(
      'No template registered.',
    );
  });

  it.each([
    [400, '{}', 'channel'],
    [400, '{"message":"invalid mobile number"}', 'message'],
    [422, '{"error":"template rejected"}', 'message'],
    [400, '{"error":{"message":"Recipient phone number not in allowed list"}}', 'message'],
    [401, '{}', 'channel'],
    [403, '{}', 'channel'],
    [404, '{}', 'channel'],
    [405, '{}', 'channel'],
    [415, '{}', 'channel'],
    [302, '{}', 'channel'],
    [408, '{}', 'timeout'],
    [504, '{}', 'timeout'],
    [429, '{}', 'temporary'],
    [500, '{}', 'temporary'],
    [503, '{}', 'temporary'],
  ])('reads status %s with %s as a %s failure', async (status, body, kind) => {
    answer = { status, body };
    const error = await failureOf(sender().send(message));
    expect(error.kind).toBe(kind);
    expect(error.reason).toContain(`(${status}`);
    clean(error);
  });

  it.each([
    ['{"ErrorCode":"13","ErrorMessage":"Invalid template"}', 'message'],
    ['[{"status":"error"}]', 'channel'],
    ['{"messages":[{"status":"rejected"}]}', 'channel'],
    ['{"data":{"status":"error"}}', 'channel'],
    ['{"success":0}', 'channel'],
    ['{"success":false}', 'channel'],
    ['{"success":"false"}', 'channel'],
    ['{"status":false}', 'channel'],
    ['{"status":"undelivered"}', 'channel'],
    ['{"Status":"Error"}', 'channel'],
    ['{"return":false}', 'channel'],
    ['{"errors":[{"code":1}]}', 'channel'],
    ['{"error":"insufficient balance"}', 'channel'],
    ['{"id":"x1","status":"failed"}', 'channel'],
    ['ERR: INVALID TEMPLATE', 'message'],
    ['ERROR: insufficient balance', 'channel'],
    ['{"status":0}', 'unrecognised'],
    ['{"id":"1","status":"undeliverable"}', 'unrecognised'],
    ['{"id":"1","message_status":"held"}', 'unrecognised'],
    ['{"error":"invalid_number"}', 'message'],
    ['{"error":"Invalid MobileNo"}', 'message'],
    ['<?xml version="1.0"?><response><code>13</code></response>', 'unrecognised'],
    ['<!doctype html><title>Sign in</title><p>Down for maintenance</p>', 'unrecognised'],
    ['{"message":"queued"}', 'unrecognised'],
    ['OK 12345', 'unrecognised'],
    ['', 'unrecognised'],
  ])('does not count %j with status 200 as sent', async (body, kind) => {
    answer = { status: 200, body };
    const error = await failureOf(sender().send(message));
    expect(error, 'a reply that is not an acceptance must fail').toBeDefined();
    expect(error.kind).toBe(kind);
    clean(error);
  });

  it('marks a 500 or 502 as something that may have been taken', async () => {
    for (const [status, maybeSent] of [
      [500, true],
      [502, true],
      [503, false],
      [429, false],
    ] as const) {
      answer = { status, body: '{}' };
      expect((await failureOf(sender().send(message))).maybeSent, String(status)).toBe(maybeSent);
    }
  });

  it('names the reply’s fields, and none of their values, when it cannot read it', async () => {
    answer = {
      status: 200,
      body: `{"data":{"ref":"${PHONE}"},"state":"fine","${PHONE.slice(3)}":"sent"}`,
    };
    const error = await failureOf(sender().send(message));
    expect(error.shape).toBe('data.ref, state');
    clean(error);
  });

  it('keeps the reply’s code and none of its words', async () => {
    answer = { status: 200, body: `{"ErrorCode":"13","ErrorMessage":"no credit for ${PHONE}"}` };
    const error = await failureOf(sender().send(message));
    expect(error.reason).toBe('The gateway refused the message (200, code 13).');
    answer = { status: 200, body: `{"error":{"code":"${PHONE.slice(3)}"}}` };
    clean(await failureOf(sender().send(message)));
  });

  it('counts as sent only what the success rule names', async () => {
    const whatsapp = createGatewaySender(
      'whatsapp',
      { url, authHeader: 'authkey', authValue: KEY, body: 'whatsapp-template' },
      { ca },
    );
    answer = { status: 200, body: '{"messages":[{"id":"wamid.1","message_status":"accepted"}]}' };
    await expect(whatsapp.send(message)).resolves.toEqual({ providerMessageId: 'wamid.1' });

    answer = { status: 200, body: '{"type":"success","message":"queued"}' };
    await expect(sender(true, { success: 'equals:type=success' }).send(message)).resolves.toEqual({
      providerMessageId: 'http-200',
    });
    answer = { status: 200, body: 'OK 12345' };
    await expect(sender(true, { success: 'text:OK' }).send(message)).resolves.toBeDefined();
    answer = { status: 200, body: 'OKAY, not really' };
    expect((await failureOf(sender(true, { success: 'text:OK' }).send(message))).kind).toBe(
      'unrecognised',
    );
  });

  it('says it cannot tell when the gateway takes the message and does not answer', async () => {
    answer = { status: 200, body: '', silent: true };
    const error = await failureOf(sender().send(message));
    expect(seen).toHaveLength(1);
    expect(error.kind).toBe('timeout');
    clean(error);
  });

  it.each(['{"id":"1","errors":{}}', '{"id":"1","errors":[]}', '{"id":"1","error":null}'])(
    'counts %j as sent: an empty error is no refusal',
    async (body) => {
      answer = { status: 200, body };
      await expect(sender().send(message)).resolves.toEqual({ providerMessageId: '1' });
    },
  );

  it('ends a call that only trickles, by the clock and not by silence', async () => {
    answer = { status: 200, body: '', trickle: true };
    const started = Date.now();
    const error = await failureOf(sender().send(message));
    expect(error.kind).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(4_000);
    clean(error);
  });

  it('refuses a certificate it cannot verify, whatever the process is told', async () => {
    const before = process.env['NODE_TLS_REJECT_UNAUTHORIZED'];
    process.env['NODE_TLS_REJECT_UNAUTHORIZED'] = '0';
    try {
      const error = await failureOf(sender(false).send(message));
      expect(error.kind).toBe('channel');
      expect(seen).toHaveLength(0);
      clean(error);
    } finally {
      if (before === undefined) delete process.env['NODE_TLS_REJECT_UNAUTHORIZED'];
      else process.env['NODE_TLS_REJECT_UNAUTHORIZED'] = before;
    }
  });

  it('keeps a key that cannot be a header out of the error', async () => {
    const broken = sender(true, { authValue: `${KEY}\r\nx: 1` });
    const error = await failureOf(broken.send(message));
    expect(error.kind).toBe('channel');
    clean(error);
    expect(seen).toHaveLength(0);
  });

  it('takes https only', () => {
    expect(() =>
      createGatewaySender('sms', {
        url: 'http://127.0.0.1/send',
        authHeader: 'authkey',
        authValue: KEY,
        body: 'json',
      }),
    ).toThrow('https');
  });
});
