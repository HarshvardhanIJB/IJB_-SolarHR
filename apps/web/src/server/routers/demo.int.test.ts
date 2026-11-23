import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { getEnv, resetEnvCache } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  grantDemoPermissions,
  markDemoDatabaseForTest,
  prepareDemoOrg,
} from '@solarhr/module-demo/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';
import { GET as exportSuggestions } from '../../app/api/demo/suggestions/export/route';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

/** The demo switch over tRPC: with it off nothing of the suggestion box is reachable. */
describe.skipIf(!gate.available)(
  'demo suggestions over tRPC (database)',
  { timeout: 30_000 },
  () => {
    let t: SeededTestDatabase;
    const saved = process.env['DEMO_MODE'];
    const setDemo = (value: 'true' | 'false') => {
      process.env['DEMO_MODE'] = value;
      resetEnvCache();
    };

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
          twoFactorEnabled: false,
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

    beforeAll(async () => {
      t = await createSeededTestDatabase();
      await markDemoDatabaseForTest(t.client.db);
      await grantDemoPermissions(t.client.db, t.orgId);
      await prepareDemoOrg(t.client.db, t.orgId);
    }, 120_000);
    afterAll(async () => {
      process.env['DEMO_MODE'] = saved ?? 'false';
      resetEnvCache();
      await t?.drop();
    });

    it('with demo mode off, every suggestion procedure is not found, whoever asks', async () => {
      setDemo('false');
      for (const key of ['admin', 'hradmin', 'employee', 'candidate']) {
        const caller = as(key);
        expect(
          await code(caller.demo.suggestions.create({ pagePath: '/staff', text: 'hello' })),
        ).toBe('NOT_FOUND');
        expect(await code(caller.demo.suggestions.list({}))).toBe('NOT_FOUND');
        expect(await code(caller.demo.suggestions.pages())).toBe('NOT_FOUND');
      }
      expect(
        await code(
          createCaller(contextFor(null)).demo.suggestions.create({ pagePath: '/', text: 'x' }),
        ),
      ).toBe('UNAUTHORIZED');
    });

    it('with demo mode off the switch reads false and the export is not available', async () => {
      setDemo('false');
      // The banner, the panel and the suggest button render only when this is true.
      expect(getEnv().DEMO_MODE).toBe(false);
      // The export route builds its own context from cookies; without a session it is 401, and a
      // signed-in admin on a non-demo deployment would meet the service's not-found (404).
      const response = await exportSuggestions(
        new Request('http://localhost/api/demo/suggestions/export'),
      );
      expect([401, 404]).toContain(response.status);
    });

    it('with demo mode on: anyone signed in suggests, only admins read, and signed-out callers cannot', async () => {
      setDemo('true');
      expect(getEnv().DEMO_MODE).toBe(true);
      expect(
        await code(
          as('employee').demo.suggestions.create({
            pagePath: '/staff/leave',
            text: 'More colour, please',
          }),
        ),
      ).toBe('OK');
      expect(
        await code(
          as('candidate').demo.suggestions.create({ pagePath: '/candidate', text: 'Clear steps' }),
        ),
      ).toBe('OK');
      expect(
        await code(
          createCaller(contextFor(null)).demo.suggestions.create({ pagePath: '/', text: 'x' }),
        ),
      ).toBe('UNAUTHORIZED');
      expect(await code(as('employee').demo.suggestions.list({}))).toBe('FORBIDDEN');
      expect(await code(as('candidate').demo.suggestions.pages())).toBe('FORBIDDEN');
      const rows = await as('hradmin').demo.suggestions.list({ pagePath: '/staff/leave' });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ text: 'More colour, please', pagePath: '/staff/leave' });
      expect(await code(as('hrexec').demo.suggestions.markNoted({ id: rows[0]!.id }))).toBe(
        'FORBIDDEN',
      );
      const done = await as('hradmin').demo.suggestions.markNoted({ id: rows[0]!.id });
      expect(done.notedAt).not.toBeNull();
    });

    it('refuses empty and oversized text and off-site addresses with a translation key', async () => {
      setDemo('true');
      const failing = async (input: { pagePath: string; text: string }) => {
        try {
          await as('employee').demo.suggestions.create(input);
        } catch (error) {
          return error instanceof TRPCError ? `${error.code}:${error.message}` : String(error);
        }
        return 'OK';
      };
      expect(await failing({ pagePath: '/staff', text: ' ' })).toBe(
        'BAD_REQUEST:errors.demo.suggestion.empty',
      );
      expect(await failing({ pagePath: '/staff', text: 'x'.repeat(2001) })).toBe(
        'BAD_REQUEST:errors.demo.suggestion.tooLong',
      );
      expect(await failing({ pagePath: 'http://evil.example', text: 'hi' })).toBe(
        'BAD_REQUEST:errors.demo.suggestion.badPage',
      );
    });
  },
);
