import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DeliveryError, OutgoingMessage } from './channels';
import { createGatewaySender, gatewayBody } from './gateway';

/* A local HTTPS fake with a certificate made for this run: no real gateway is ever called. */

const KEY = 'invented-gateway-key-77';
const PHONE = '+919000000999';

let folder: string;
let server: Server;
let url: string;
let ca: string;
let answer: { status: number; body: string };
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
      response.writeHead(answer.status, { 'content-type': 'application/json' });
      response.end(answer.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `https://127.0.0.1:${(server.address() as AddressInfo).port}/send?apikey=${KEY}`;
}, 60_000);

afterAll(async () => {
  await new Promise((resolve) => server?.close(resolve));
  if (folder) rmSync(folder, { recursive: true, force: true });
});

beforeEach(() => {
  seen = [];
  answer = { status: 200, body: '{"id":"msg-42"}' };
});

const sender = (trust = true) =>
  createGatewaySender(
    'sms',
    { url, authHeader: 'authkey', authValue: KEY, body: 'json' },
    trust ? { ca } : {},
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
    expect(JSON.parse(seen[0]!.body)).toEqual({
      to: PHONE,
      templateId: '1107000000000000001',
      variables: ['Asha', 'Monday'],
      message: 'Interview: tomorrow',
    });
  });

  it('writes the other two body shapes', () => {
    const form = new URLSearchParams(gatewayBody('form', message).body);
    expect(Object.fromEntries(form)).toMatchObject({
      to: PHONE,
      template_id: '1107000000000000001',
      var1: 'Asha',
      var2: 'Monday',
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
    [400, true],
    [422, true],
    [401, false],
    [429, false],
    [500, false],
    [503, false],
    [302, false],
  ])('reads status %s as a failure (permanent: %s)', async (status, permanent) => {
    answer = { status, body: `{"error":"bad number ${PHONE}"}` };
    const error = await failureOf(sender().send(message));
    expect(error.permanent).toBe(permanent);
    clean(error);
  });

  it.each([
    '{"type":"error"}',
    '{"Status":"Error"}',
    '{"success":false}',
    '{"success":"false"}',
    '{"status":false}',
    '{"status":"failed"}',
    '{"return":false}',
    '{"errors":[{"code":1}]}',
    'ERROR: invalid template',
  ])('does not count %s with status 200 as sent', async (body) => {
    answer = { status: 200, body };
    clean(await failureOf(sender().send(message)));
  });

  it.each(['{"success":true,"errors":[]}', '{"status":"success","error":null}', 'OK 12345', ''])(
    'counts %j with status 200 as sent',
    async (body) => {
      answer = { status: 200, body };
      await expect(sender().send(message)).resolves.toBeDefined();
    },
  );

  it('refuses a certificate it cannot verify, whatever the process is told', async () => {
    const before = process.env['NODE_TLS_REJECT_UNAUTHORIZED'];
    process.env['NODE_TLS_REJECT_UNAUTHORIZED'] = '0';
    try {
      const error = await failureOf(sender(false).send(message));
      expect(error.permanent).toBe(false);
      expect(seen).toHaveLength(0);
      clean(error);
    } finally {
      if (before === undefined) delete process.env['NODE_TLS_REJECT_UNAUTHORIZED'];
      else process.env['NODE_TLS_REJECT_UNAUTHORIZED'] = before;
    }
  });

  it('keeps a key that cannot be a header out of the error', async () => {
    const broken = createGatewaySender(
      'sms',
      { url, authHeader: 'authkey', authValue: `${KEY}\r\nx: 1`, body: 'json' },
      { ca },
    );
    clean(await failureOf(broken.send(message)));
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
