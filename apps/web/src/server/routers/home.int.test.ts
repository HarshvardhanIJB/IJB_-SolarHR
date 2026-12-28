import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { ist, pinClocks, seedHomeForTest } from '@solarhr/module-home/testing';
import { HIRING_LINKS, PALETTE_LINKS, navigationFromIds } from '@solarhr/module-home/pure';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';
const FROM = '2026-11-06';
const TO = '2026-11-20';

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'home.get': (c) => c.home.get(),
  'home.team': (c) => c.home.team(),
  'home.organisation': (c) => c.home.organisation(),
  'home.nav': (c) => c.home.nav(),
  'home.inbox.list': (c) => c.home.inbox.list(),
  'home.inbox.bulkApprove': (c) => c.home.inbox.bulkApprove({ ids: [ID] }),
  'home.inbox.detail': (c) => c.home.inbox.detail({ id: ID }),
  'home.inbox.mine': (c) => c.home.inbox.mine(),
  'home.delegations.list': (c) => c.home.delegations.list(),
  'home.delegations.candidates': (c) => c.home.delegations.candidates({ q: 'Kavita' }),
};

/**
 * What each navigation entry opens first: one read through the module's own router, which applies
 * the permission. A shown entry must not be refused; an entry with no wide-scope rule that is not
 * shown must be refused (a self-only grant may still read its own rows through a shared procedure).
 */
const probes: Record<string, (c: Caller) => Promise<unknown>> = {
  'my-attendance': (c) => c.attendance.me.status(),
  'my-leave': (c) => c.leave.me.balances(),
  'team-attendance': (c) => c.attendance.team.grid({ from: FROM, to: TO }),
  'team-leave': (c) => c.leave.team.calendar({ from: FROM, to: TO }),
  verification: (c) => c.periodClose.team.get({ periodId: ID }),
  'org-chart': (c) => c.org.chart.get({}),
  headcount: (c) => c.org.headcount.get({}),
  positions: (c) => c.org.positions.list({}),
  requisitions: (c) => c.hiring.requisitions.list({}),
  openings: (c) => c.hiring.openings.list(),
  candidates: (c) => c.pipeline.candidates.list({}),
  interviews: (c) => c.interviews.list({ from: FROM, to: TO }),
  'my-interviews': (c) => c.interviews.mine.list(),
  offers: (c) => c.offers.list({}),
  onboarding: (c) => c.onboarding.list({}),
  'hiring-analytics': (c) => c.hiringAnalytics.options(),
  directory: (c) => c.people.directory.list({}),
  joining: (c) => c.joining.list({}),
  probation: (c) => c.joining.probation.tracker({}),
  compensation: (c) => c.compensation.structures.list(),
  regularisations: (c) => c.attendance.regularisations.list(),
  'holiday-work': (c) => c.attendance.claims.list({ from: FROM, to: TO }),
  'leave-requests': (c) => c.leave.requests.list({}),
  holidays: (c) => c.leave.calendars.list({}),
  rosters: (c) => c.attendance.roster.list(),
  payroll: (c) => c.payrollRun.runs.list(),
  'my-payslips': (c) => c.payrollOutputs.slips.mine(),
  'cost-reports': (c) => c.payrollOutputs.cost.settings(),
  dashboard: (c) => c.reports.dashboards(),
  reports: (c) => c.reports.list(),
  compliance: (c) => c.statutory.calendar.entities(),
  settlements: (c) => c.settlements.settlement.list({}),
  bonus: (c) => c.settlements.bonus.list(),
  gratuity: (c) => c.settlements.gratuity.accruals(),
  'my-claims': (c) => c.expenses.claims.mine(),
  'my-trips': (c) => c.travel.trips.mine(),
  'team-trips': (c) => c.travel.trips.list(),
  recognition: (c) => c.engagement.kudos.feed(),
  'my-surveys': (c) => c.engagement.surveys.mine(),
  announcements: (c) => c.engagement.announcements.mine(),
  'survey-manage': (c) => c.engagement.surveys.list(),
  'announcement-manage': (c) => c.engagement.announcements.list(),
  'policy-signoffs': (c) => c.engagement.policies.list(),
  'recognition-settings': (c) => c.engagement.kudos.values(),
  'my-goals': (c) => c.performance.goals.list({ view: 'mine' }),
  'my-help': (c) => c.helpdesk.cases.mine(),
  'my-learning': (c) => c.learning.mine(),
  'training-tracking': (c) => c.learning.assignments.tracking({ view: 'company' }),
  certifications: (c) => c.learning.record.expiry(),
  'skill-matrix': (c) => c.learning.record.matrix({}),
  'learning-setup': (c) => c.learning.setup.options(),
  'help-queue': (c) => c.helpdesk.cases.queue(),
  'help-settings': (c) => c.helpdesk.categories.list({ all: true }),
  committees: (c) => c.helpdesk.confidential.committee.changes(),
  automation: (c) => c.automation.rules.list(),
  confidential: (c) => c.helpdesk.confidential.matters.list(),
  'my-review': (c) => c.performance.reviews.mine(),
  'my-feedback': (c) => c.performance.feedback.mine(),
  'one-on-ones': (c) => c.performance.oneOnOnes.list(),
  'team-reviews': (c) => c.performance.reviews.team(),
  calibration: (c) => c.performance.calibration.view({ cycleId: ID }),
  'review-cycles': (c) => c.performance.cycles.list(),
  expenses: (c) => c.expenses.settings.overview(),
  'petty-cash': (c) => c.pettyCash.floats.list(),
  'my-loans': (c) => c.loans.mine(),
  'my-tax': (c) => c.taxDeclarations.mine(),
  'tax-proofs': (c) => c.taxDeclarations.queue(),
  'tax-settings': (c) => c.taxDeclarations.windows(),
  'my-incentives': (c) => c.incentives.mine.list(),
  'team-incentives': (c) => c.incentives.team.list(),
  incentives: (c) => c.incentives.cycles.list(),
  loans: (c) => c.loans.list(),
  'my-benefits': (c) => c.benefits.mine.overview(),
  benefits: (c) => c.benefits.enrolments.list(),
  'my-assets': (c) => c.assets.mine.get(),
  'my-letters': (c) => c.compensation.revisions.myLetters(),
  increments: (c) => c.compensation.increments.cycles(),
  assets: (c) => c.assets.register.list(),
  celebrations: (c) => c.records.celebrations.list(),
  moves: (c) => c.movements.list(),
  'my-exit': (c) => c.offboarding.mine.get(),
  exits: (c) => c.offboarding.list(),
  'exit-clearance': (c) => c.offboarding.clearance.queue(),
  'record-changes': (c) => c.records.changes.list(),
  rules: (c) => c.rules.packs.list({ asOf: FROM }),
  grades: (c) => c.org.grades.list(),
  'go-live': (c) => c.goLive.checklist(),
  backup: (c) => c.backup.status(),
  'company-setup': (c) => c.company.entities.changes(),
  vault: (c) => c.vault.overview({ days: 60 }),
  access: (c) => c.access.people.list(),
  roles: (c) => c.access.roles.list(),
  'my-access': (c) => c.access.mine(),
  'my-timesheet': (c) => c.timesheets.mine.week(),
  'team-timesheets': (c) => c.timesheets.team.waiting(),
  'timesheet-reports': (c) => c.timesheets.reports.productivity(),
  'timesheet-projects': (c) => c.timesheets.projects.options(),
  'timesheet-settings': (c) => c.timesheets.settings.get(),
};

/**
 * Entries that are not in a role's navigation although the server would answer them: the read behind
 * them is shared with the person's own screens (it returns only their own rows) or is reference data
 * every staff member may read. They are left out because the screen would show a person nothing of use.
 */
const OPEN_BUT_NOT_LISTED = new Set([
  'team-leave',
  'regularisations',
  'holiday-work',
  'leave-requests',
  'directory',
  'holidays',
  'grades',
  // Own payslips: a login with no person record gets an empty list (nothing to show, so no entry).
  'my-payslips',
  // Own claims: a login with no person record is told so (nothing to show, so no entry).
  'my-claims',
  // Petty cash: a person with no float gets an empty list (nothing to show, so no entry).
  'petty-cash',
  // Own trips: a login with no person record is told so (nothing to show, so no entry).
  'my-trips',
  // Trips of the team: the read is shared with the person's own screens (it returns only their own rows).
  'team-trips',
  // Own loans: the read gives only a person's own (a login with no person record gets an empty list).
  'my-loans',
  // Own tax: a login with no person record is told so (nothing to show, so no entry).
  'my-tax',
  // Own incentive statements: a login with no person record gets an empty list (nothing to show, so no entry).
  'my-incentives',
  // Team incentives: the read is limited to the caller's team by the module; a login with no team gets an empty list.
  'team-incentives',
  // Own benefits: a login with no person record gets an empty page (nothing to show, so no entry).
  'my-benefits',
  // Loans: the list is shared with the person's own screen (an employee's role reads their own loans only).
  'loans',
  // Own surveys and announcements: a login with no person record gets an empty list (so no entry).
  'my-surveys',
  'announcements',
  // Company values are read by everyone who gives thanks; only the screen that edits them is HR's.
  'recognition-settings',
  // Own goals, review, feedback and 1:1 notes: a login with no person record gets nothing to show (so no entry).
  'my-goals',
  'my-review',
  'my-feedback',
  'one-on-ones',
  // The categories are read by everyone who may raise a case; only the screen that changes them is the manager's.
  'help-settings',
  // Own assets: a login with no person record gets an empty page (nothing to show, so no entry).
  'my-assets',
  // Own pay letters: a login with no person record gets an empty list (nothing to show, so no entry).
  'my-letters',
  // Own learning: the catalogue answers every staff member; without a person record there is no entry.
  'my-learning',
  // Own exit: a login with no person record is told there is nothing to show (so no entry).
  'my-exit',
]);

const ROLES = [
  'admin',
  'hradmin',
  'hrexec',
  'manager',
  'interviewer',
  'payroll',
  'director',
  'employee',
] as const;

describe.skipIf(!gate.available)('home router (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedHomeForTest(t);
    pinClocks(() => ist(FROM, '10:00'));
  }, 300_000);
  afterAll(() => {
    pinClocks(null);
    return t?.drop();
  });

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
  const paths = () => Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('home.'));

  it('has a permission case for every procedure', () => {
    expect(paths().sort()).toEqual(Object.keys(calls).sort());
  });

  it('refuses signed-out callers on every procedure', async () => {
    const signedOut = createCaller(contextFor(null));
    for (const path of paths()) {
      expect(await code(calls[path]!(signedOut)), path).toBe('UNAUTHORIZED');
    }
  });

  it('refuses a candidate everywhere: candidates have no staff home', async () => {
    const candidate = as('candidate');
    for (const path of paths()) {
      expect(await code(calls[path]!(candidate)), path).toBe('FORBIDDEN');
    }
  });

  it('lets every seeded staff role open its own home, inbox and delegations', async () => {
    for (const role of ROLES) {
      const c = as(role);
      for (const path of [
        'home.get',
        'home.nav',
        'home.inbox.list',
        'home.inbox.mine',
        'home.delegations.list',
        'home.organisation',
        'home.team',
      ]) {
        expect(await code(calls[path]!(c)), `${role}: ${path}`).toBe('OK');
      }
    }
  }, 120_000);

  it('refuses a bulk approval of anything but routine kinds, per item, without touching it', async () => {
    const results = await as('hradmin').home.inbox.bulkApprove({ ids: [ID] });
    expect(results).toEqual([{ id: ID, ok: false, error: 'errors.home.notBulkSafe' }]);
  });

  describe('navigation of each seeded role', () => {
    const entriesOf = async (role: string): Promise<string[]> =>
      (await as(role).home.nav()).entries;

    it('builds from the person’s grants, reports and person record, and carries no permission key', async () => {
      const manager = await as('manager').home.nav();
      expect(manager.entries).toContain('team');
      expect(JSON.stringify(manager)).not.toMatch(/\b[a-z_]+\.[a-z_]+\.[a-z_]+\b/);
      const employee = await entriesOf('employee');
      expect(employee).not.toContain('team');
      expect(employee).toContain('my-record');
      expect(navigationFromIds(employee).map((g) => g.id)).toContain('my_space');
      expect(await entriesOf('hradmin')).toContain('company');
    });

    for (const role of ROLES) {
      it(`${role}: every entry shown opens, and every entry hidden is refused`, async () => {
        const shown = new Set(await entriesOf(role));
        const c = as(role);
        const refused: string[] = [];
        const opened: string[] = [];
        for (const [entry, probe] of Object.entries(probes)) {
          const result = await code(probe(c));
          const forbidden = result === 'FORBIDDEN';
          if (shown.has(entry) && forbidden) refused.push(`${entry} is shown but refused`);
          if (!shown.has(entry) && !forbidden && !OPEN_BUT_NOT_LISTED.has(entry))
            opened.push(`${entry} is hidden but opens (${result})`);
        }
        expect({ refused, opened }).toEqual({ refused: [], opened: [] });
      });
    }

    /**
     * Every screen the tabs and the palette can offer: the read behind its first query, asked as each
     * seeded role. A screen offered must open, and one the server refuses must not be offered. A new
     * screen added to a registry without a probe here fails the first test below.
     *
     * Held only to "offered means opens" (`both: false`): `myInterviews` answers every staff member (it
     * lists their own panels); the two settings screens are closed by the page, not by the read behind
     * them (the pipeline templates are also read by the board, the interview templates by the calendar);
     * the claims list also answers a person for their own claims, while the palette offers it for a
     * wider scope. `newRequisition` has no read: it is a form, held to the permission that creates one.
     */
    type Probe = { read: ((c: Caller) => Promise<unknown>) | null; both: boolean };
    const linkProbes: Record<string, Probe> = {
      // The hiring section
      requisitions: { read: (c) => c.hiring.requisitions.list({}), both: true },
      openings: { read: (c) => c.hiring.openings.list(), both: true },
      candidates: { read: (c) => c.pipeline.candidates.list({}), both: true },
      interviews: { read: (c) => c.interviews.list({ from: FROM, to: TO }), both: true },
      myInterviews: { read: (c) => c.interviews.mine.list(), both: false },
      pool: { read: (c) => c.pipeline.pool.search({}), both: true },
      jd: { read: (c) => c.hiring.jd.list(), both: true },
      offers: { read: (c) => c.offers.list({}), both: true },
      onboarding: { read: (c) => c.onboarding.list({}), both: true },
      analytics: { read: (c) => c.hiringAnalytics.options(), both: true },
      sources: { read: (c) => c.hiring.sources.agencies.list(), both: true },
      settings: { read: (c) => c.pipeline.settings.templates.list(), both: false },
      interviewSettings: { read: (c) => c.interviews.templates.list(), both: false },
      newRequisition: { read: null, both: false },
      // The rest of the palette
      'new-trip': { read: (c) => c.travel.trips.mine(), both: true },
      departments: { read: (c) => c.org.departments.list(), both: true },
      changes: { read: (c) => c.org.positions.changes({}), both: true },
      import: { read: (c) => c.org.import.list(), both: true },
      'company-locations': { read: (c) => c.company.locations.changes(), both: true },
      'company-limits': { read: (c) => c.company.limits.list(), both: true },
      'company-overtime': { read: (c) => c.company.overtimeDefault.get(), both: true },
      'company-document-types': { read: (c) => c.documents.types.readPermissions(), both: true },
      designations: { read: (c) => c.org.designations.list(), both: true },
      'cost-centres': { read: (c) => c.org.costCentres.list(), both: true },
      structures: { read: (c) => c.compensation.structures.list(), both: true },
      policy: { read: (c) => c.compensation.policy.matrix({}), both: true },
      assignments: { read: (c) => c.compensation.pay.list(), both: true },
      revisions: { read: (c) => c.compensation.revisions.list(), both: true },
      'expenses-verify': { read: (c) => c.expenses.verify.queue(), both: true },
      'expenses-payments': { read: (c) => c.expenses.pay.queue(), both: true },
      'expenses-claims': { read: (c) => c.expenses.claims.list({}), both: false },
      'expenses-settings': { read: (c) => c.expenses.settings.overview(), both: true },
      'bank-layouts': { read: (c) => c.payrollOutputs.layouts.list(), both: true },
      ledgers: { read: (c) => c.payrollOutputs.mapping.list(), both: true },
      'compliance-registers': { read: (c) => c.statutory.registers.templates(), both: true },
      'compliance-settings': { read: (c) => c.statutory.settings.get(), both: true },
      groups: { read: (c) => c.payrollRun.groups.list(), both: true },
      'payroll-settings': { read: (c) => c.payrollRun.adjustments.types(), both: true },
      'peer-feedback': { read: (c) => c.performance.reviews.peers.list(), both: true },
      'new-cycle': { read: (c) => c.performance.cycles.options(), both: true },
    };

    it('has a probe for every screen a registry can offer, and none for a screen that is gone', () => {
      const ids = [...HIRING_LINKS.map((l) => l.id), ...PALETTE_LINKS.map((l) => l.id)];
      expect(new Set(ids).size, 'a link id is used twice').toBe(ids.length);
      expect(Object.keys(linkProbes).sort()).toEqual([...ids].sort());
      expect(
        Object.entries(linkProbes)
          .filter(([, probe]) => probe.read === null)
          .map(([id]) => id),
      ).toEqual(['newRequisition']);
    });

    for (const role of ROLES) {
      it(`${role}: every screen offered by a tab or the palette opens, and every one refused is not offered`, async () => {
        const nav = await as(role).home.nav();
        const hiring = new Set(nav.hiringLinks);
        const palette = new Set(nav.paletteLinks);
        const isHiring = new Set(HIRING_LINKS.map((l) => l.id));
        const c = as(role);
        const wrong: string[] = [];
        for (const [link, { read, both }] of Object.entries(linkProbes)) {
          if (!read) continue;
          const offered = isHiring.has(link) ? hiring.has(link) : palette.has(link);
          const result = await code(read(c));
          const refused = result === 'FORBIDDEN' || result === 'NOT_FOUND';
          if (offered && refused) wrong.push(`${link} is offered but refused (${result})`);
          if (both && !offered && !refused) wrong.push(`${link} is not offered but opens`);
        }
        expect(wrong).toEqual([]);
      }, 60_000);
    }
  });
});
