import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { auditLog, calendarFeeds, type Database } from '@solarhr/db';
import { withScope, type ScopedSession } from '../access/scope';
import { AccessDeniedError } from '../errors';
import { createSeededTestDatabase, databaseTestGate, type SeededTestDatabase } from '../testing';
import {
  calendarAddressesOffered,
  calendarFeedStatus,
  findCalendarFeed,
  hashCalendarToken,
  issueCalendarFeed,
  setCalendarAddressesOffered,
  turnOffCalendarFeed,
} from './calendar-feed';

const gate = await databaseTestGate();

/*
 * The company's switch for personal calendar addresses: off by default, an address that opens
 * without sign-in exists only while it is on, and turning it off ends every one.
 */
describe.skipIf(!gate.available)('calendar addresses switch (database)', () => {
  let t: SeededTestDatabase;
  let db: Database;
  const as = async <R>(key: string, work: (s: ScopedSession) => Promise<R>) =>
    withScope(db, await t.actor(key), work);
  const set = (offered: boolean) => as('admin', (s) => setCalendarAddressesOffered(s, offered));
  const offered = () => as('admin', (s) => calendarAddressesOffered(s));
  const find = (token: string) => findCalendarFeed(db, token);
  const notOffered = { code: 'errors.calendar.notOffered' };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    db = t.client.db;
  });
  afterAll(() => t?.drop());

  it('is off for a company that never touched it: nothing can be made, read or opened', async () => {
    expect(await offered()).toBe(false);
    await expect(as('hrexec', (s) => issueCalendarFeed(s))).rejects.toMatchObject(notOffered);
    await expect(as('hrexec', (s) => calendarFeedStatus(s))).rejects.toMatchObject(notOffered);
    await expect(as('hrexec', (s) => turnOffCalendarFeed(s))).rejects.toMatchObject(notOffered);
    // Even an address that somehow exists does not open.
    const token = 'd'.repeat(43);
    await db.insert(calendarFeeds).values({
      orgId: t.orgId,
      userId: t.userId('director'),
      tokenHash: hashCalendarToken(token),
      issuedAt: new Date(),
    });
    expect(await find(token)).toBeNull();
    await db.delete(calendarFeeds);
  });

  it('is changed only by someone who may change organisation settings', async () => {
    for (const who of ['hradmin', 'hrexec', 'manager', 'employee']) {
      await expect(
        as(who, (s) => setCalendarAddressesOffered(s, true)),
        who,
      ).rejects.toThrow(AccessDeniedError);
    }
    expect(await offered()).toBe(false);
  });

  it('ends every live address when turned off, and brings none back when turned on', async () => {
    await set(true);
    const first = (await as('hrexec', (s) => issueCalendarFeed(s))).token;
    const second = (await as('director', (s) => issueCalendarFeed(s))).token;
    expect(await find(first)).not.toBeNull();

    await set(false);
    expect(await find(first)).toBeNull();
    expect(await find(second)).toBeNull();
    const rows = await db.select().from(calendarFeeds);
    expect(rows.map((row) => row.endedBy)).toEqual(['switched_off', 'switched_off']);

    await set(true);
    expect(await find(first)).toBeNull();
    expect(await find(second)).toBeNull();
    expect(await as('hrexec', (s) => calendarFeedStatus(s))).toMatchObject({
      issuedAt: null,
      ended: { by: 'switched_off' },
    });
    const again = (await as('hrexec', (s) => issueCalendarFeed(s))).token;
    expect(await find(again)).not.toBeNull();
  });

  it('records who changed it and each address it ended', async () => {
    const switched = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'calendar.addresses.offered'));
    expect(switched.map((entry) => [entry.actorUserId, entry.after])).toEqual([
      [t.userId('admin'), { offered: true }],
      [t.userId('admin'), { offered: false }],
      [t.userId('admin'), { offered: true }],
    ]);
    const ended = await db
      .select()
      .from(auditLog)
      .where(
        and(eq(auditLog.action, 'calendar.feed.off'), eq(auditLog.actorUserId, t.userId('admin'))),
      );
    expect(ended.map((entry) => entry.entityId).sort()).toEqual(
      [t.userId('director'), t.userId('hrexec')].sort(),
    );
  });
});
