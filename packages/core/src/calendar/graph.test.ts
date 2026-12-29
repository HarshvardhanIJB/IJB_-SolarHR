import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseEnv } from '../env';
import { calendarSetup, calendarWriterFrom } from './config';
import { startFakeGraph, type FakeGraph } from './fake-graph';
import { CALENDAR_MARKER, createGraphCalendarWriter } from './graph';
import { CalendarError, type CalendarWriter, type PutInput } from './writer';

/* The Microsoft writer against a fake on this machine. All names and keys are invented. */

const MAILBOX = 'meera.demo@example.com';
const CONFIG = {
  tenantId: '11111111-2222-3333-4444-555555555555',
  clientId: 'client-id-demo-9f8e',
  clientSecret: 'client-secret-demo-do-not-show',
};
const EVENT = {
  title: 'Leave',
  allDay: true,
  start: '2026-07-06T00:00:00',
  end: '2026-07-07T00:00:00',
  timeZone: 'Asia/Kolkata',
  showAs: 'oof' as const,
};
const SENT = {
  subject: 'Leave',
  start: { dateTime: '2026-07-06T00:00:00', timeZone: 'Asia/Kolkata' },
  end: { dateTime: '2026-07-07T00:00:00', timeZone: 'Asia/Kolkata' },
  isAllDay: true,
  showAs: 'oof',
  isReminderOn: false,
  sensitivity: 'private',
};
const ITEM = '0e9d1a4c-6c1b-4a52-9b1e-1f4f5d6a7b8c';

const input = (more: Partial<PutInput> = {}): PutInput => ({
  mailbox: MAILBOX,
  itemId: ITEM,
  eventId: null,
  transactionId: `${ITEM}-0`,
  event: EVENT,
  mayExist: false,
  ...more,
});

let fake: FakeGraph;
let writer: CalendarWriter;

beforeAll(async () => {
  fake = await startFakeGraph({ mailboxes: [MAILBOX] });
});
afterAll(() => fake.stop());
beforeEach(async () => {
  await fake.reset();
  writer = createGraphCalendarWriter(CONFIG, { fetch: fake.fetch, timeoutMs: 2000 });
});

const failureOf = async (work: Promise<unknown>) => {
  const error = await work.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(CalendarError);
  return error as CalendarError;
};

describe('what is sent to Microsoft', () => {
  it('creates an entry with exactly these fields and its own mark, and signs in once', async () => {
    const { eventId } = await writer.put(input());
    await writer.put(input({ eventId, event: { ...EVENT, title: 'Leave (half day)' } }));
    const [token, create, update] = fake.requests;
    expect(token!.path).toBe(`/${CONFIG.tenantId}/oauth2/v2.0/token`);
    expect(Object.fromEntries(new URLSearchParams(token!.body))).toEqual({
      grant_type: 'client_credentials',
      client_id: CONFIG.clientId,
      client_secret: CONFIG.clientSecret,
      scope: 'https://graph.microsoft.com/.default',
    });
    expect(create).toMatchObject({
      method: 'POST',
      path: `/v1.0/users/${encodeURIComponent(MAILBOX)}/events`,
    });
    expect(JSON.parse(create!.body)).toEqual({
      ...SENT,
      transactionId: `${ITEM}-0`,
      singleValueExtendedProperties: [{ id: CALENDAR_MARKER, value: ITEM }],
    });
    expect(create!.headers['authorization']).toBe('Bearer fake-token-1');
    expect(create!.headers['prefer']).toBe('IdType="ImmutableId"');
    expect(update!.method).toBe('PATCH');
    expect(JSON.parse(update!.body)).toEqual({ ...SENT, subject: 'Leave (half day)' });
    expect(fake.requests).toHaveLength(3);
    expect(fake.events()).toHaveLength(1);
  });

  it('removes an entry, one already gone is done, and says when the mailbox is gone', async () => {
    const { eventId } = await writer.put(input());
    await writer.remove({ mailbox: MAILBOX, itemId: ITEM, eventId });
    expect(fake.events()).toEqual([]);
    await writer.remove({ mailbox: MAILBOX, itemId: ITEM, eventId });
    const gone = writer.remove({ mailbox: 'left.demo@example.com', itemId: ITEM, eventId });
    expect((await failureOf(gone)).kind).toBe('mailbox');
  });

  it('writes again an entry the person deleted, once', async () => {
    const { eventId } = await writer.put(input());
    fake.drop(eventId);
    const again = await writer.put(input({ eventId }));
    expect(again.eventId).not.toBe(eventId);
    expect(fake.events()).toHaveLength(1);
    expect(fake.events()[0]!.transactionId).not.toBe(`${ITEM}-0`);
  });

  it('takes out a replacement it was never told of', async () => {
    const { eventId } = await writer.put(input());
    fake.drop(eventId);
    fake.fail({ on: 'POST', status: 201, dropReply: true, times: 1 });
    await failureOf(writer.put(input({ eventId })));
    expect(fake.events()).toHaveLength(1);
    await writer.remove({ mailbox: MAILBOX, itemId: ITEM, eventId });
    expect(fake.events()).toEqual([]);
  });

  it.each(['same', 'conflict'] as const)(
    'makes one entry from a create whose reply was lost (a repeat answered "%s")',
    async (how) => {
      fake.answerDuplicatesWith(how);
      fake.fail({ on: 'POST', status: 201, dropReply: true, times: 1 });
      const lost = await failureOf(writer.put(input()));
      expect(lost).toMatchObject({ kind: 'temporary', maybeCreated: true });
      const { eventId } = await writer.put(input({ mayExist: true }));
      expect(fake.events()).toHaveLength(1);
      expect(fake.events()[0]!.id).toBe(eventId);
      // And if it had not looked first, the same transaction id still makes no second one.
      await writer.put(input());
      expect(fake.events()).toHaveLength(1);
    },
  );

  it('keeps the wait Microsoft asks for', async () => {
    fake.fail({ on: 'POST', status: 429, code: 'TooManyRequests', retryAfter: '120', times: 1 });
    expect(await failureOf(writer.put(input()))).toMatchObject({
      kind: 'throttled',
      retryAfterSeconds: 120,
      maybeCreated: false,
    });
    fake.fail({ on: 'POST', status: 503, retryAfter: '30', times: 1 });
    expect(await failureOf(writer.put(input()))).toMatchObject({
      kind: 'temporary',
      retryAfterSeconds: 30,
    });
  });

  it('tells a missing mailbox, a refused one, a refused sign-in and a bad entry apart', async () => {
    const missing = writer.put(input({ mailbox: 'nobody.demo@example.com' }));
    expect((await failureOf(missing)).kind).toBe('mailbox');
    fake.refused.add(MAILBOX);
    expect((await failureOf(writer.put(input()))).kind).toBe('denied');
    fake.refused.clear();
    fake.fail({ on: 'POST', status: 400, code: 'ErrorPropertyValidationFailure', times: 1 });
    expect((await failureOf(writer.put(input()))).kind).toBe('rejected');
    fake.fail({ on: 'graph', status: 401, times: 2 });
    expect((await failureOf(writer.put(input()))).kind).toBe('auth');
  });

  it('never puts the tenant, the client, the secret or Microsoft’s words in an error', async () => {
    const errors: CalendarError[] = [];
    fake.fail({ on: 'token', status: 401, times: 1 });
    errors.push(await failureOf(writer.put(input())));
    fake.fail({ on: 'POST', status: 500, times: 1 });
    errors.push(await failureOf(writer.put(input())));
    const unreachable = createGraphCalendarWriter(CONFIG, {
      fetch: () => Promise.reject(new TypeError(`fetch failed for ${CONFIG.tenantId}`)),
    });
    errors.push(await failureOf(unreachable.put(input())));
    expect(errors[0]!.message).toBe(
      'Sign-in was refused. Microsoft answered 401 invalid_client AADSTS7000215.',
    );
    for (const error of errors) {
      const all = `${error.message} ${error.stack} ${JSON.stringify(error)}`;
      for (const secret of [CONFIG.tenantId, CONFIG.clientId, CONFIG.clientSecret]) {
        expect(all).not.toContain(secret);
      }
      expect(all).not.toContain('fake description');
      expect(error.cause).toBeUndefined();
    }
  });

  it('never lets an address be anything but one part of the path', async () => {
    for (const mailbox of ['a/b@example.com', '..@example.com', 'x@example.com/../../me', 'x']) {
      expect((await failureOf(writer.put(input({ mailbox })))).kind, mailbox).toBe('mailbox');
    }
    expect(fake.requests).toEqual([]);
  });

  it('checks a mailbox by writing one entry and taking it out again', async () => {
    const event = { ...EVENT, title: 'SolarHR connection check' };
    expect(await writer.check({ mailbox: MAILBOX, itemId: ITEM, event })).toEqual({
      leftover: null,
    });
    expect(fake.graphCalls().map((c) => c.method)).toEqual(['POST', 'DELETE']);
    expect(fake.events()).toEqual([]);
    fake.fail({ on: 'DELETE', status: 500, times: 1 });
    const left = await writer.check({ mailbox: MAILBOX, itemId: ITEM, event });
    expect(left.leftover).toBe(fake.events()[0]!.id);
  });
});

describe('which writer a deployment has', () => {
  const real = {
    NODE_ENV: 'production',
    APP_URL: 'https://hr.example.com',
    DATABASE_URL: 'postgres://u:p@db.example.com/x',
    S3_ENDPOINT: 'https://s3.example.com',
    S3_REGION: 'r',
    S3_BUCKET: 'b',
    S3_ACCESS_KEY_ID: 'k',
    S3_SECRET_ACCESS_KEY: 's',
    S3_FORCE_PATH_STYLE: 'false',
    BETTER_AUTH_SECRET: 'x'.repeat(40),
    AUTH_ORG_SLUG: 'demo',
    FIELD_ENCRYPTION_KEYS: 'k1:tCS9NvKXLackOtyct/Ub87zatJyR6D/tda3YuWIF6U0=',
    BLIND_INDEX_KEY: 'PEN5ony641ZwOswHoeRTpLo1URARke0X7U/wue/LaFU=',
  };
  const keys = {
    MICROSOFT_TENANT_ID: CONFIG.tenantId,
    MICROSOFT_CLIENT_ID: CONFIG.clientId,
    MICROSOFT_CLIENT_SECRET: CONFIG.clientSecret,
  };
  const never: typeof fetch = () => {
    throw new Error('nothing may leave');
  };

  it('writes to Microsoft only on a site that is set up and is not a demo', async () => {
    expect(calendarSetup(parseEnv({ ...real, ...keys }))).toBe('ready');
    expect(calendarSetup(parseEnv(real))).toBe('not_set_up');
    expect(calendarWriterFrom(parseEnv(real))).toBeNull();
    const demo = parseEnv({ ...real, ...keys, DEMO_MODE: 'true' });
    expect(calendarSetup(demo)).toBe('demo');
    const writer = calendarWriterFrom(demo, { fetch: never })!;
    expect(writer.name).toBe('stand_in');
    await writer.put(input());
    await writer.check({ mailbox: MAILBOX, itemId: ITEM, event: EVENT });
    await writer.remove({ mailbox: MAILBOX, itemId: ITEM, eventId: null });
  });

  it('takes all three variables or none, and no address for a tenant', () => {
    expect(() => parseEnv({ ...real, MICROSOFT_TENANT_ID: CONFIG.tenantId })).toThrow(
      /MICROSOFT_CLIENT_ID/,
    );
    for (const tenant of ['a/b', 'https://example.com', '..', 'x?y']) {
      expect(() => parseEnv({ ...real, ...keys, MICROSOFT_TENANT_ID: tenant })).toThrow(
        /MICROSOFT_TENANT_ID/,
      );
    }
  });
});
