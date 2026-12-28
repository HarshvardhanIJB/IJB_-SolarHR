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
