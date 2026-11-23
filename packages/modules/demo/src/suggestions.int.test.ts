import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from '@solarhr/db/orm';
import { auditLog, demoSuggestions, orgs } from '@solarhr/db';
import {
  AccessDeniedError,
  NotFoundError,
  resetEnvCache,
  ValidationError,
  withScope,
  type ScopedSession,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  createSuggestion,
  exportSuggestionsCsv,
  listSuggestionPages,
  listSuggestions,
  markSuggestionNoted,
} from './suggestions';
import { roleDisplayName } from './labels';
import { grantDemoPermissions, prepareDemoOrg } from './release';
import { markDemoDatabaseForTest } from './testing';

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('demo suggestions (database)', () => {
  let t: SeededTestDatabase;
  const as = async <R>(key: string, work: (s: ScopedSession) => Promise<R>) =>
    withScope(t.client.db, await t.actor(key), work);
  const savedDemo = process.env['DEMO_MODE'];

  const setDemo = (value: 'true' | 'false' | undefined) => {
    if (value === undefined) delete process.env['DEMO_MODE'];
    else process.env['DEMO_MODE'] = value;
    resetEnvCache();
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    setDemo('true');
    await markDemoDatabaseForTest(t.client.db);
    await grantDemoPermissions(t.client.db, t.orgId);
  });
  afterAll(async () => {
    setDemo(savedDemo as 'true' | 'false' | undefined);
    await t?.drop();
  });

  it('records the page, the viewer’s role and the time on the server, for any signed-in person', async () => {
    const before = Date.now();
    const { id } = await as('employee', (s) =>
      createSuggestion(s, {
        pagePath: '/staff/leave?tab=requests#top',
        text: '  The button is hard to find.  ',
      }),
    );
    const [row] = await t.client.db
      .select()
      .from(demoSuggestions)
      .where(sql`id = ${id}`);
    expect(row).toMatchObject({
      orgId: t.orgId,
      pagePath: '/staff/leave?tab=requests',
      body: 'The button is hard to find.',
      createdBy: t.userId('employee'),
    });
    expect(row!.createdAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(row!.createdAt.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    expect(row!.roleKey).toBeTruthy();

    const candidate = await as('candidate', (s) =>
      createSuggestion(s, { pagePath: '/candidate', text: 'Nice and clear.' }),
    );
    const [crow] = await t.client.db
      .select()
      .from(demoSuggestions)
      .where(sql`id = ${candidate.id}`);
    expect(crow!.roleKey).toBe('candidate');
    const audit = await t.client.db
      .select()
      .from(auditLog)
      .where(sql`${auditLog.entityId} = ${id}`);
    expect(audit.map((a) => a.action)).toContain('demo.suggestion.create');
  });

  it('rejects empty, oversized and off-site input', async () => {
    const attempt = (pagePath: string, text: string) =>
      as('employee', (s) => createSuggestion(s, { pagePath, text }));
    await expect(attempt('/staff', '   ')).rejects.toBeInstanceOf(ValidationError);
    await expect(attempt('/staff', 'x'.repeat(2001))).rejects.toBeInstanceOf(ValidationError);
    await expect(attempt('https://evil.example/', 'hi')).rejects.toBeInstanceOf(ValidationError);
    await expect(attempt('//evil.example/', 'hi')).rejects.toBeInstanceOf(ValidationError);
    await expect(attempt('staff', 'hi')).rejects.toBeInstanceOf(ValidationError);
  });

  it('only admins read, and only people with the manage permission mark one as noted', async () => {
    for (const key of ['employee', 'candidate', 'hrexec', 'payroll', 'manager', 'director']) {
      await expect(as(key, (s) => listSuggestions(s))).rejects.toBeInstanceOf(AccessDeniedError);
      await expect(as(key, (s) => exportSuggestionsCsv(s))).rejects.toBeInstanceOf(
        AccessDeniedError,
      );
    }
    for (const key of ['hradmin', 'admin']) {
      expect((await as(key, (s) => listSuggestions(s))).length).toBeGreaterThanOrEqual(2);
    }
    const [first] = await as('hradmin', (s) => listSuggestions(s));
    await expect(as('hrexec', (s) => markSuggestionNoted(s, first!.id))).rejects.toBeInstanceOf(
      AccessDeniedError,
    );
    const noted = await as('hradmin', (s) => markSuggestionNoted(s, first!.id));
    expect(noted.notedAt).toBeInstanceOf(Date);
    expect(noted.notedBy).toBe(t.userId('hradmin'));
    // Marking again changes nothing.
    const again = await as('hradmin', (s) => markSuggestionNoted(s, first!.id));
    expect(again.notedAt?.getTime()).toBe(noted.notedAt?.getTime());
  });

  it('lists newest first and filters by page and by status', async () => {
    await as('manager', (s) =>
      createSuggestion(s, { pagePath: '/staff/people', text: 'People list: add filters' }),
    );
    await as('payroll', (s) =>
      createSuggestion(s, { pagePath: '/staff/people', text: 'People list: slow' }),
    );
    const all = await as('hradmin', (s) => listSuggestions(s));
    const times = all.map((row) => row.createdAt.getTime());
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    const onPeople = await as('hradmin', (s) => listSuggestions(s, { pagePath: '/staff/people' }));
    expect(onPeople.map((r) => r.body).sort()).toEqual([
      'People list: add filters',
      'People list: slow',
    ]);
    const fresh = await as('hradmin', (s) => listSuggestions(s, { status: 'new' }));
    const done = await as('hradmin', (s) => listSuggestions(s, { status: 'noted' }));
    expect(fresh.every((r) => !r.notedAt)).toBe(true);
    expect(done.every((r) => r.notedAt)).toBe(true);
    expect(fresh.length + done.length).toBe(all.length);
    const pages = await as('hradmin', (s) => listSuggestionPages(s));
    expect(pages[0]).toEqual({ pagePath: '/staff/people', count: 2 });
  });

  it('stays inside the organisation: another org’s suggestions are invisible and untouchable', async () => {
    const otherOrg = '00000000-0000-4000-8000-0000000000aa';
    await t.client.db
      .insert(orgs)
      .values({ id: otherOrg, slug: 'other', name: 'Other org', timezone: 'Asia/Kolkata' });
    const [foreign] = await t.client.db
      .insert(demoSuggestions)
      .values({
        orgId: otherOrg,
        pagePath: '/staff/secret',
        roleKey: 'hr_admin',
        body: 'Foreign suggestion',
      })
      .returning({ id: demoSuggestions.id });
    const seen = await as('admin', (s) => listSuggestions(s));
    expect(seen.some((r) => r.body === 'Foreign suggestion')).toBe(false);
    // Even raw SQL inside the scoped transaction cannot see it (row-level security).
    const raw = await as('admin', (s) => s.tx.select().from(demoSuggestions));
    expect(raw.some((r) => r.orgId === otherOrg)).toBe(false);
    await expect(as('admin', (s) => markSuggestionNoted(s, foreign!.id))).rejects.toBeInstanceOf(
      NotFoundError,
    );
    const csv = await as('admin', (s) => exportSuggestionsCsv(s));
    expect(csv).not.toContain('Foreign suggestion');
  });

  it('exports every suggestion as safe CSV, with the same filter as the list', async () => {
    await as('director', (s) =>
      createSuggestion(s, {
        pagePath: '/staff/offers',
        text: '=HYPERLINK("http://x","click"), with "quotes"\nand a line',
      }),
    );
    const csv = await as('hradmin', (s) => exportSuggestionsCsv(s));
    expect(csv.startsWith('﻿"When (UTC)","Page","Role","Suggestion","Noted"')).toBe(true);
    // A formula is made into text, quotes are doubled, the line break stays inside its cell.
    // The role column shows display names, never the stored key.
    expect(csv).toContain('"Director"');
    expect(csv).not.toMatch(/"(hr_admin|hiring_manager|hr_executive)"/);
    expect(csv).toContain(`"'=HYPERLINK(""http://x"",""click""), with ""quotes""\nand a line"`);
    const only = await as('hradmin', (s) => exportSuggestionsCsv(s, { pagePath: '/staff/offers' }));
    expect(only.trim().split('\r\n')).toHaveLength(2);
    expect(only).not.toContain('/staff/people');
  });

  it('spells every role out, and a key it does not know, never raw', () => {
    expect(roleDisplayName('hr_admin')).toBe('HR admin');
    expect(roleDisplayName('hiring_manager')).toBe('Manager');
    expect(roleDisplayName('site_supervisor')).toBe('Site supervisor');
    expect(roleDisplayName('unknown')).toBe('Unknown');
  });

  it('is entirely unavailable when demo mode is off', async () => {
    setDemo('false');
    try {
      await expect(
        as('employee', (s) => createSuggestion(s, { pagePath: '/staff', text: 'hi' })),
      ).rejects.toBeInstanceOf(NotFoundError);
      await expect(as('hradmin', (s) => listSuggestions(s))).rejects.toBeInstanceOf(NotFoundError);
      await expect(as('hradmin', (s) => exportSuggestionsCsv(s))).rejects.toBeInstanceOf(
        NotFoundError,
      );
    } finally {
      setDemo('true');
    }
  });

  it('prepares the demo organisation: no second factor for staff, grants are idempotent', async () => {
    expect(await grantDemoPermissions(t.client.db, t.orgId)).toBe(0);
    await prepareDemoOrg(t.client.db, t.orgId);
    const [org] = await t.client.db
      .select({ mfa: orgs.requireStaffMfa })
      .from(orgs)
      .where(sql`id = ${t.orgId}`);
    expect(org?.mfa).toBe(false);
  });
});
