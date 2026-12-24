import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  addEmployeeLogin,
  createPayrollTeam,
  grantRole,
  seedBenefitsForTest,
  type PayrollTeam,
} from '@solarhr/module-benefits/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';
const DAY = '2026-09-01';
const UPLOAD = { fileName: 'proof.png', mediaType: 'image/png', sizeBytes: 100 };
const POLICY = {
  kind: 'health' as const,
  name: 'Router test policy',
  insurer: 'Demo Insurer',
  policyNumber: 'RT-1',
  periodFrom: '2026-04-01',
  periodTo: '2027-03-31',
  legalEntityIds: null,
  employmentTypes: null,
  excludesEsi: false,
};
const TERMS = {
  effectiveFrom: '2026-04-01',
  covers: [{ memberClass: 'self' as const, minAge: null, maxAge: null, maxCount: null }],
  deductionStart: 'cover_month' as const,
  partMonth: 'full_month' as const,
  unpaidLeave: 'deduct' as const,
  exitCover: 'month_end' as const,
  rates: [
    { gradeId: null, memberClass: 'self' as const, sumInsured: '1', premium: '1', employee: '1' },
  ],
};
const DEPENDANT = {
  relationship: 'spouse' as const,
  fullName: 'Router Demo Person',
  dateOfBirth: '1990-01-01',
  proofDocumentId: ID,
};
const EVENT = { event: 'birth' as const, eventDate: DAY, proofDocumentId: ID };
const CLAIM = {
  memberId: ID,
  mode: 'cashless' as const,
  hospital: 'Demo Hospital',
  admittedOn: DAY,
  claimed: '100',
};
const STEP = { claimId: ID, status: 'submitted' as const, onDate: DAY };

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'benefits.mine.home': (c) => c.benefits.mine.home(),
  'benefits.mine.overview': (c) => c.benefits.mine.overview(),
  'benefits.mine.claims': (c) => c.benefits.mine.claims(),
  'benefits.mine.enrolment': (c) => c.benefits.mine.enrolment({ enrolmentId: ID }),
  'benefits.mine.preview': (c) => c.benefits.mine.preview({ policyId: ID, dependantIds: [] }),
  'benefits.mine.submit': (c) => c.benefits.mine.submit({ policyId: ID, dependantIds: [] }),
  'benefits.mine.withdraw': (c) => c.benefits.mine.withdraw({ enrolmentId: ID }),
  'benefits.mine.addDependant': (c) => c.benefits.mine.addDependant(DEPENDANT),
  'benefits.mine.lifeEvent': (c) => c.benefits.mine.lifeEvent(EVENT),
  'benefits.mine.proofRequest': (c) => c.benefits.mine.proofRequest(UPLOAD),
  'benefits.mine.proofComplete': (c) => c.benefits.mine.proofComplete({ intentId: ID }),
  'benefits.mine.proofUrl': (c) => c.benefits.mine.proofUrl({ documentId: ID }),
  'benefits.mine.cardUrl': (c) => c.benefits.mine.cardUrl({ cardId: ID }),
  'benefits.mine.recordClaim': (c) => c.benefits.mine.recordClaim(CLAIM),
  'benefits.mine.claimStep': (c) => c.benefits.mine.claimStep(STEP),
  'benefits.staff.list': (c) => c.benefits.staff.list(),
  'benefits.staff.openWindow': (c) =>
    c.benefits.staff.openWindow({
      personId: ID,
      policyId: null,
      closesOn: '2031-01-01',
      note: 'Router test reason',
    }),
  'benefits.enrolments.list': (c) => c.benefits.enrolments.list(),
  'benefits.enrolments.get': (c) => c.benefits.enrolments.get({ enrolmentId: ID }),
  'benefits.enrolments.proofUrl': (c) => c.benefits.enrolments.proofUrl({ documentId: ID }),
  'benefits.reviews.list': (c) => c.benefits.reviews.list(),
  'benefits.reviews.keep': (c) => c.benefits.reviews.keep({ personId: ID }),
  'benefits.reviews.endCover': (c) =>
    c.benefits.reviews.endCover({ personId: ID, policyId: ID, from: DAY }),
  'benefits.leavers.list': (c) => c.benefits.leavers.list(),
  'benefits.leavers.writeOff': (c) => c.benefits.leavers.writeOff({ personId: ID, policyId: ID }),
  'benefits.members.list': (c) => c.benefits.members.list(),
  'benefits.members.setNumber': (c) =>
    c.benefits.members.setNumber({ memberId: ID, memberNumber: 'M-1' }),
  'benefits.members.cardUrl': (c) => c.benefits.members.cardUrl({ cardId: ID }),
  'benefits.members.cardRequest': (c) =>
    c.benefits.members.cardRequest({ ...UPLOAD, policyId: ID, memberNumber: 'M-1' }),
  'benefits.members.cardComplete': (c) => c.benefits.members.cardComplete({ intentId: ID }),
  'benefits.policies.list': (c) => c.benefits.policies.list(),
  'benefits.policies.get': (c) => c.benefits.policies.get({ policyId: ID }),
  'benefits.policies.options': (c) => c.benefits.policies.options(),
  'benefits.policies.create': (c) => c.benefits.policies.create(POLICY),
  'benefits.policies.update': (c) => c.benefits.policies.update({ policyId: ID, policy: POLICY }),
  'benefits.policies.saveTerms': (c) =>
    c.benefits.policies.saveTerms({ policyId: ID, terms: TERMS }),
  'benefits.policies.setStatus': (c) =>
    c.benefits.policies.setStatus({ policyId: ID, status: 'active' }),
  'benefits.policies.settings': (c) => c.benefits.policies.settings(),
  'benefits.policies.saveSettings': (c) =>
    c.benefits.policies.saveSettings({
      joinWindowDays: 30,
      renewalWindowDays: 30,
      eventWindowDays: 30,
    }),
  'benefits.exports.list': (c) => c.benefits.exports.list(),
  'benefits.exports.preview': (c) => c.benefits.exports.preview({ policyId: ID }),
  'benefits.exports.create': (c) => c.benefits.exports.create({ policyId: ID }),
  'benefits.exports.file': (c) => c.benefits.exports.file({ endorsementId: ID }),
  'benefits.claims.list': (c) => c.benefits.claims.list(),
  'benefits.claims.record': (c) => c.benefits.claims.record(CLAIM),
  'benefits.claims.step': (c) => c.benefits.claims.step(STEP),
};

const own = Object.keys(calls).filter((name) => name.startsWith('benefits.mine.'));
const policyManage = [
  'benefits.policies.options',
  'benefits.policies.create',
  'benefits.policies.update',
  'benefits.policies.saveTerms',
  'benefits.policies.setStatus',
  'benefits.policies.saveSettings',
];
const administrator = Object.keys(calls).filter((name) => !policyManage.includes(name));

/** Who may call what: the others are FORBIDDEN. An id that is not a record is never "forbidden". */
const MAY: Record<string, string[]> = {
  employee: own,
  interviewer: own,
  manager: own,
  director: own,
  payroll: own,
  hrexec: administrator,
  hradmin: Object.keys(calls),
  admin: Object.keys(calls),
};

describe.skipIf(!gate.available)('benefits router permissions (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let employeeUser: string;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedBenefitsForTest(t);
    await grantRole(t, 'hrexec', 'hr_executive');
    await grantRole(t, 'payroll', 'payroll');
    await grantRole(t, 'hradmin', 'hr_admin');
    await grantRole(t, 'director', 'director');
    await grantRole(t, 'interviewer', 'interviewer');
    team = await createPayrollTeam(t, { prefix: 'WBR', joinerStart: '2026-08-10' });
    employeeUser = (
      await addEmployeeLogin(t, { name: 'Asha Demo-Router', personId: team.fx.persons.asha })
    ).userId!;
  }, 300_000);
  afterAll(() => t?.drop());

  const contextFor = (session: SessionUser | null): Context => ({
    pingDb: () => t.client.ping(),
    getDb: () => t.client.db,
    getSessionUser: async () => session,
    request: { requestId: 'test-request', ipAddress: '10.1.1.1' },
  });
  const as = (who: string) =>
    createCaller(
      contextFor({
        userId: who === 'employee' ? employeeUser : t.userId(who),
        orgId: t.orgId,
        userType: who === 'candidate' ? 'candidate' : 'staff',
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

  it('covers every procedure of the router', () => {
    const procedures = Object.keys(appRouter._def.procedures).filter((name) =>
      name.startsWith('benefits.'),
    );
    expect(procedures.sort()).toEqual(Object.keys(calls).sort());
  });

  it('refuses a signed-out caller and a candidate on every procedure', async () => {
    const signedOut = createCaller(contextFor(null));
    for (const [name, call] of Object.entries(calls)) {
      expect(await code(call(signedOut)), name).toBe('UNAUTHORIZED');
      expect(await code(call(as('candidate'))), name).toBe('FORBIDDEN');
    }
  }, 120_000);

  it.each(Object.keys(MAY))(
    'lets %s call what the role allows and nothing else',
    async (who) => {
      const allowed = new Set(MAY[who]);
      const wrong: string[] = [];
      for (const [name, call] of Object.entries(calls)) {
        const result = await code(call(as(who)));
        if ((result === 'FORBIDDEN') === allowed.has(name) || result === 'INTERNAL_SERVER_ERROR')
          wrong.push(`${name}: ${result}`);
      }
      expect(wrong).toEqual([]);
    },
    60_000,
  );
});
