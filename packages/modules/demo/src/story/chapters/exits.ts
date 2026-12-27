import {
  loadActor,
  provisionEmployeeLogin,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { and, desc, eq, inArray, isNull, ne } from '@solarhr/db/orm';
import {
  approvalAssignments,
  assetHandovers,
  assetHoldings,
  assetTypes,
  assets,
  employmentDetails,
  exitCases,
  exitLetters,
  legalEntities,
  locations,
  people,
  settlements,
  users,
  exitInterviews,
} from '@solarhr/db';
import {
  approveClearance,
  clearanceView,
  createAsset,
  issueHandover,
  setClearanceLine,
  signHandover,
  submitClearance,
} from '@solarhr/module-assets';
import { gradePolicy, policyBook } from '@solarhr/module-compensation';
import {
  decideExit,
  getExit,
  interviewFor,
  leaveOne,
  myExit,
  openExitAssetClearance,
  prepareLetters,
  raiseExit,
  resign,
  runExitLetters,
  signatories,
  signLetter,
  signOffItem,
  submitInterview,
} from '@solarhr/module-offboarding';
import { updateEmploymentDetails } from '@solarhr/module-people';
import { recomputeSettlement, recordLateRecovery } from '@solarhr/module-settlements';
import { CAST, LEAVER_KEY, LEAVER_KEYS, type CastMember } from '../cast';
import { addDays, addMonths, atStoryTime, lastDayOf, weekday } from '../clock';
import { DEMO_DOMAIN, type StoryContext, type Tally } from '../context';
import { timeline } from '../timeline';
import { realTimeStore } from './joiners';
import { HR, HR_CHECKER, part, personByName, type PersonRef, type Chapter } from './shared';

/*
 * Exits, through the offboarding module as the people concerned would use it.
 *
 *   - Bharat Demo-Vaghela (site supervisor) gets a login of his own (`former`), is issued a tool
 *     kit and a helmet early in his service (by IT support; he signs the handover), resigns with
 *     a last working day on the working day on or after the 12th of the second history month,
 *     earlier than his grade's notice (the product's early release at his request, so a shortfall
 *     arises), is accepted by the engine's manager step and approved by HR. IT, administration,
 *     finance and HR each sign off their item, the asset clearance (tool kit returned, helmet not:
 *     the recovery is the asset policy's figure) is prepared by HR and approved by the second HR
 *     person, HR records his exit interview, the day after his last day he leaves (staff access
 *     ends, former-employee access starts: the module's own access change), and his relieving and
 *     experience letters are prepared by HR and signed by the director. The settlement the case
 *     opened is taken through verification and approval by the pay chapter before the run of his
 *     leaving month, which pays it.
 *   - Hetal Demo-Mehta (purchase executive) has a login of her own (`hetal.mehta`, not in the
 *     panel), resigned a week ago with a last day next month; manager and HR approved; finance and
 *     HR have signed off, IT and administration have not (their sign-ins have the work). When the
 *     story's clock passes her last days on a later run, the rest is done on the days it falls due.
 *   - Sunil Demo-Bhati (O&M technician, fixed-term) has his contract end at the end of next month:
 *     HR raises the end-of-contract exit and it waits for approval.
 *
 * `exitsLate` (after pay): the stores' stock check finds a filed issue slip for a reflective jacket
 * Bharat took on his last day and that was never entered: IT support enters it, HR clears it
 * through the exit's own asset clearance, the second HR person approves the recovery, and the
 * payroll executive records it on the paid settlement as due from him (still due).
 *
 * Every step runs at the story's instant of the day it happens; approvals are decided by the
 * engine's assigned approver. Nothing here writes to a table directly except the link of a new
 * login to its person record (as the people chapter does).
 */

const BHARAT = { key: LEAVER_KEY, login: 'former' } as const;
const HETAL = { key: 'hetal', login: 'hetal.mehta' } as const;
/** In the Pune company: resigned three days ago, serving her full notice. */
const POOJA = { key: 'pooja', login: 'pooja.nair' } as const;
const CONTRACT_KEY = 'sunil';

const TOOL_KIT_TAG = 'DHP-TK-101';
/** The desk that signs each item of the checklist (by its department label in the policy pack). */
const DESKS: Record<string, string> = {
  IT: 'itsupport',
  Administration: 'officeadmin',
  Finance: 'payrollexec',
  HR,
};
const NOTES: Record<string, string> = {
  IT: 'Email and project drive access removed; no laptop held.',
  Administration: 'Identity card and site pass returned.',
  Finance: 'No advance, loan or open claim.',
  HR: 'Handover note to the site team received; records complete.',
};
const RESIGNATION_NOTES: Record<string, { note: string; early: string }> = {
  [BHARAT.key]: {
    note: 'I have accepted a supervisor role with a solar developer near my home town.',
    early: 'The new employer asked me to join before my notice ends.',
  },
  [POOJA.key]: {
    note: 'I am going back to full-time study for a master’s degree in human resources.',
    early: 'The course starts before my notice ends.',
  },
  [HETAL.key]: {
    note: 'I am moving to Vadodara to join my family’s trading business.',
    early: 'The family business needs me before the festive season.',
  },
};

const member = (key: string): CastMember => CAST.find((m) => m.key === key)!;

const isWorkingDay = (date: string) => weekday(date) !== 0 && weekday(date) !== 6;
function onOrAfter(date: string): string {
  let d = date;
  while (!isWorkingDay(d)) d = addDays(d, 1);
  return d;
}
function onOrBefore(date: string): string {
  let d = date;
  while (!isWorkingDay(d)) d = addDays(d, -1);
  return d;
}

/** A step on a day: the process clock reads that instant, and `now` is passed where taken. */
function on<R>(ctx: StoryContext, date: string, hhmm: string, work: (now: Date) => Promise<R>) {
  const now = ctx.clock.at(date, hhmm);
  return atStoryTime(now, () => work(now));
}

/** A demo login acting as of a day (its roles on that day, not today's). */
async function actorOn(ctx: StoryContext, key: string, date: string): Promise<Actor> {
  return loadActor(ctx.db, { orgId: ctx.orgId, userId: await ctx.userId(key), on: date });
}

const asOn = async <R>(
  ctx: StoryContext,
  key: string,
  date: string,
  work: (s: ScopedSession) => Promise<R>,
) => withScope(ctx.db, await actorOn(ctx, key, date), work);

/** A step of today, at the story's "now" (never ahead of the real clock). */
function today<R>(ctx: StoryContext, work: (now: Date) => Promise<R>) {
  const now = ctx.clock.now;
  return atStoryTime(now, () => work(now));
}

/**
 * A login of the person's own, made the way the people chapter makes them: provisioned with the
 * employee role from the first day of their service, then linked to their person record.
 */
async function ensureOwnLogin(
  ctx: StoryContext,
  tally: Tally,
  key: string,
  person: PersonRef,
  joined: string,
): Promise<void> {
  if (!(await ctx.hasUser(key))) {
    const hr = await ctx.actor(HR);
    await ctx.db.transaction((tx) =>
      provisionEmployeeLogin(tx, hr, {
        name: person.name,
        email: `${key}@${DEMO_DOMAIN}`,
        roleKey: 'employee',
        effectiveFrom: joined,
      }),
    );
    tally.add('logins added');
  }
  const userId = await ctx.userId(key);
  await ctx.db
    .update(people)
    .set({ userId })
    .where(and(eq(people.id, person.personId), isNull(people.userId)));
}

/**
 * The story's case of a person: any case of that person and that reason, at any stage. Once one
 * exists it is the story's, and it is never raised again: a visitor who withdrew, rejected or
 * dismissed it leaves it so (see `untouched`).
 */
async function caseOf(ctx: StoryContext, personId: string, reason: string) {
  const [row] = await ctx.db
    .select()
    .from(exitCases)
    .where(
      and(
        eq(exitCases.orgId, ctx.orgId),
        eq(exitCases.personId, personId),
        eq(exitCases.reason, reason),
      ),
    )
    .orderBy(desc(exitCases.createdAt))
    .limit(1);
  return row;
}

/**
 * Whether a case is still where the story leaves it (waiting for the story's own decisions, or
 * approved, or left). Any other stage means someone else decided it: the story says so and does
 * nothing more with it.
 */
function untouched(tally: Tally, name: string, stage: string): boolean {
  if (['pending', 'approved', 'left'].includes(stage)) return true;
  tally.note(`${name}'s exit is ${stage.replace('_', ' ')}: left as it is`);
  return false;
}

/** The engine's refusals that mean "not this approver", for trying the next one assigned. */
const NOT_THIS_APPROVER = new Set([
  'errors.approvals.notAnApprover',
  'errors.approvals.alreadyApproved',
  'errors.approvals.makerChecker',
  'errors.approvals.subjectChecker',
  'errors.offboarding.notApprover',
  'errors.offboarding.withdrewSetAside',
]);

async function caseRow(ctx: StoryContext, caseId: string) {
  const [row] = await ctx.db.select().from(exitCases).where(eq(exitCases.id, caseId));
  return row!;
}

/**
 * Decides the pending step of a case the way its approver would on the case's screen
 * (`decideExit`): the engine's assigned approvers are asked, the preferred demo logins first.
 */
async function decideStep(ctx: StoryContext, caseId: string, prefer: string[], comment: string) {
  const row = await caseRow(ctx, caseId);
  if (row.stage !== 'pending' || !row.approvalRequestId) return;
  const assigned = (
    await ctx.db
      .select({ id: approvalAssignments.approverId })
      .from(approvalAssignments)
      .where(
        and(
          eq(approvalAssignments.requestId, row.approvalRequestId),
          eq(approvalAssignments.status, 'pending'),
        ),
      )
  ).map((r) => r.id);
  const preferred: string[] = [];
  for (const key of prefer) if (await ctx.hasUser(key)) preferred.push(await ctx.userId(key));
  const order = [
    ...preferred.filter((id) => assigned.includes(id)),
    ...assigned.filter((id) => !preferred.includes(id)),
  ];
  if (order.length === 0) throw new Error('nobody is assigned to decide the exit');
  let refusal: unknown = null;
  for (const userId of order) {
    try {
      await ctx.asUser(userId, (s) => decideExit(s, { caseId, action: 'approve', comment }));
      return;
    } catch (error) {
      // Only "not this approver" moves on to the next one; anything else fails the step.
      if (!NOT_THIS_APPROVER.has((error as { code?: string }).code ?? '')) throw error;
      refusal = error;
    }
  }
  throw refusal;
}

/** The notice (days) the grade policy asks of the person, as their own exit page shows it. */
async function noticeDaysOf(ctx: StoryContext, login: string, date: string): Promise<number> {
  const mine = await on(ctx, date, '09:00', () => asOn(ctx, login, date, (s) => myExit(s)));
  if (mine.noticeDays === null) throw new Error('the grade policy has no notice period');
  return mine.noticeDays;
}

/** The person resigns on their own exit page, asking for an earlier last day when they want one. */
async function resignation(
  ctx: StoryContext,
  tally: Tally,
  who: { key: string; login: string },
  raisedOn: string,
  lastDay: string,
  required: number,
) {
  const words = RESIGNATION_NOTES[who.key]!;
  // The notice runs from the day it is given, that day counted.
  const noticeEnds = addDays(raisedOn, Math.max(required, 1) - 1);
  const early = required > 0 && lastDay < noticeEnds;
  await on(ctx, raisedOn, '18:10', () =>
    asOn(ctx, who.login, raisedOn, (s) =>
      resign(s, {
        lastDay,
        note: words.note,
        ...(early ? { releaseReason: words.early } : {}),
      }),
    ),
  );
  tally.add('resignations');
}

/** Each department's item of the checklist signed off by its own desk. */
async function signOff(
  ctx: StoryContext,
  tally: Tally,
  caseId: string,
  department: string,
  date: string,
  hhmm: string,
) {
  const view = await on(ctx, date, hhmm, () => ctx.as(HR, (s) => getExit(s, caseId)));
  const item = view.clearance?.items.find((i) => i.department === department);
  if (!item || item.status !== 'pending') return;
  const desk = DESKS[department] ?? HR;
  if (!(await ctx.hasUser(desk))) {
    tally.skip(`the ${department} sign-off: no ${desk} login`);
    return;
  }
  await on(ctx, date, hhmm, () =>
    ctx.as(desk, (s) =>
      signOffItem(s, { itemId: item.id, status: 'cleared', note: NOTES[department] ?? null }),
    ),
  );
  tally.add('clearance items signed off');
}

/** HR records the exit interview with the person, on the case's interview tab. */
async function interview(ctx: StoryContext, tally: Tally, caseId: string, date: string) {
  // Recorded already: nothing to read (opening the interview is an audited read).
  const [done] = await ctx.db
    .select({ id: exitInterviews.id })
    .from(exitInterviews)
    .where(eq(exitInterviews.caseId, caseId));
  if (done) return;
  await on(ctx, date, '15:30', async () => {
    const view = await ctx.as(HR, (s) => interviewFor(s, caseId));
    if (view.answered || !view.can.record) return;
    const answers = Object.fromEntries(
      view.questions.map((q) => [
        q.key,
        q.kind === 'rating'
          ? '4'
          : q.kind === 'yes_no'
            ? 'yes'
            : 'The work on site was good; the travel to the plant every day was long.',
      ]),
    );
    await ctx.as(HR, (s) => submitInterview(s, { caseId, answers }));
    tally.add('exit interviews recorded');
  });
}

type Renderer = Parameters<typeof runExitLetters>[1]['renderer'];

/**
 * After the last day: the person leaves (the daily job's step for one case), then HR prepares the
 * letters, the worker draws them (or the story with DEMO_STORY_RENDER) and the director signs them.
 */
async function leaveAndLetters(
  ctx: StoryContext,
  tally: Tally,
  caseId: string,
  lastDay: string,
  render: () => Promise<Renderer | null>,
) {
  const leaveDay = onOrAfter(addDays(lastDay, 1));
  if (leaveDay > ctx.today) return;
  if ((await caseRow(ctx, caseId)).stage === 'approved') {
    await on(ctx, leaveDay, '06:30', (now) => ctx.asSystem((s) => leaveOne(s, caseId, now)));
    tally.add('exits left');
  }
  const letterDay = onOrAfter(addDays(leaveDay, 1));
  if (letterDay > ctx.today || (await caseRow(ctx, caseId)).stage !== 'left') return;
  const letters = await ctx.db
    .select({ id: exitLetters.id, status: exitLetters.status, signer: exitLetters.signerUserId })
    .from(exitLetters)
    .where(eq(exitLetters.caseId, caseId));
  if (letters.length === 0) {
    const view = await on(ctx, letterDay, '11:00', () => ctx.as(HR, (s) => getExit(s, caseId)));
    if (!view.clearance?.complete) return;
    const director = (await ctx.hasUser('director')) ? await ctx.userId('director') : null;
    await on(ctx, letterDay, '11:00', async () => {
      const signers = await ctx.as(HR, (s) => signatories(s, caseId));
      const signer = signers.find((x) => x.userId === director) ?? signers[0];
      if (!signer) throw new Error('nobody may sign the letters');
      await ctx.as(HR, (s) => prepareLetters(s, { caseId, signerUserId: signer.userId }));
    });
    tally.add('letter sets prepared');
  }
  const queued = (
    await ctx.db
      .select({ status: exitLetters.status })
      .from(exitLetters)
      .where(eq(exitLetters.caseId, caseId))
  ).some((l) => l.status === 'queued' || l.status === 'waiting_for_template');
  if (queued) {
    const renderer = await render();
    if (!renderer) {
      tally.note('exit letters wait for the worker to draw them; the next deploy has them signed');
      return;
    }
    // At the story's day: the sweep asks whether the person has left by the JS clock, so with the
    // story ahead of the real date (later-clock tests) it would hold the letters back. The PDFs are
    // stored with requests signed at the real time.
    const drawnAt = ctx.clock.at(letterDay, '11:30');
    await atStoryTime(drawnAt, () =>
      runExitLetters(ctx.db, { renderer, store: realTimeStore(), now: () => drawnAt }),
    );
  }
  const signDay = onOrAfter(addDays(letterDay, 1));
  if (signDay > ctx.today) return;
  const ready = await ctx.db
    .select({ id: exitLetters.id, signer: exitLetters.signerUserId })
    .from(exitLetters)
    .where(and(eq(exitLetters.caseId, caseId), eq(exitLetters.status, 'ready')));
  const store = realTimeStore();
  for (const letter of ready) {
    await on(ctx, signDay, '12:00', () =>
      ctx.asUser(letter.signer, async (s) => {
        const [user] = await ctx.db
          .select({ name: users.name })
          .from(users)
          .where(eq(users.id, letter.signer));
        await signLetter(
          s,
          { letterId: letter.id, method: 'typed', typedName: user?.name ?? 'Authorised signatory' },
          { store },
        );
      }),
    );
    tally.add('exit letters signed');
  }
}

// ------------------------------------------------------------------------------------- Bharat

async function typeId(ctx: StoryContext, code: string): Promise<string | null> {
  const [row] = await ctx.db
    .select({ id: assetTypes.id })
    .from(assetTypes)
    .where(and(eq(assetTypes.orgId, ctx.orgId), eq(assetTypes.code, code)));
  return row?.id ?? null;
}

/** IT support registers a tool kit for the Gujarat site and issues it with a helmet; he signs. */
async function equipment(ctx: StoryContext, tally: Tally, person: PersonRef) {
  if (!(await ctx.hasUser('itsupport'))) return;
  const [held] = await ctx.db
    .select({ id: assetHoldings.id })
    .from(assetHoldings)
    .where(and(eq(assetHoldings.orgId, ctx.orgId), eq(assetHoldings.personId, person.personId)))
    .limit(1);
  const bharat = member(BHARAT.key);
  const kiran = CAST.find((m) => m.login?.key === 'itsupport');
  const from = kiran && kiran.joined > bharat.joined ? kiran.joined : bharat.joined;
  const issuedOn = onOrAfter(addDays(from, 14));
  const store = realTimeStore();
  if (!held) {
    const toolKit = await typeId(ctx, 'TOOLKIT');
    const helmet = await typeId(ctx, 'HELMET');
    if (!toolKit || !helmet) {
      tally.skip(`${bharat.name}'s equipment: the tool kit or helmet type is not in the catalogue`);
      return;
    }
    const [entity] = await ctx.db
      .select({ id: legalEntities.id })
      .from(legalEntities)
      .where(and(eq(legalEntities.orgId, ctx.orgId), eq(legalEntities.code, bharat.seat.entity)));
    const [site] = await ctx.db
      .select({ id: locations.id })
      .from(locations)
      .where(and(eq(locations.orgId, ctx.orgId), eq(locations.code, bharat.seat.location)));
    let [kit] = await ctx.db
      .select({ id: assets.id, status: assets.status })
      .from(assets)
      .where(and(eq(assets.orgId, ctx.orgId), eq(assets.tag, TOOL_KIT_TAG)));
    if (!kit) {
      await on(ctx, addDays(issuedOn, -3), '10:00', () =>
        ctx.as('itsupport', (s) =>
          createAsset(s, {
            typeId: toolKit,
            tag: TOOL_KIT_TAG,
            name: 'Demo site supervisor tool kit',
            purchaseDate: addDays(issuedOn, -10),
            locationId: site?.id ?? null,
            legalEntityId: entity?.id ?? null,
            note: 'Kept at the Gujarat site office.',
          }),
        ),
      );
      tally.add('assets registered');
      [kit] = await ctx.db
        .select({ id: assets.id, status: assets.status })
        .from(assets)
        .where(and(eq(assets.orgId, ctx.orgId), eq(assets.tag, TOOL_KIT_TAG)));
    }
    if (!kit || kit.status !== 'in_stock') {
      tally.skip(`${bharat.name}'s equipment: ${TOOL_KIT_TAG} is not in stock`);
      return;
    }
    const kitId = kit.id;
    await on(ctx, issuedOn, '11:00', () =>
      ctx.as('itsupport', (s) =>
        issueHandover(
          s,
          {
            personId: person.personId,
            issuedOn,
            note: 'Issued for the module erection at the Gujarat site.',
            items: [
              { typeId: toolKit, assetId: kitId, condition: 'good' },
              { typeId: helmet, quantity: 1, condition: 'new' },
            ],
          },
          { store },
        ),
      ),
    );
    tally.add('handovers issued');
  }
  // He signs the handover paper with his own login.
  const [unsigned] = await ctx.db
    .select({ id: assetHandovers.id })
    .from(assetHandovers)
    .where(
      and(
        eq(assetHandovers.orgId, ctx.orgId),
        eq(assetHandovers.personId, person.personId),
        eq(assetHandovers.status, 'issued'),
        eq(assetHandovers.issuedOn, issuedOn),
      ),
    );
  if (unsigned)
    await on(ctx, issuedOn, '16:00', () =>
      asOn(ctx, BHARAT.login, issuedOn, (s) =>
        signHandover(
          s,
          { handoverId: unsigned.id, method: 'typed', typedName: person.name },
          {
            store,
          },
        ),
      ),
    );
}

/** The asset clearance of the exit on the last day: equipment returned, consumables not. */
async function assetClearance(
  ctx: StoryContext,
  tally: Tally,
  caseId: string,
  personId: string,
  date: string,
) {
  const view = await on(ctx, date, '15:00', () => ctx.as(HR, (s) => clearanceView(s, personId)));
  let clearance = view.clearance;
  if (view.outstanding.length > 0 && (!clearance || clearance.status === 'approved')) {
    await on(ctx, date, '15:00', () => ctx.as(HR, (s) => openExitAssetClearance(s, caseId)));
    clearance = (await ctx.as(HR, (s) => clearanceView(s, personId))).clearance;
  }
  if (!clearance) return;
  const clearanceId = clearance.id;
  if (clearance.status === 'draft') {
    for (const line of clearance.lines.filter((l) => l.outcome === 'pending'))
      await on(ctx, date, '15:10', () =>
        ctx.as(HR, (s) =>
          setClearanceLine(s, {
            lineId: line.id,
            outcome: line.family === 'equipment' ? 'returned' : 'not_returned',
            note:
              line.family === 'equipment'
                ? 'Returned complete at the site office.'
                : 'Not returned at the exit.',
          }),
        ),
      );
    await on(ctx, date, '15:20', () => ctx.as(HR, (s) => submitClearance(s, clearanceId)));
    tally.add('asset clearances sent');
  }
  const now = (await ctx.as(HR, (s) => clearanceView(s, personId))).clearance;
  if (now?.status === 'pending') {
    await on(ctx, date, '17:00', () => ctx.as(HR_CHECKER, (s) => approveClearance(s, clearanceId)));
    tally.add('asset clearances approved');
  }
}

/** The leaver: from his own resignation to his letters. */
async function bharat(ctx: StoryContext, tally: Tally, render: () => Promise<Renderer | null>) {
  const cast = member(BHARAT.key);
  const person = await personByName(ctx, cast.name);
  if (!person) {
    tally.skip(`${cast.name} is not in the organisation`);
    return;
  }
  let kase = await caseOf(ctx, person.personId, 'resignation');
  if (!kase) {
    // A database made before exit cases existed closed his employment by a settlement alone.
    const [old] = await ctx.db
      .select({ id: settlements.id })
      .from(settlements)
      .where(and(eq(settlements.orgId, ctx.orgId), eq(settlements.personId, person.personId)))
      .limit(1);
    if (old) {
      tally.skip(
        `${cast.name}'s exit: this database already settled him without an exit case (a reset gives the new story)`,
      );
      return;
    }
  }
  await ensureOwnLogin(ctx, tally, BHARAT.login, person, cast.joined);
  await equipment(ctx, tally, person);

  const line = await timeline(ctx);
  const month = line.months[1];
  if (!month) return;
  if (!kase) {
    const lastDay = onOrAfter(`${month}-12`);
    // Notice from the day he resigns: a few days short of what the grade asks.
    const required = await noticeDaysOf(ctx, BHARAT.login, addDays(lastDay, -40));
    const served = Math.max(1, required - 5);
    const raisedOn = onOrBefore(addDays(lastDay, 1 - served));
    await resignation(ctx, tally, BHARAT, raisedOn, lastDay, required);
    kase = await caseOf(ctx, person.personId, 'resignation');
  }
  if (!kase) throw new Error('the resignation was not recorded');
  if (!untouched(tally, cast.name, kase.stage)) return;
  const caseId = kase.id;
  const raised = kase.noticeStart;
  if (kase.stage === 'pending') {
    await on(ctx, onOrAfter(addDays(raised, 1)), '11:00', () =>
      decideStep(ctx, caseId, ['director', 'manager'], 'Accepted. Thank you for your work.'),
    );
    await on(ctx, onOrAfter(addDays(raised, 3)), '15:00', () =>
      decideStep(ctx, caseId, [HR, HR_CHECKER], 'Approved with the early release he asked for.'),
    );
    tally.add('exits approved');
  }
  kase = await caseRow(ctx, caseId);
  if (!untouched(tally, cast.name, kase.stage)) return;
  if (!['approved', 'left'].includes(kase.stage) || !kase.approvedLastDay)
    throw new Error(`the resignation is ${kase.stage}`);
  const lastDay = kase.approvedLastDay;
  await signOff(ctx, tally, caseId, 'IT', onOrBefore(addDays(lastDay, -2)), '12:00');
  await signOff(ctx, tally, caseId, 'Administration', onOrBefore(addDays(lastDay, -1)), '12:00');
  await interview(ctx, tally, caseId, onOrBefore(addDays(lastDay, -1)));
  await signOff(ctx, tally, caseId, 'Finance', lastDay, '11:00');
  await signOff(ctx, tally, caseId, 'HR', lastDay, '14:00');
  // Every item of the policy's checklist, whatever its department, has its desk.
  const rest = (await ctx.as(HR, (s) => getExit(s, caseId))).clearance?.items ?? [];
  for (const item of rest.filter((i) => i.status === 'pending'))
    await signOff(ctx, tally, caseId, item.department, lastDay, '14:30');
  await assetClearance(ctx, tally, caseId, person.personId, lastDay);
  await leaveAndLetters(ctx, tally, caseId, lastDay, render);
}

// -------------------------------------------------------------------------------------- Hetal

/** Resigned a week ago, approved; finance and HR signed off; IT and administration still to do. */
async function hetal(ctx: StoryContext, tally: Tally, render: () => Promise<Renderer | null>) {
  // A week ago, with a last day in the middle of next month (earlier than her notice).
  await servingNotice(ctx, tally, render, HETAL, 7, () =>
    onOrAfter(`${addMonths(ctx.clock.month, 1)}-14`),
  );
}

/**
 * A resignation the person gives on their own exit page `daysAgo` days back, accepted by the
 * manager and approved by HR; the clearance items are signed off on the days they fall due.
 */
async function servingNotice(
  ctx: StoryContext,
  tally: Tally,
  render: () => Promise<Renderer | null>,
  who: { key: string; login: string },
  daysAgo: number,
  lastDayOf: (raisedOn: string, required: number) => string,
) {
  const cast = member(who.key);
  const person = await personByName(ctx, cast.name);
  if (!person) {
    tally.skip(`${cast.name} is not in the organisation`);
    return;
  }
  await ensureOwnLogin(ctx, tally, who.login, person, cast.joined);
  let kase = await caseOf(ctx, person.personId, 'resignation');
  if (!kase) {
    const raisedOn = onOrBefore(addDays(ctx.today, -daysAgo));
    const required = await noticeDaysOf(ctx, who.login, raisedOn);
    const lastDay = lastDayOf(raisedOn, required);
    await resignation(ctx, tally, who, raisedOn, lastDay, required);
    kase = await caseOf(ctx, person.personId, 'resignation');
  }
  if (!kase) throw new Error('the resignation was not recorded');
  if (!untouched(tally, cast.name, kase.stage)) return;
  const caseId = kase.id;
  const raised = kase.noticeStart;
  if (kase.stage === 'pending') {
    await on(ctx, onOrAfter(addDays(raised, 1)), '11:30', () =>
      decideStep(ctx, caseId, ['director', 'manager'], 'Accepted; thank you for your work.'),
    );
    await on(ctx, onOrAfter(addDays(raised, 3)), '15:30', () =>
      decideStep(ctx, caseId, [HR, HR_CHECKER], 'Approved.'),
    );
    tally.add('exits approved');
  }
  kase = await caseRow(ctx, caseId);
  if (!untouched(tally, cast.name, kase.stage)) return;
  if (!['approved', 'left'].includes(kase.stage) || !kase.approvedLastDay)
    throw new Error(`the resignation is ${kase.stage}`);
  const lastDay = kase.approvedLastDay;
  // Each step on its day, once the story's clock has reached it.
  const due = (date: string) => date <= ctx.today;
  const finance = onOrAfter(addDays(raised, 4));
  const hr = onOrAfter(addDays(raised, 5));
  if (due(finance)) await signOff(ctx, tally, caseId, 'Finance', finance, '12:00');
  if (due(hr)) await signOff(ctx, tally, caseId, 'HR', hr, '16:00');
  const it = onOrBefore(addDays(lastDay, -2));
  const admin = onOrBefore(addDays(lastDay, -1));
  if (due(it)) await signOff(ctx, tally, caseId, 'IT', it, '12:00');
  if (due(admin)) {
    await signOff(ctx, tally, caseId, 'Administration', admin, '12:00');
    await interview(ctx, tally, caseId, admin);
  }
  if (due(lastDay)) {
    const rest = (await ctx.as(HR, (s) => getExit(s, caseId))).clearance?.items ?? [];
    for (const item of rest.filter((i) => i.status === 'pending'))
      await signOff(ctx, tally, caseId, item.department, lastDay, '14:30');
    await assetClearance(ctx, tally, caseId, person.personId, lastDay);
  }
  await leaveAndLetters(ctx, tally, caseId, lastDay, render);
}

// ------------------------------------------------------------------------------ contract end

/** The fixed-term contract ends next month: HR raises the exit, which waits for approval. */
async function contractEnd(ctx: StoryContext, tally: Tally) {
  const cast = member(CONTRACT_KEY);
  const person = await personByName(ctx, cast.name);
  if (!person) {
    tally.skip(`${cast.name} is not in the organisation`);
    return;
  }
  // Once the story raised his contract end, it is the story's at whatever stage, and his record is
  // whatever it is now: nothing here touches either again.
  if (await caseOf(ctx, person.personId, 'end_of_contract')) {
    tally.add('exits kept');
    return;
  }
  // Only in the run that raises it: his contract is fixed-term on his record (the people chapter
  // records it so when it adds him; a database made before that learns it here, once).
  const [details] = await ctx.db
    .select({ type: employmentDetails.employmentType })
    .from(employmentDetails)
    .where(eq(employmentDetails.employmentId, person.employmentId));
  if (details && details.type !== 'fixed_term') {
    await today(ctx, () =>
      ctx.as(HR, (s) =>
        updateEmploymentDetails(s, person.employmentId, { employmentType: 'fixed_term' }),
      ),
    );
    tally.add('contracts recorded');
  }
  const lastDay = onOrBefore(lastDayOf(addMonths(ctx.clock.month, 1)));
  // Whether the time to the contract's end covers the grade's notice (read from the grade policy).
  const notice = await ctx.as(
    HR,
    async (s) => gradePolicy(await policyBook(s), cast.seat.grade, ctx.today).noticeDays,
  );
  const required = notice && /^\d{1,3}$/.test(notice.trim()) ? Number(notice.trim()) : 0;
  const short = required > 0 && lastDay < addDays(ctx.today, required - 1);
  await today(ctx, () =>
    ctx.as(HR, (s) =>
      raiseExit(s, {
        personId: person.personId,
        reason: 'end_of_contract',
        noticeStart: ctx.today,
        lastDay,
        release: short ? 'waiver' : 'none',
        releaseReason: short ? 'The contract ends on its agreed date.' : null,
        note: 'The fixed-term contract for the Rajasthan O&M season ends; it is not being renewed.',
      }),
    ),
  );
  tally.add('contract ends raised');
}

// -------------------------------------------------------------------------------- the chapters

function renderOnce() {
  let made: ReturnType<typeof createChromiumPdfRenderer> | null = null;
  return {
    render: async (): Promise<Renderer | null> => {
      if (process.env['DEMO_STORY_RENDER'] !== 'true') return null;
      made ??= createChromiumPdfRenderer();
      return made;
    },
    close: async () => {
      if (made) await made.close();
    },
  };
}

export const exitsChapter: Chapter = {
  key: 'exits',
  statementBudget: 2410,
  dependsOn: ['people'],
  order: ['exits approved', 'clearance items signed off', 'exits left'],
  async run(ctx, tally) {
    const renderer = renderOnce();
    try {
      await part(tally, `${member(BHARAT.key).name}'s exit`, () =>
        bharat(ctx, tally, renderer.render),
      );
      await part(tally, `${member(HETAL.key).name}'s exit`, () =>
        hetal(ctx, tally, renderer.render),
      );
      // Her whole notice: the last day is the notice's last day.
      await part(tally, `${member(POOJA.key).name}'s exit`, () =>
        servingNotice(ctx, tally, renderer.render, POOJA, 3, (raisedOn, required) =>
          onOrAfter(addDays(raisedOn, Math.max(required, 1) - 1)),
        ),
      );
      await part(tally, `${member(CONTRACT_KEY).name}'s contract end`, () =>
        contractEnd(ctx, tally),
      );
    } finally {
      await renderer.close();
    }
  },
};

/**
 * After pay: the stock check. A filed issue slip shows that the site stores gave Bharat a
 * reflective jacket on his last day for the handover walk, never entered. IT support enters it as
 * issued that day, HR clears it through the exit's own asset clearance (not returned), the second
 * HR person approves the recovery, and the payroll executive records it on the paid settlement as
 * due from him. Nobody has received it yet.
 */
/**
 * A leaver's settlement is worked out the day the exit is approved, before the story has paid the
 * earlier months of the tax year, so it cannot be computed yet. Once those months are paid HR's page
 * says something changed: the story computes its own leavers' drafts again, as HR would.
 */
async function computeLeaverDrafts(ctx: StoryContext, tally: Tally) {
  const names = CAST.filter((m) => LEAVER_KEYS.includes(m.key)).map((m) => m.name);
  const waiting = await ctx.db
    .select({ id: settlements.id })
    .from(settlements)
    .innerJoin(people, eq(people.id, settlements.personId))
    .where(
      and(
        eq(settlements.orgId, ctx.orgId),
        inArray(people.fullName, names),
        eq(settlements.status, 'draft'),
        ne(settlements.resultStatus, 'ok'),
      ),
    )
    .orderBy(settlements.lastWorkingDay, settlements.id);
  for (const { id } of waiting) {
    await ctx.as('payrollexec', (s) => recomputeSettlement(s, { id }, { now: ctx.clock.now }));
    tally.add('settlements computed again');
  }
}

export const exitsLateChapter: Chapter = {
  key: 'exitsLate',
  statementBudget: 240,
  dependsOn: ['exits', 'pay'],
  order: ['settlements computed again', 'late recoveries recorded'],
  async run(ctx, tally) {
    await part(tally, "the leavers' draft settlements", () => computeLeaverDrafts(ctx, tally));
    const cast = member(BHARAT.key);
    const person = await personByName(ctx, cast.name);
    if (!person) return;
    const kase = await caseOf(ctx, person.personId, 'resignation');
    if (!kase || kase.stage !== 'left' || !kase.approvedLastDay || !kase.settlementId) return;
    const [settlement] = await ctx.db
      .select({
        id: settlements.id,
        status: settlements.status,
        paidOn: settlements.paidOn,
        late: settlements.lateRecoveryLines,
      })
      .from(settlements)
      .where(eq(settlements.id, kase.settlementId));
    if (!settlement || settlement.status !== 'paid') {
      tally.note(`${cast.name}'s settlement is not paid yet: the stock check waits for it`);
      return;
    }
    if ((settlement.late ?? []).length > 0) {
      tally.add('late recoveries kept');
      return;
    }
    const lastDay = kase.approvedLastDay;
    const check = onOrAfter(addDays(settlement.paidOn ?? lastDay, 10));
    const recordDay = onOrAfter(addDays(check, 1));
    if (recordDay > ctx.today) {
      tally.note(`the stock check of ${cast.name}'s site is still to come`);
      return;
    }
    await part(tally, `the late recovery from ${cast.name}`, async () => {
      const jacketType = await typeId(ctx, 'HIVIS');
      if (!jacketType) throw new Error('the reflective jacket type is not in the catalogue');
      const [jacket] = await ctx.db
        .select({ id: assetHoldings.id })
        .from(assetHoldings)
        .where(
          and(
            eq(assetHoldings.orgId, ctx.orgId),
            eq(assetHoldings.personId, person.personId),
            eq(assetHoldings.typeId, jacketType),
          ),
        );
      if (!jacket) {
        // Entered as it happened: on his last day, after the clearance was approved.
        await on(ctx, lastDay, '17:30', () =>
          ctx.as('itsupport', (s) =>
            issueHandover(
              s,
              {
                personId: person.personId,
                issuedOn: lastDay,
                note: 'Issued for the handover walk round the plant; slip found at the stock check.',
                items: [{ typeId: jacketType, quantity: 1, size: 'L', condition: 'new' }],
              },
              { store: realTimeStore() },
            ),
          ),
        );
        tally.add('handovers entered late');
      }
      await assetClearance(ctx, tally, kase.id, person.personId, check);
      const [still] = await ctx.db
        .select({ late: settlements.lateRecoveryLines })
        .from(settlements)
        .where(eq(settlements.id, settlement.id));
      if ((still?.late ?? []).length > 0) return;
      await on(ctx, recordDay, '10:30', () =>
        ctx.as('payrollexec', (s) => recordLateRecovery(s, { id: settlement.id })),
      );
      tally.add('late recoveries recorded');
    });
  },
};
