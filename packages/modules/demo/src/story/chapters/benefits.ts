import { and, eq, inArray } from '@solarhr/db/orm';
import { benefitMembers, benefitPolicies, payrollRuns, people, users } from '@solarhr/db';
import {
  ENROLMENT_ENTITY,
  addClaimStep,
  addDependant,
  completeCardUpload,
  completeProofUpload,
  createEndorsement,
  createPolicy,
  declareLifeEvent,
  recordClaim,
  requestCardUpload,
  requestProofUpload,
  saveTerms,
  setPolicyStatus,
  submitEnrolment,
  type DependantClass,
} from '@solarhr/module-benefits';
import { addDays, addMonths, lastDayOf } from '../clock';
import type { StoryContext, Tally } from '../context';
import { timeline } from '../timeline';
import { realTimeStore } from './joiners';
import { HR, HR_CHECKER, part, type Chapter } from './shared';

/*
 * Insurance as it looks in use: a group health, an accident and a term policy from the start of the
 * story; the demo sign-ins enrolled (some with family, each with a proof) and approved by a second HR
 * person, so the pay runs deduct their share; e-cards and claims for some; the insurer's first list
 * made; the employee's new baby added after a life event; and one change waiting (the HR
 * administrator's own, so the second HR administrator holds it). Invented people only, everything
 * through the services the screens use.
 */

const HEALTH = 'DEMO-GH-01';
const ACCIDENT = 'DEMO-PA-01';
const TERM = 'DEMO-TL-01';

/** A one-pixel image standing in for a scanned certificate or card. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const IMAGE = { fileName: 'scan.png', mediaType: 'image/png', sizeBytes: PNG.length };

interface Family {
  relationship: DependantClass;
  fullName: string;
  dateOfBirth: string;
}

/** Who enrols, and with whom. */
const ENROL: { login: string; family: Family[] }[] = [
  {
    login: 'employee',
    family: [{ relationship: 'spouse', fullName: 'Sunita Demo-Patil', dateOfBirth: '1992-04-18' }],
  },
  {
    login: 'manager',
    family: [{ relationship: 'spouse', fullName: 'Zoya Demo-Sheikh', dateOfBirth: '1988-11-02' }],
  },
  {
    login: 'hradmin',
    family: [{ relationship: 'parent', fullName: 'Leela Demo-Rao', dateOfBirth: '1961-07-25' }],
  },
  { login: 'hrexec', family: [] },
  { login: 'director', family: [] },
  { login: 'payroll', family: [] },
  { login: 'payrollexec', family: [] },
  { login: 'itsupport', family: [] },
  { login: 'interviewer', family: [] },
  { login: 'admin', family: [] },
];
/** Enrols after the first list was made, so the next list has an addition to show. */
const LATE = 'officeadmin';

async function personOf(ctx: StoryContext, login: string): Promise<string | null> {
  if (!(await ctx.hasUser(login))) return null;
  const [row] = await ctx.db
    .select({ id: people.id })
    .from(people)
    .innerJoin(users, eq(users.id, people.userId))
    .where(and(eq(people.orgId, ctx.orgId), eq(users.id, await ctx.userId(login))));
  return row?.id ?? null;
}

async function put(ticket: { url: string; headers: Record<string, string> }) {
  const response = await fetch(ticket.url, {
    method: 'PUT',
    headers: ticket.headers,
    body: new Uint8Array(PNG),
  });
  if (!response.ok) throw new Error(`the storage refused the upload (${response.status})`);
}

/** A proof filed by the person themself. */
async function proof(ctx: StoryContext, login: string): Promise<string> {
  const store = realTimeStore();
  const ticket = await ctx.as(login, (s) => requestProofUpload(s, IMAGE, { store }));
  await put(ticket);
  return (await ctx.as(login, (s) => completeProofUpload(s, ticket.intentId, { store })))
    .documentId;
}

async function dependant(ctx: StoryContext, login: string, family: Family): Promise<string> {
  const proofDocumentId = await proof(ctx, login);
  return (await ctx.as(login, (s) => addDependant(s, { ...family, proofDocumentId }))).id;
}

interface Policies {
  health: string;
  accident: string;
  term: string;
}

async function makePolicies(ctx: StoryContext, from: string): Promise<Policies> {
  const to = lastDayOf(addMonths(from.slice(0, 7), 11));
  const rate = (
    memberClass: 'self' | DependantClass,
    sum: number,
    premium: number,
    employee: number,
  ) => ({
    gradeId: null,
    memberClass,
    sumInsured: String(sum * 100),
    premium: String(premium * 100),
    employee: String(employee * 100),
  });
  const any = (
    memberClass: 'self' | DependantClass,
    minAge: number | null,
    maxAge: number | null,
  ) => ({
    memberClass,
    minAge,
    maxAge,
    maxCount: memberClass === 'self' ? null : memberClass === 'spouse' ? 1 : 2,
  });
  const make = async (
    kind: 'health' | 'accident' | 'term',
    name: string,
    policyNumber: string,
    excludesEsi: boolean,
    covers: ReturnType<typeof any>[],
    rates: ReturnType<typeof rate>[],
  ) => {
    const { id } = await ctx.as(HR, (s) =>
      createPolicy(s, {
        kind,
        name,
        insurer: 'Sahyadri Demo General Insurance',
        policyNumber,
        periodFrom: from,
        periodTo: to,
        legalEntityIds: null,
        employmentTypes: null,
        excludesEsi,
      }),
    );
    await ctx.as(HR, (s) =>
      saveTerms(s, id, {
        effectiveFrom: from,
        covers,
        deductionStart: 'cover_month',
        partMonth: 'full_month',
        unpaidLeave: 'deduct',
        exitCover: 'month_end',
        leaverShortfall: 'settlement',
        rates,
      }),
    );
    await ctx.as(HR, (s) => setPolicyStatus(s, id, 'active'));
    return id;
  };
  return {
    health: await make(
      'health',
      'Group health insurance',
      HEALTH,
      true,
      [
        any('self', null, null),
        any('spouse', 18, 70),
        any('child', null, 25),
        any('parent', 40, 80),
      ],
      [
        rate('self', 500_000, 9_000, 1_800),
        rate('spouse', 500_000, 9_000, 3_600),
        rate('child', 500_000, 4_800, 1_800),
        rate('parent', 500_000, 18_000, 9_000),
      ],
    ),
    accident: await make(
      'accident',
      'Group personal accident',
      ACCIDENT,
      false,
      [any('self', null, null)],
      [rate('self', 1_000_000, 900, 0)],
    ),
    term: await make(
      'term',
      'Group term life',
      TERM,
      false,
      [any('self', null, null)],
      [rate('self', 2_000_000, 3_600, 1_200)],
    ),
  };
}

async function run(ctx: StoryContext, tally: Tally): Promise<void> {
  const [done] = await ctx.db
    .select({ id: benefitPolicies.id })
    .from(benefitPolicies)
    .where(and(eq(benefitPolicies.orgId, ctx.orgId), eq(benefitPolicies.policyNumber, HEALTH)));
  if (done) {
    tally.add('insurance policies kept', 3);
    return;
  }
  // On a site whose pay history is already locked, cover starts this month: nothing is taken for the past.
  const line = await timeline(ctx);
  const [locked] = await ctx.db
    .select({ id: payrollRuns.id })
    .from(payrollRuns)
    .where(and(eq(payrollRuns.orgId, ctx.orgId), inArray(payrollRuns.status, ['locked', 'paid'])))
    .limit(1);
  const from = `${locked ? line.current : line.start}-01`;
  const start = from === `${line.current}-01` ? ctx.clock.now : ctx.clock.at(addDays(from, 1));

  ctx.clock.pin(start);
  const policies = await makePolicies(ctx, from);
  tally.add('insurance policies made', 3);

  const enrol = async (login: string, policyId: string, dependantIds: string[]) => {
    let sent;
    try {
      sent = await ctx.as(login, (s) => submitEnrolment(s, { policyId, dependantIds }));
    } catch (error) {
      // Someone on ESI wages is not offered group health: nothing to do, and nothing wrong.
      if ((error as { code?: string }).code === 'errors.benefits.eligibility.esi') return;
      throw error;
    }
    await ctx.approveAll(ENROLMENT_ENTITY, sent.id, [HR, HR_CHECKER, 'admin'], start);
    tally.add('enrolments approved');
  };
  for (const who of ENROL) {
    const personId = await personOf(ctx, who.login);
    if (!personId) continue;
    await part(tally, `insurance of ${who.login}`, async () => {
      const family: string[] = [];
      for (const member of who.family) family.push(await dependant(ctx, who.login, member));
      await enrol(who.login, policies.health, family);
      await enrol(who.login, policies.accident, []);
      await enrol(who.login, policies.term, []);
    });
  }

  await part(tally, 'the insurer’s first lists', async () => {
    for (const policyId of Object.values(policies)) {
      await ctx.as(HR, (s) => createEndorsement(s, policyId));
      tally.add('insurer lists made');
    }
  });

  await part(tally, `insurance of ${LATE}`, async () => {
    if (!(await personOf(ctx, LATE))) return;
    for (const policyId of Object.values(policies)) await enrol(LATE, policyId, []);
  });

  ctx.clock.pin(ctx.clock.now);
  await part(tally, 'e-cards', async () => {
    const members = await ctx.db
      .select({ number: benefitMembers.memberNumber })
      .from(benefitMembers)
      .where(eq(benefitMembers.policyId, policies.health));
    const store = realTimeStore();
    for (const member of members) {
      const ticket = await ctx.as(HR, (s) =>
        requestCardUpload(
          s,
          { ...IMAGE, policyId: policies.health, memberNumber: member.number },
          { store },
        ),
      );
      await put(ticket);
      await ctx.as(HR, (s) => completeCardUpload(s, ticket.intentId, { store }));
      tally.add('e-cards added');
    }
  });

  await part(tally, 'claims', async () => {
    const claim = async (
      login: string,
      patient: string,
      hospital: string,
      daysAgo: number,
      claimed: number,
    ) => {
      const personId = await personOf(ctx, login);
      if (!personId) return null;
      const [member] = await ctx.db
        .select({ id: benefitMembers.id })
        .from(benefitMembers)
        .where(
          and(
            eq(benefitMembers.policyId, policies.health),
            eq(benefitMembers.personId, personId),
            eq(benefitMembers.fullName, patient),
          ),
        );
      if (!member) return null;
      const admittedOn = addDays(ctx.today, -daysAgo) < from ? from : addDays(ctx.today, -daysAgo);
      const { id } = await ctx.as(login, (s) =>
        recordClaim(s, {
          memberId: member.id,
          mode: daysAgo > 20 ? 'reimbursement' : 'cashless',
          hospital,
          admittedOn,
          dischargedOn: addDays(admittedOn, 2) <= ctx.today ? addDays(admittedOn, 2) : null,
          claimed: String(claimed * 100),
        }),
      );
      tally.add('claims recorded');
      return { id, admittedOn };
    };
    const settled = await claim('employee', 'Sunita Demo-Patil', 'Ruby Demo Hospital', 40, 42_500);
    if (settled) {
      const step = (days: number) => {
        const on = addDays(settled.admittedOn, days);
        return on > ctx.today ? ctx.today : on;
      };
      await ctx.as(HR, (s) =>
        addClaimStep(s, { claimId: settled.id, status: 'submitted', onDate: step(3) }),
      );
      await ctx.as(HR, (s) =>
        addClaimStep(s, {
          claimId: settled.id,
          status: 'approved',
          onDate: step(9),
          approved: '3980000',
        }),
      );
      await ctx.as(HR, (s) =>
        addClaimStep(s, {
          claimId: settled.id,
          status: 'settled',
          onDate: step(16),
          settled: '3980000',
        }),
      );
    }
    const [farhan] = await ctx.db
      .select({ name: people.fullName })
      .from(people)
      .where(eq(people.id, (await personOf(ctx, 'manager'))!));
    if (farhan) await claim('manager', farhan.name, 'Jehangir Demo Clinic', 6, 18_000);
  });

  /** The dependant already on the health policy under this name. */
  const covered = async (fullName: string): Promise<string> => {
    const [member] = await ctx.db
      .select({ id: benefitMembers.dependantId })
      .from(benefitMembers)
      .where(
        and(eq(benefitMembers.policyId, policies.health), eq(benefitMembers.fullName, fullName)),
      );
    return member!.id!;
  };
  /** A life event a week or so ago (never before cover starts) and the family member it brought. */
  const change = async (
    login: string,
    event: 'birth' | 'marriage',
    daysAgo: number,
    family: Omit<Family, 'dateOfBirth'> & { dateOfBirth?: string },
    already: string,
  ) => {
    const on = addDays(ctx.today, -daysAgo) < from ? from : addDays(ctx.today, -daysAgo);
    const eventProof = await proof(ctx, login);
    await ctx.as(login, (s) =>
      declareLifeEvent(s, { event, eventDate: on, proofDocumentId: eventProof }),
    );
    const added = await dependant(ctx, login, {
      ...family,
      dateOfBirth: family.dateOfBirth ?? on,
    });
    const kept = await covered(already);
    return ctx.as(login, (s) =>
      submitEnrolment(s, { policyId: policies.health, dependantIds: [kept, added] }),
    );
  };

  // The employee's baby, born last week: added and approved.
  await part(tally, 'a baby added after a birth', async () => {
    if (!(await personOf(ctx, 'employee'))) return;
    const sent = await change(
      'employee',
      'birth',
      8,
      { relationship: 'child', fullName: 'Anaya Demo-Patil' },
      'Sunita Demo-Patil',
    );
    await ctx.approveAll(ENROLMENT_ENTITY, sent.id, [HR, HR_CHECKER, 'admin'], ctx.clock.now);
    tally.add('enrolments approved');
  });

  // One change waits. It is the HR administrator's own, so it goes to the second HR administrator:
  // the HR sign-in's inbox is already at its limit of waiting requests.
  await part(tally, 'a change waiting after a marriage', async () => {
    if (!(await personOf(ctx, HR))) return;
    await change(
      HR,
      'marriage',
      5,
      { relationship: 'spouse', fullName: 'Ashok Demo-Rao', dateOfBirth: '1986-03-09' },
      'Leela Demo-Rao',
    );
    tally.add('changes waiting');
  });
}

export const benefitsChapter: Chapter = {
  key: 'benefits',
  dependsOn: ['people'],
  order: ['insurance policies made', 'enrolments approved', 'claims recorded'],
  run,
};
