import { provisionEmployeeLogin } from '@solarhr/core';
import { and, eq, isNull } from '@solarhr/db/orm';
import {
  contributionSettings,
  costCentres,
  departments,
  designations,
  employmentDetails,
  employments,
  grades,
  legalEntities,
  locations,
  payAssignments,
  people,
  personBankAccounts,
  personDetails,
  personIdentifiers,
  positionChangeRequests,
  positions,
  positionVersions,
  roleAssignments,
  roles,
} from '@solarhr/db';
import {
  gradePolicy,
  policyBook,
  proposeContribution,
  proposePayAssignment,
  salaryBand,
} from '@solarhr/module-compensation';
import {
  createPerson,
  getJobDescription,
  proposeChange,
  saveJobDescription,
  startEmployment,
} from '@solarhr/module-org';
import {
  issueEmployeeCode,
  proposeBankAccount,
  proposeIdentifier,
  updateDetails,
  updateEmploymentDetails,
} from '@solarhr/module-people';
import { addDays, weekday } from '../clock';
import { CAST, identifiersOf, type CastMember } from '../cast';
import { DEMO_DOMAIN, storyId, type StoryContext, type Tally } from '../context';
import { HR, HR_CHECKER, personBySeat, type Chapter } from './shared';

/*
 * People: grows the company to about 36 people across both legal entities, through the services a
 * person in HR would use. A seat is proposed by HR and approved by a second HR person; the person is
 * created and placed in it; joining, employee code, personal details, PAN, UAN, ESIC (lower grades)
 * and a bank account are recorded; pay and contribution settings are proposed by one person and
 * approved by another. Two logins are added for the roles that had no demo sign-in (IT support,
 * office administration). The ten people of the core seed are not touched.
 * The people of the core seed are not changed here: their records stay as the seed made them.
 */

const PLAN = (ref: string) => `Growth plan ${ref}`;

/** The first day the demo salary structure and pay policy are in force (the compensation seed's). */
const DEMO_EFFECTIVE_FROM = '2026-04-01';

interface Refs {
  department: Map<string, string>;
  designation: Map<string, string>;
  grade: Map<string, string>;
  entity: Map<string, string>;
  location: Map<string, { id: string; stateCode: string | null }>;
  costCentre: Map<string, string>;
}

async function references(ctx: StoryContext): Promise<Refs> {
  const { db, orgId } = ctx;
  const byCode = async (table: typeof departments | typeof designations | typeof grades) =>
    new Map(
      (
        await db
          .select({ id: table.id, code: table.code })
          .from(table)
          .where(eq(table.orgId, orgId))
      ).map((r) => [r.code, r.id] as const),
    );
  return {
    department: await byCode(departments),
    designation: await byCode(designations),
    grade: await byCode(grades),
    entity: new Map(
      (
        await db
          .select({ id: legalEntities.id, code: legalEntities.code })
          .from(legalEntities)
          .where(eq(legalEntities.orgId, orgId))
      ).map((r) => [r.code, r.id] as const),
    ),
    location: new Map(
      (
        await db
          .select({ id: locations.id, code: locations.code, stateCode: locations.stateCode })
          .from(locations)
          .where(eq(locations.orgId, orgId))
      ).map((r) => [r.code, { id: r.id, stateCode: r.stateCode }] as const),
    ),
    costCentre: new Map(
      (
        await db
          .select({ id: costCentres.id, code: costCentres.code })
          .from(costCentres)
          .where(eq(costCentres.orgId, orgId))
      ).map((r) => [r.code, r.id] as const),
    ),
  };
}

/** The seat a plan reference made (its approved change request), or the pending request. */
async function seatOf(ctx: StoryContext, ref: string) {
  const rows = await ctx.db
    .select({
      id: positionChangeRequests.id,
      status: positionChangeRequests.status,
      positionId: positionChangeRequests.positionId,
    })
    .from(positionChangeRequests)
    .where(
      and(
        eq(positionChangeRequests.orgId, ctx.orgId),
        eq(positionChangeRequests.kind, 'create'),
        eq(positionChangeRequests.reason, PLAN(ref)),
      ),
    );
  return rows.find((r) => r.status === 'approved') ?? rows.find((r) => r.status === 'pending');
}

async function seatIdOf(ctx: StoryContext, reportsTo: string, made: Map<string, string>) {
  if (reportsTo.startsWith('POS-')) {
    const [row] = await ctx.db
      .select({ id: positions.id })
      .from(positions)
      .where(and(eq(positions.orgId, ctx.orgId), eq(positions.code, reportsTo)));
    return row?.id ?? null;
  }
  return made.get(reportsTo) ?? null;
}

async function ensureSeat(
  ctx: StoryContext,
  tally: Tally,
  member: CastMember,
  refs: Refs,
  made: Map<string, string>,
): Promise<string | null> {
  const found = await seatOf(ctx, member.ref);
  const decide = ctx.clock.at(member.joined);
  if (found?.status === 'approved' && found.positionId) return found.positionId;
  if (found?.status === 'pending') {
    const request = await ctx.requestOf('org.position_change', found.id);
    if (request?.status === 'pending') await ctx.approve(request.id, HR_CHECKER, decide);
    return (await seatOf(ctx, member.ref))?.positionId ?? null;
  }
  const reportsTo = await seatIdOf(ctx, member.seat.reportsTo, made);
  if (!reportsTo) {
    tally.skip(`${member.name}: the seat they report to (${member.seat.reportsTo}) is not there`);
    return null;
  }
  const location = refs.location.get(member.seat.location);
  const values = {
    title: member.seat.title,
    designationId: refs.designation.get(member.seat.designation) ?? null,
    departmentId: refs.department.get(member.seat.dept)!,
    gradeId: refs.grade.get(member.seat.grade)!,
    legalEntityId: refs.entity.get(member.seat.entity) ?? null,
    locationId: location?.id ?? null,
    costCentreId: refs.costCentre.get(member.seat.costCentre) ?? null,
    reportsToPositionId: reportsTo,
    isDepartmentHead: member.seat.head ?? false,
  };
  if (!values.departmentId || !values.gradeId) {
    tally.skip(
      `${member.name}: department ${member.seat.dept} or grade ${member.seat.grade} is gone`,
    );
    return null;
  }
  let proposal;
  try {
    proposal = await ctx.as(HR, (s) =>
      proposeChange(s, {
        kind: 'create',
        effectiveFrom: member.joined,
        reason: PLAN(member.ref),
        values,
      }),
    );
  } catch (error) {
    // A reviewer may have made a head of that department, or closed the manager's seat.
    tally.skip(`${member.name}: the seat could not be proposed (${(error as Error).message})`);
    return null;
  }
  await ctx.approve(proposal.approvalRequestId, HR_CHECKER, decide);
  tally.add('seats added');
  return (await seatOf(ctx, member.ref))?.positionId ?? null;
}

/**
 * A vacant seat for a later chapter (the joiners), made the way the cast's seats are: proposed by HR
 * with its own plan reference, approved by a second HR person, in force from `member.joined`.
 * `member.seat.reportsTo` is a seat code of the core seed or the key of a cast member.
 */
export async function ensureVacantSeat(
  ctx: StoryContext,
  tally: Tally,
  member: CastMember,
): Promise<string | null> {
  const made = new Map<string, string>();
  const boss = CAST.find((c) => c.key === member.seat.reportsTo);
  if (boss) {
    const found = await seatOf(ctx, boss.ref);
    if (found?.status === 'approved' && found.positionId) made.set(boss.key, found.positionId);
  }
  return ensureSeat(ctx, tally, member, await references(ctx), made);
}

async function ensurePerson(
  ctx: StoryContext,
  tally: Tally,
  member: CastMember,
  n: number,
  positionId: string,
): Promise<{ personId: string; employmentId: string } | null> {
  const ids = identifiersOf(member, n);
  let [person] = await ctx.db
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, ctx.orgId), eq(people.fullName, member.name)));
  let created = false;
  if (!person) {
    person = await ctx.as(HR, (s) =>
      createPerson(s, {
        fullName: member.name,
        workEmail: `${member.key}.${member.name.split('Demo-')[1]!.toLowerCase()}@${DEMO_DOMAIN}`,
        phone: ids.phone,
      }),
    );
    created = true;
    tally.add('people added');
  }
  let [employment] = await ctx.db
    .select({ id: employments.id, positionId: employments.positionId })
    .from(employments)
    .where(and(eq(employments.orgId, ctx.orgId), eq(employments.personId, person.id)));
  if (!employment) {
    const [holder] = await ctx.db
      .select({ id: employments.id })
      .from(employments)
      .where(and(eq(employments.positionId, positionId), isNull(employments.endDate)));
    if (holder) {
      tally.skip(`${member.name}: their seat has another holder`);
      return null;
    }
    employment = await ctx.as(HR, (s) =>
      startEmployment(s, {
        personId: person.id,
        positionId,
        startDate: member.joined,
        source: 'demo-story',
      }),
    );
  }
  const [details] = await ctx.db
    .select({ code: employmentDetails.employeeCode })
    .from(employmentDetails)
    .where(eq(employmentDetails.employmentId, employment.id));
  if (!details) {
    // Confirmed when the grade's probation (the grade policy's months) ended.
    const confirmationDate =
      member.onProbation || member.fixedTerm
        ? null
        : await confirmationOf(ctx, member.seat.grade, member.joined);
    await ctx.as(HR, (s) =>
      updateEmploymentDetails(s, employment.id, {
        dateOfJoining: member.joined,
        employmentType: member.fixedTerm
          ? 'fixed_term'
          : member.onProbation
            ? 'probation'
            : 'permanent',
        confirmationDate,
      }),
    );
  }
  if (!details?.code) await ctx.as(HR, (s) => issueEmployeeCode(s, employment.id));
  const [personal] = await ctx.db
    .select({ id: personDetails.id })
    .from(personDetails)
    .where(eq(personDetails.personId, person.id));
  if (!personal || created) {
    await ctx.as(HR, (s) =>
      updateDetails(s, person.id, {
        dateOfBirth: member.dob,
        gender: member.gender,
        nationality: 'Indian',
      }),
    );
  }
  return { personId: person.id, employmentId: employment.id };
}

async function ensureRecords(
  ctx: StoryContext,
  tally: Tally,
  member: CastMember,
  n: number,
  personId: string,
) {
  const ids = identifiersOf(member, n);
  const decide = ctx.clock.at(member.joined, '16:00');
  const have = new Set(
    (
      await ctx.db
        .select({ kind: personIdentifiers.kind })
        .from(personIdentifiers)
        .where(eq(personIdentifiers.personId, personId))
    ).map((r) => r.kind),
  );
  // PAN and UAN only: whether someone is covered by ESI (and needs an ESIC number) follows from their
  // wages under the ESI pack, which the story does not decide.
  for (const kind of ['pan', 'uan'] as const) {
    if (have.has(kind)) continue;
    const proposal = await ctx.as(HR, (s) =>
      proposeIdentifier(s, personId, { kind, value: ids[kind], effectiveFrom: member.joined }),
    );
    await ctx.approve(proposal.approvalRequestId, HR_CHECKER, decide);
    tally.add('identifiers recorded');
  }
  if (member.bankLater) return;
  await ensureBank(ctx, tally, member, n, personId);
}

async function ensureBank(
  ctx: StoryContext,
  tally: Tally,
  member: CastMember,
  n: number,
  personId: string,
) {
  const ids = identifiersOf(member, n);
  const decide = ctx.clock.at(member.joined, '16:00');
  const [bank] = await ctx.db
    .select({ id: personBankAccounts.id })
    .from(personBankAccounts)
    .where(eq(personBankAccounts.personId, personId));
  if (!bank) {
    const proposal = await ctx.as(HR, (s) =>
      proposeBankAccount(s, personId, {
        accountHolderName: member.name,
        bankName: 'Demo Bank (invented)',
        ifsc: ids.ifsc,
        accountType: 'savings',
        accountNumber: ids.bank,
        effectiveFrom: member.joined,
      }),
    );
    await ctx.approve(proposal.approvalRequestId, HR_CHECKER, decide);
    tally.add('bank accounts recorded');
  }
}

async function ensurePay(
  ctx: StoryContext,
  tally: Tally,
  member: CastMember,
  employmentId: string,
  stateCode: string,
) {
  const effectiveFrom = member.joined > DEMO_EFFECTIVE_FROM ? member.joined : DEMO_EFFECTIVE_FROM;
  const decide = ctx.clock.at(effectiveFrom > ctx.today ? ctx.today : effectiveFrom, '17:00');
  const [pay] = await ctx.db
    .select({ id: payAssignments.id, status: payAssignments.status })
    .from(payAssignments)
    .where(eq(payAssignments.employmentId, employmentId));
  if (!pay) {
    const band = await ctx.as(HR, async (s) =>
      salaryBand(await policyBook(s), member.seat.grade, effectiveFrom),
    );
    if (!band) {
      tally.skip(`${member.name}: no salary band for grade ${member.seat.grade}`);
      return;
    }
    const { minPaise: min, maxPaise: max } = band;
    const raw = min + ((max - min) * BigInt(Math.round(member.bandAt * 1000))) / 1000n;
    const annual = (raw / 100_000n) * 100_000n;
    let proposal;
    try {
      proposal = await ctx.as(HR, (s) =>
        proposePayAssignment(s, employmentId, {
          annualPay: annual.toString(),
          effectiveFrom,
          reason: member.joined > DEMO_EFFECTIVE_FROM ? 'joining' : 'revision',
          note: 'Pay on the staff standard structure.',
        }),
      );
    } catch (error) {
      // The structure is checked against the statutory rules of its date: a day the demo rule packs
      // do not cover yet (after 31 March 2027) waits for new packs, said plainly; nothing is invented.
      if ((error as { code?: string }).code !== 'errors.compensation.structureInvalid') throw error;
      tally.note(`pay for ${member.name} from ${effectiveFrom} waits for rule packs that cover it`);
      return;
    }
    await ctx.approve(proposal.approvalRequestId, HR_CHECKER, decide);
    tally.add('pay approved');
  }
  const [setting] = await ctx.db
    .select({ id: contributionSettings.id })
    .from(contributionSettings)
    .where(eq(contributionSettings.employmentId, employmentId));
  if (!setting) {
    const proposal = await ctx.as(HR, (s) =>
      proposeContribution(s, employmentId, {
        effectiveFrom,
        pfMember: true,
        pfRestrictToCeiling: true,
        pfEpsMember: true,
        pfVoluntary: { kind: 'none' },
        stateCode,
        ptIsWoman: member.gender === 'female',
        minWage: null,
        note: 'Standard provident fund membership.',
      }),
    );
    await ctx.approve(proposal.approvalRequestId, HR_CHECKER, decide);
  }
}

/** A login for a role that had no demo sign-in, linked to the person who holds it. */
async function ensureLogin(ctx: StoryContext, tally: Tally, member: CastMember, personId: string) {
  if (!member.login) return;
  const { key, role } = member.login;
  if (!(await ctx.hasUser(key))) {
    const hr = await ctx.actor(HR);
    const login = await ctx.db.transaction((tx) =>
      provisionEmployeeLogin(tx, hr, {
        name: member.name,
        email: `${key}@${DEMO_DOMAIN}`,
        roleKey: role,
        effectiveFrom: member.joined,
      }),
    );
    // Every staff login also holds the employee role (as the core seed's logins do): one row,
    // written directly because no service assigns a second role to a login.
    const [employee] = await ctx.db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, ctx.orgId), eq(roles.key, 'employee')));
    if (employee)
      await ctx.db
        .insert(roleAssignments)
        .values({
          id: storyId(`assignment:${key}:employee`),
          orgId: ctx.orgId,
          userId: login.id,
          roleId: employee.id,
          scopeType: 'all',
          effectiveFrom: member.joined,
        })
        .onConflictDoNothing();
    tally.add('logins added');
  }
  const userId = await ctx.userId(key);
  await ctx.db
    .update(people)
    .set({ userId })
    .where(and(eq(people.id, personId), isNull(people.userId)));
}

/** The day a grade's probation (the grade policy's months) ends after joining. */
async function confirmationOf(ctx: StoryContext, grade: string, joined: string): Promise<string> {
  const months = await ctx.as(HR, async (s) =>
    Number(gradePolicy(await policyBook(s), grade, joined).probationMonths),
  );
  const [y, m, d] = joined.split('-').map(Number) as [number, number, number];
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}

/** The first working day of the story's month (today at the latest), for a joiner of this month. */
function thisMonthsFirstDay(ctx: StoryContext): string {
  let d = `${ctx.clock.month}-01`;
  while (weekday(d) === 0 || weekday(d) === 6) d = addDays(d, 1);
  return d > ctx.today ? ctx.today : d;
}

/** A cast member with their joining date settled (a joiner of "this month" keeps the day first given). */
export async function resolveMember(ctx: StoryContext, member: CastMember): Promise<CastMember> {
  if (member.joined !== 'this-month') return member;
  const [row] = await ctx.db
    .select({ start: employments.startDate })
    .from(employments)
    .innerJoin(people, eq(people.id, employments.personId))
    .where(and(eq(people.orgId, ctx.orgId), eq(people.fullName, member.name)));
  return { ...member, joined: row?.start ?? thisMonthsFirstDay(ctx) };
}

/**
 * Before a run is computed: the bank account of the joiner left incomplete on purpose is recorded
 * (proposed by HR, approved by a second HR person), unless someone already did.
 */
export async function completeLateRecords(ctx: StoryContext, tally: Tally): Promise<void> {
  for (const [index, raw] of CAST.entries()) {
    if (!raw.bankLater) continue;
    const member = await resolveMember(ctx, raw);
    const [person] = await ctx.db
      .select({ id: people.id })
      .from(people)
      .where(and(eq(people.orgId, ctx.orgId), eq(people.fullName, member.name)));
    if (person) await ensureBank(ctx, tally, member, index + 1, person.id);
  }
}

// ---------------------------------------------------------------------------------------------
// The people of the core seed: only what is empty is filled, never a value already there.

interface SeededFill {
  seat: string;
  dob?: string;
  gender?: 'female' | 'male';
  bandAt: number;
}

/** Invented values for the empty fields of the core seed's people (by seat). */
const SEEDED_FILL: SeededFill[] = [
  { seat: 'POS-0001', bandAt: 0.5 },
  { seat: 'POS-0002', bandAt: 0.5 },
  { seat: 'POS-0003', bandAt: 0.5 },
  { seat: 'POS-0004', bandAt: 0.5 },
  { seat: 'POS-0005', bandAt: 0.5 },
  { seat: 'POS-0007', dob: '1994-10-21', gender: 'female', bandAt: 0.5 },
  { seat: 'POS-0008', bandAt: 0.5 },
  { seat: 'POS-0009', bandAt: 0.5 },
  { seat: 'POS-0011', bandAt: 0.55 },
  { seat: 'POS-0012', bandAt: 0.45 },
];

async function fillSeeded(ctx: StoryContext, tally: Tally): Promise<void> {
  for (const fill of SEEDED_FILL) {
    const [row] = await ctx.db
      .select({
        personId: people.id,
        name: people.fullName,
        employmentId: employments.id,
        start: employments.startDate,
        grade: grades.code,
        entity: legalEntities.code,
        state: locations.stateCode,
      })
      .from(employments)
      .innerJoin(people, eq(people.id, employments.personId))
      .innerJoin(positions, eq(positions.id, employments.positionId))
      .innerJoin(
        positionVersions,
        and(eq(positionVersions.positionId, positions.id), isNull(positionVersions.effectiveTo)),
      )
      .innerJoin(grades, eq(grades.id, positionVersions.gradeId))
      .leftJoin(legalEntities, eq(legalEntities.id, positionVersions.legalEntityId))
      .leftJoin(locations, eq(locations.id, positionVersions.locationId))
      .where(
        and(
          eq(positions.orgId, ctx.orgId),
          eq(positions.code, fill.seat),
          isNull(employments.endDate),
        ),
      );
    if (!row) {
      tally.skip(`filling ${fill.seat}: nobody holds that seat now`);
      continue;
    }
    const n = 300 + Number(fill.seat.slice(-2));
    const [details] = await ctx.db
      .select({ gender: personDetails.gender, dob: personDetails.dateOfBirth })
      .from(personDetails)
      .where(eq(personDetails.personId, row.personId));
    const member: CastMember = {
      key: fill.seat,
      ref: '',
      name: row.name,
      gender: (details?.gender ?? fill.gender ?? 'female') === 'male' ? 'male' : 'female',
      dob: details?.dob ?? fill.dob ?? '1990-01-01',
      joined: row.start,
      seat: {
        title: '',
        designation: 'EXEC',
        dept: '',
        grade: row.grade,
        entity: row.entity === 'DHP' ? 'DHP' : 'DHE',
        location: '',
        reportsTo: '',
        costCentre: 'CC-100',
      },
      bandAt: fill.bandAt,
    };
    const empty: Record<string, string> = {};
    if (!details?.dob && fill.dob) empty['dateOfBirth'] = fill.dob;
    if (!details?.gender && fill.gender) empty['gender'] = fill.gender;
    if (Object.keys(empty).length > 0) {
      await ctx.as(HR, (s) => updateDetails(s, row.personId, empty));
      tally.add('seeded fields filled', Object.keys(empty).length);
    }
    const [code] = await ctx.db
      .select({ code: employmentDetails.employeeCode })
      .from(employmentDetails)
      .where(eq(employmentDetails.employmentId, row.employmentId));
    if (code && !code.code) {
      await ctx.as(HR, (s) => issueEmployeeCode(s, row.employmentId));
      tally.add('seeded fields filled');
    }
    const before = tally.get('identifiers recorded') + tally.get('bank accounts recorded');
    // PAN, UAN and a bank account where missing (no ESIC number: the seeded grades are above it).
    await ensureRecords(
      ctx,
      tally,
      { ...member, seat: { ...member.seat, grade: 'L1' } },
      n,
      row.personId,
    );
    const payBefore = tally.get('pay approved');
    await ensurePay(ctx, tally, member, row.employmentId, row.state ?? 'MH');
    const filled =
      tally.get('identifiers recorded') +
      tally.get('bank accounts recorded') -
      before +
      (tally.get('pay approved') - payBefore);
    if (filled > 0) tally.add('seeded fields filled', filled);
  }
}

/** The top seat is the first position an owner opens: it says what the job is (the core seed has none). */
async function describeTopSeat(ctx: StoryContext) {
  const [seat] = await ctx.db
    .select({ id: positions.id })
    .from(positions)
    .where(and(eq(positions.orgId, ctx.orgId), eq(positions.code, 'POS-0001')));
  if (!seat) return;
  const { current } = await ctx.as(HR, (s) => getJobDescription(s, seat.id));
  if (current) return;
  await ctx.as(HR, (s) =>
    saveJobDescription(s, seat.id, {
      summary: 'Leads the company: strategy, the major projects and the leadership team.',
      responsibilities: [
        'Set the yearly plan and budget with the leadership team',
        'Own the relationship with the largest customers and lenders',
        'Hold each function head to the safety and delivery targets',
      ],
    }),
  );
}

export const peopleChapter: Chapter = {
  key: 'people',
  statementBudget: 15_340,
  dependsOn: [],
  order: ['people added', 'seats added'],
  async run(ctx, tally) {
    const refs = await references(ctx);
    const made = new Map<string, string>();
    const persons = new Map<string, { personId: string; employmentId: string }>();
    for (const [index, raw] of CAST.entries()) {
      const member = await resolveMember(ctx, raw);
      ctx.clock.pin(ctx.clock.at(member.joined));
      const positionId = await ensureSeat(ctx, tally, member, refs, made);
      if (!positionId) continue;
      made.set(member.key, positionId);
      const placed = await ensurePerson(ctx, tally, member, index + 1, positionId);
      if (!placed) continue;
      persons.set(member.key, placed);
      await ensureRecords(ctx, tally, member, index + 1, placed.personId);
      const state = refs.location.get(member.seat.location)?.stateCode ?? 'MH';
      await ensurePay(ctx, tally, member, placed.employmentId, state);
      await ensureLogin(ctx, tally, member, placed.personId);
    }
    ctx.shared.set('cast', persons);
    await fillSeeded(ctx, tally);
    await describeTopSeat(ctx);
    const current = await ctx.db
      .select({ id: employments.id })
      .from(employments)
      .where(and(eq(employments.orgId, ctx.orgId), isNull(employments.endDate)));
    tally.add('people employed', current.length);
    // Keep the seeded people known to later chapters by seat.
    for (const seat of ['POS-0001', 'POS-0002', 'POS-0005', 'POS-0011', 'POS-0012']) {
      const found = await personBySeat(ctx, seat);
      if (found) ctx.shared.set(`seat:${seat}`, found);
    }
  },
};
