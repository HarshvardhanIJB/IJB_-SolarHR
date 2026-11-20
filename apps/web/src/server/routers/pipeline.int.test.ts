import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { seedRecruitmentForTest } from '@solarhr/module-recruitment/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'pipeline.board.get': (c) => c.pipeline.board.get({ openingId: ID }),
  'pipeline.board.move': (c) => c.pipeline.board.move({ applicationId: ID, toKind: 'screening' }),
  'pipeline.bulk.move': (c) => c.pipeline.bulk.move({ applicationIds: [ID], toKind: 'screening' }),
  'pipeline.bulk.tag': (c) => c.pipeline.bulk.tag({ applicationIds: [ID], add: [ID] }),
  'pipeline.bulk.message': (c) => c.pipeline.bulk.message({ applicationIds: [ID], templateId: ID }),
  'pipeline.bulk.export': (c) => c.pipeline.bulk.export({}),
  'pipeline.settings.templates.list': (c) => c.pipeline.settings.templates.list(),
  'pipeline.settings.templates.save': (c) =>
    c.pipeline.settings.templates.save({
      id: null,
      template: { name: 'Nope', stages: [{ key: 'new', name: 'New', kind: 'new' }] } as never,
    }),
  'pipeline.settings.templates.setActive': (c) =>
    c.pipeline.settings.templates.setActive({ id: ID, active: false }),
  'pipeline.settings.reasons.list': (c) => c.pipeline.settings.reasons.list(),
  'pipeline.settings.reasons.save': (c) =>
    c.pipeline.settings.reasons.save({ id: null, reason: { name: 'Nope' } }),
  'pipeline.settings.reasons.setActive': (c) =>
    c.pipeline.settings.reasons.setActive({ id: ID, active: false }),
  'pipeline.settings.tags.list': (c) => c.pipeline.settings.tags.list(),
  'pipeline.settings.tags.save': (c) =>
    c.pipeline.settings.tags.save({ id: null, tag: { name: 'Nope' } }),
  'pipeline.settings.tags.setActive': (c) =>
    c.pipeline.settings.tags.setActive({ id: ID, active: false }),
  'pipeline.settings.statusMap.get': (c) => c.pipeline.settings.statusMap.get(),
  'pipeline.settings.statusMap.set': (c) =>
    c.pipeline.settings.statusMap.set({ rejected: 'inReview' }),
  'pipeline.settings.messageTemplates.list': (c) => c.pipeline.settings.messageTemplates.list(),
  'pipeline.settings.messageTemplates.save': (c) =>
    c.pipeline.settings.messageTemplates.save({
      id: null,
      template: { name: 'Nope', channel: 'sms', purpose: 'general', body: 'Hi' },
    }),
  'pipeline.settings.messageTemplates.setActive': (c) =>
    c.pipeline.settings.messageTemplates.setActive({ id: ID, active: false }),
  'pipeline.settings.organisation.get': (c) => c.pipeline.settings.organisation.get(),
  'pipeline.settings.organisation.update': (c) =>
    c.pipeline.settings.organisation.update({ extractionEnabled: true }),
  'pipeline.candidates.list': (c) => c.pipeline.candidates.list(),
  'pipeline.candidates.get': (c) => c.pipeline.candidates.get({ id: ID }),
  'pipeline.candidates.timeline': (c) => c.pipeline.candidates.timeline({ id: ID }),
  'pipeline.candidates.mentionable': (c) => c.pipeline.candidates.mentionable({ id: ID }),
  'pipeline.candidates.addNote': (c) =>
    c.pipeline.candidates.addNote({ candidateId: ID, body: 'x' }),
  'pipeline.candidates.setTags': (c) => c.pipeline.candidates.setTags({ id: ID, tagIds: [] }),
  'pipeline.candidates.updateProfile': (c) =>
    c.pipeline.candidates.updateProfile({ id: ID, patch: { location: 'X' } }),
  'pipeline.candidates.withdrawConsent': (c) => c.pipeline.candidates.withdrawConsent({ id: ID }),
  'pipeline.candidates.duplicates.list': (c) => c.pipeline.candidates.duplicates.list(),
  'pipeline.candidates.duplicates.merge': (c) =>
    c.pipeline.candidates.duplicates.merge({
      intoId: ID,
      fromId: '00000000-0000-4000-8000-000000000002',
    }),
  'pipeline.candidates.duplicates.dismiss': (c) =>
    c.pipeline.candidates.duplicates.dismiss({ id: ID }),
  'pipeline.extraction.get': (c) => c.pipeline.extraction.get({ applicationId: ID }),
  'pipeline.extraction.request': (c) => c.pipeline.extraction.request({ applicationId: ID }),
  'pipeline.extraction.decide': (c) =>
    c.pipeline.extraction.decide({
      extractionId: ID,
      decisions: [{ key: 'skills', decision: 'accepted' }],
    }),
  'pipeline.messages.preview': (c) =>
    c.pipeline.messages.preview({ applicationId: ID, templateId: ID }),
  'pipeline.messages.send': (c) => c.pipeline.messages.send({ applicationId: ID, templateId: ID }),
  'pipeline.pool.search': (c) => c.pipeline.pool.search(),
  'pipeline.pool.views.list': (c) => c.pipeline.pool.views.list(),
  'pipeline.pool.views.save': (c) =>
    c.pipeline.pool.views.save({ name: 'Nope', filters: {} } as never),
  'pipeline.pool.views.delete': (c) => c.pipeline.pool.views.delete({ id: ID }),
  'pipeline.pool.invite': (c) =>
    c.pipeline.pool.invite({ candidateIds: [ID], openingId: ID, templateId: ID }),
  'pipeline.mine': (c) => c.pipeline.mine(),
};

describe.skipIf(!gate.available)('pipeline router permissions (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedRecruitmentForTest(t);
  }, 120_000);
  afterAll(() => t?.drop());

  const contextFor = (session: SessionUser | null): Context => ({
    pingDb: () => t.client.ping(),
    getDb: () => t.client.db,
    getSessionUser: async () => session,
    request: { requestId: 'test-request', ipAddress: '10.1.1.1' },
  });
  const as = (key: string) =>
    createCaller(
      contextFor({
        userId: t.userId(key),
        orgId: t.orgId,
        userType: key === 'candidate' ? 'candidate' : 'staff',
        twoFactorEnabled: true,
      }),
    );
  const code = async (promise: Promise<unknown>) => {
    try {
      await promise;
      return 'OK';
    } catch (error) {
      return error instanceof TRPCError ? error.code : String(error);
    }
  };
  const paths = () =>
    Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('pipeline.'));

  it('has a permission case for every procedure', () => {
    expect(paths().sort()).toEqual(Object.keys(calls).sort());
  });

  it('refuses signed-out callers on every procedure', async () => {
    const signedOut = createCaller(contextFor(null));
    for (const path of paths()) {
      expect(await code(calls[path]!(signedOut)), path).toBe('UNAUTHORIZED');
    }
  });

  it('refuses staff without recruitment permissions on every procedure (forbidden or not found, never data)', async () => {
    for (const who of ['interviewer', 'employee', 'payroll']) {
      const caller = as(who);
      for (const path of paths()) {
        const result = await code(calls[path]!(caller));
        expect(['FORBIDDEN', 'NOT_FOUND'], `${who} ${path}: ${result}`).toContain(result);
      }
    }
  });

  it('refuses candidates everywhere except their own status list', async () => {
    const candidate = as('candidate');
    for (const path of paths().filter((p) => p !== 'pipeline.mine')) {
      expect(['FORBIDDEN', 'NOT_FOUND'], path).toContain(await code(calls[path]!(candidate)));
    }
    expect(await candidate.pipeline.mine()).toEqual([]);
    expect(await code(as('hradmin').pipeline.mine())).toBe('FORBIDDEN');
  });

  it('lets HR use the screens’ read procedures', async () => {
    const hr = as('hradmin');
    expect((await hr.pipeline.settings.reasons.list()).length).toBeGreaterThan(0);
    expect((await hr.pipeline.settings.templates.list()).templates.length).toBeGreaterThan(0);
    expect((await hr.pipeline.settings.organisation.get()).extractionEnabled).toBe(false);
    expect((await hr.pipeline.candidates.list()).items).toEqual([]);
    expect((await hr.pipeline.pool.search()).items).toEqual([]);
  });
});
