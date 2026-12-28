import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TLSSocket } from 'node:tls';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startReceiver, type Receiver } from '../testing';
import { publicNet, sendSigned, signBody, type WebhookNet } from './send';

const message = {
  url: 'https://hooks.receiver.example/in',
  secret: 'whsec_test-value-not-secret',
  body: '{"event":"automation.test"}',
  deliveryId: '00000000-0000-4000-8000-000000000001',
  event: 'automation.test',
  at: new Date('2027-01-04T09:00:00Z'),
};

describe('sending a webhook', () => {
  let receiver: Receiver;
  beforeAll(async () => {
    receiver = await startReceiver();
  });
  afterAll(() => receiver.close());
  beforeEach(() => {
    receiver.requests.length = 0;
    receiver.answer.status = 200;
    delete receiver.answer.location;
  });

  it('signs the time and the body with the endpoint’s secret', async () => {
    expect(await sendSigned(message, receiver.net)).toEqual({ ok: true, status: 200 });
    const [got] = receiver.requests;
    const timestamp = got!.headers['x-solarhr-timestamp'] as string;
    expect(timestamp).toBe(String(message.at.getTime() / 1000));
    expect(got!.body).toBe(message.body);
    expect(got!.headers['x-solarhr-signature']).toBe(
      signBody(message.secret, timestamp, message.body),
    );
    expect(got!.headers['x-solarhr-signature']).not.toBe(
      signBody('another', timestamp, message.body),
    );
  });

  it('never follows a redirect', async () => {
    receiver.answer.status = 302;
    receiver.answer.location = 'http://169.254.169.254/latest';
    expect(await sendSigned(message, receiver.net)).toEqual({
      ok: false,
      status: 302,
      error: 'redirect_refused',
    });
    expect(receiver.requests).toHaveLength(1);
  });

  it('reports an error answer', async () => {
    receiver.answer.status = 500;
    expect(await sendSigned(message, receiver.net)).toEqual({
      ok: false,
      status: 500,
      error: 'http_error',
    });
  });

  // The real refusal rules, with only the name lookup stood in for: DNS rebinding's case.
  it.each(['127.0.0.1', '10.0.0.8', '169.254.169.254', '::1'])(
    'refuses a name that resolves to %s, before connecting',
    async (address) => {
      const net: WebhookNet = {
        ...publicNet,
        resolve: async () => [{ address, family: address.includes(':') ? 6 : 4 }],
      };
      expect(await sendSigned(message, net)).toEqual({
        ok: false,
        status: null,
        error: 'address_refused',
      });
      expect(receiver.requests).toHaveLength(0);
    },
  );

  it('refuses a name when any one of its addresses is private', async () => {
    const net: WebhookNet = {
      ...publicNet,
      resolve: async () => [
        { address: '8.8.8.8', family: 4 },
        { address: '192.168.0.10', family: 4 },
      ],
    };
    expect(await sendSigned(message, net)).toMatchObject({ error: 'address_refused' });
  });

  it('refuses a private address typed into the link', async () => {
    expect(await sendSigned({ ...message, url: 'https://10.0.0.1/x' }, publicNet)).toMatchObject({
      error: 'address_refused',
    });
  });

  it('says when a name does not exist', async () => {
    const net: WebhookNet = { ...publicNet, resolve: async () => [] };
    expect(await sendSigned(message, net)).toMatchObject({ error: 'name_not_found' });
  });
});

/*
 * The protection's central claim, on the real path: the name is resolved once, the socket goes to
 * the address that was checked, and TLS and Host still speak the name. The only things added are
 * this receiver's certificate and port, and the permission to reach loopback.
 */
describe('sending over TLS through the real transport', () => {
  const host = 'hooks.receiver.example';
  const seen: { servername: unknown; host: string | undefined; from: string | undefined }[] = [];
  const resolved: string[] = [];
  let folder: string;
  let server: Server;
  let net: WebhookNet;
  let port: number;

  beforeAll(async () => {
    // Made now and thrown away: no key is kept in the repository.
    folder = mkdtempSync(join(tmpdir(), 'webhook-tls-'));
    const key = join(folder, 'key.pem');
    const cert = join(folder, 'cert.pem');
    execFileSync(
      'openssl',
      [
        ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1'],
        ...['-keyout', key, '-out', cert, '-subj', `/CN=${host}`],
        ...['-addext', `subjectAltName=DNS:${host}`],
      ],
      { stdio: 'ignore' },
    );
    const ca = readFileSync(cert);
    server = createServer({ key: readFileSync(key), cert: ca }, (request, response) => {
      seen.push({
        servername: (request.socket as TLSSocket).servername,
        host: request.headers.host,
        from: request.socket.remoteAddress,
      });
      response.writeHead(204);
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
    net = {
      resolve: async (name) => {
        resolved.push(name);
        return [{ address: '127.0.0.1', family: 4 }];
      },
      refused: (address) => address !== '127.0.0.1' && publicNet.refused(address),
      request: (url, options, onResponse) =>
        publicNet.request(url, { ...options, ca, port } as typeof options, onResponse),
    };
  }, 60_000);

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(folder, { recursive: true, force: true });
  });

  it('connects to the checked address and speaks the name', async () => {
    expect(await sendSigned({ ...message, url: `https://${host}/in` }, net)).toEqual({
      ok: true,
      status: 204,
    });
    // The name does not exist in DNS: only the address this lookup gave can have been reached.
    expect(resolved).toEqual([host]);
    expect(seen).toEqual([{ servername: host, host: `${host}:${port}`, from: '127.0.0.1' }]);
  });

  it('refuses a certificate made for another name', async () => {
    const before = seen.length;
    expect(
      await sendSigned({ ...message, url: 'https://other.receiver.example/in' }, net),
    ).toMatchObject({ ok: false, error: 'connection_failed' });
    expect(seen).toHaveLength(before);
  });
});
