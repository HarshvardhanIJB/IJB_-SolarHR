import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { eq } from '@solarhr/db/orm';
import { legalEntities, orgs } from '@solarhr/db';
import { boxedExample } from '@solarhr/module-payroll-outputs/pure';
import { seedPayrollOutputs } from '@solarhr/module-payroll-outputs/seed';
import { POST } from '../../app/api/trpc/[trpc]/route';
import { UNCACHED_PROCEDURES } from '../no-store';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

/** A 1 by 1 PNG. */
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/** Every procedure of the layout and logo screens, for people with and without the permission. */
describe.skipIf(!gate.available)('pay document procedures (database)', { timeout: 60_000 }, () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedPayrollOutputs(t.client.db, t.orgId);
  }, 180_000);
  afterAll(() => t?.drop());

  const contextFor = (session: SessionUser): Context => ({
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
        userType: 'staff',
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
  const entityId = () => t.id('entity:DHE');
  const where = () => ({ document: 'payslip' as const, legalEntityId: null });
  const proposal = () => ({
    ...where(),
    effectiveFrom: '2026-04-01',
    layout: { ...boxedExample(), fullIdentifiers: ['pan'] } as Record<string, unknown>,
  });

  it('refuses every procedure to someone without the permission', async () => {
    const employee = as('employee').payDocuments;
    const calls = [
      () => employee.setup(),
      () => employee.versions(where()),
      () => employee.current(where()),
      () => employee.pending(),
      () => employee.preview({ ...where(), layout: proposal().layout }),
      () => employee.propose(proposal()),
      () => employee.branding.get({ entityId: entityId() }),
      () => employee.branding.propose({ entityId: entityId(), logo: null }),
    ];
    // Each is made only when it is awaited, so no refusal is left unheard.
    for (const call of calls) expect(await code(call())).toBe('FORBIDDEN');
    // Payroll sets layouts, not the company's pictures.
    expect(await code(as('payroll').payDocuments.branding.get({ entityId: entityId() }))).toBe(
      'FORBIDDEN',
    );
    // An HR executive sees neither.
    expect(await code(as('hrexec').payDocuments.propose(proposal()))).toBe('FORBIDDEN');
  });

  it('proposes a layout, previews it, and applies it only once a second person approves', async () => {
    const payroll = as('payroll').payDocuments;
    const setup = await payroll.setup();
    expect(setup.canProposeForAll).toBe(true);
    expect(setup.sourced).toEqual({ gratuityProvision: false, insuranceCost: false });
    const preview = await payroll.preview({ ...where(), layout: proposal().layout });
    expect(preview.html).toContain('Staff details');
    for (const document of ['register', 'settlement'] as const) {
      const current = await payroll.current({ document, legalEntityId: null });
      expect(current.id).toBeNull();
      expect(
        (await payroll.preview({ document, legalEntityId: null, layout: current.layout })).html,
      ).toContain('<body>');
    }

    await payroll.propose(proposal());
    expect((await payroll.current(where())).id).toBeNull();
    const [waiting] = await payroll.pending();
    expect(waiting).toMatchObject({ document: 'payslip', status: 'pending' });
    expect(await code(payroll.propose(proposal()))).toBe('CONFLICT');
    // The maker cannot approve their own change.
    expect(
      await code(as('payroll').approvals.request.approve({ id: waiting!.approvalRequestId! })),
    ).not.toBe('OK');
    await as('hradmin').approvals.request.approve({ id: waiting!.approvalRequestId! });
    const current = await payroll.current(where());
    expect(current.id).toBe(waiting!.id);
    expect(current.layout).toMatchObject({ design: 'boxed', fullIdentifiers: ['pan'] });
    expect(await payroll.pending()).toEqual([]);
    expect((await payroll.versions(where()))[0]).toMatchObject({ status: 'approved' });
  });

  it('refuses a layout that is not one', async () => {
    expect(
      await code(
        as('payroll').payDocuments.propose({
          ...proposal(),
          document: 'register',
          layout: { document: 'register', design: 'columns' },
        }),
      ),
    ).toBe('BAD_REQUEST');
  });

  it('puts a logo on the entity only once a second person approves it', async () => {
    const hr = as('hradmin').payDocuments;
    const logo = { fileName: 'logo.png', mediaType: 'image/png' as const, contentBase64: PNG };
    // A file that only says it is a picture is refused.
    expect(
      await code(
        hr.branding.propose({
          entityId: entityId(),
          logo: { ...logo, contentBase64: Buffer.from('not a picture').toString('base64') },
        }),
      ),
    ).toBe('BAD_REQUEST');
    const { approvalRequestId } = await hr.branding.propose({ entityId: entityId(), logo });
    const before = await hr.branding.get({ entityId: entityId() });
    expect(before.logo).toBeNull();
    expect(before.waiting?.logo).toMatch(/^data:image\/png;base64,/);
    await as('admin').approvals.request.approve({ id: approvalRequestId });
    const after = await hr.branding.get({ entityId: entityId() });
    expect(after.logo).toBe(`data:image/png;base64,${PNG}`);
    expect(after.waiting).toBeNull();
    const [entity] = await t.client.db
      .select({ key: legalEntities.logoFileKey })
      .from(legalEntities)
      .where(eq(legalEntities.id, entityId()));
    expect(entity!.key).toBeTruthy();
  });

  it('lets no browser or proxy keep a paper with identifiers in full', async () => {
    // Signed out: the answer is a refusal, and it carries the same header as the paper would.
    const sent = async (path: string) =>
      (
        await POST(
          new Request(`http://localhost/api/trpc/${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          }),
        )
      ).headers.get('cache-control');
    for (const path of UNCACHED_PROCEDURES) {
      // The names are the router's own, so a renamed procedure cannot lose its header unseen.
      expect(Object.keys(appRouter._def.procedures)).toContain(path);
      expect(await sent(path), path).toBe('no-store');
    }
    expect(await sent('payrollOutputs.slips.download')).toBeNull();
  });
});
