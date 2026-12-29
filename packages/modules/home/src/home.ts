import { and, eq, inArray } from '@solarhr/db/orm';
import { approvalRequestSteps, users } from '@solarhr/db';
import { hasPermission, listInbox, listMyRequests, type ScopedSession } from '@solarhr/core';
import { listReports, myUnsignedHandovers } from '@solarhr/module-assets';
import { punchStatus } from '@solarhr/module-attendance';
import { expenseWork } from '@solarhr/module-expenses';
import { settlementWork } from '@solarhr/module-settlements';
import { exitWork } from '@solarhr/module-offboarding';
import { confidentialWork, helpdeskWork } from '@solarhr/module-helpdesk';
import { myTaskColumns } from '@solarhr/module-automation';
import { performanceWork } from '@solarhr/module-performance';
import {
  balancesFor,
  holidaysOfPerson,
  listLeaveRequests,
  whoIsOut,
  type BalanceView,
  type PersonHoliday,
} from '@solarhr/module-leave';
import {
  getWelcome,
  listMyAcknowledgements,
  listMyTasks,
  probationTracker,
  type WelcomeView,
} from '@solarhr/module-joining';
import { myTeam, recentPeriods } from '@solarhr/module-period-close';
import { listCases } from '@solarhr/module-onboarding';
import { myMovements } from '@solarhr/module-movements';
import { headcountAsOf } from '@solarhr/module-org';
import { celebrations } from '@solarhr/module-people';
import { myLatestPayslip } from '@solarhr/module-payroll-outputs';
import { myFilingsDue } from '@solarhr/module-statutory';
import { listRuns, refuseActor } from '@solarhr/module-payroll-run';
import { closedByHr } from './closed-by-hr';
import { dateIn, firstWord, orgDay, ownPersonOrNull, settle } from './context';
import {
  acknowledgementRows,
  groupNeeds,
  expenseRows,
  settlementRows,
  exitRows,
  onboardingRows,
  orderNeeds,
  filingRows,
  payrollRows,
  performanceRows,
  helpdeskRows,
  automationTaskRows,
  probationRows,
  taskRows,
  verificationRows,
  type NeedGroups,
  type NeedRow,
} from './pure';

/*
 * The home (ESS-01): everything one person needs at the start of the day, gathered from the
 * modules' own exported reads, each under the caller's own session, so each part already honours
 * the caller's permissions and scope. A part the person may not see is `null` and the screen
 * leaves it out. The reads run together; none of them runs once per row.
 */

export interface HomeLeaveBalance {
  code: string;
  name: string;
  availableMilli: number;
  pendingMilli: number;
}

export interface HomeNextLeave {
  requestId: string;
  typeName: string;
  fromDate: string;
  toDate: string;
  status: string;
}

export interface MyRequest {
  id: string;
  entityType: string;
  title: string;
  status: string;
  submittedAt: string;
  submittedOn: string;
  /** The step a pending request waits on, in the workflow's own words. */
  stepName: string | null;
  /** Staff closed it by hand: it reads "Closed by HR", not "Taken back". */
  closedByHr: boolean;
}

export interface HomeData {
  today: string;
  timeZone: string;
  /** First name for the greeting. */
  firstName: string;
  hasPerson: boolean;
  /** Today's punch state (null when the person cannot punch). */
  punch: {
    next: 'in' | 'out';
    firstIn: string | null;
    lastAt: string | null;
    count: number;
    /** The workplace requires a selfie: the attendance screen takes it. */
    selfieRequired: boolean;
    /** The workplace checks the location: the punch sends the device position when it has one. */
    location: boolean;
    /** The location notice is not accepted yet: the attendance screen shows it first. */
    noticeRequired: boolean;
  } | null;
  needs: NeedGroups;
  /** The same rows in order, for a phone's short list. */
  needsOrdered: NeedRow[];
  leave: { balances: HomeLeaveBalance[]; next: HomeNextLeave | null } | null;
  holidays: Pick<PersonHoliday, 'id' | 'date' | 'label' | 'kind'>[];
  requests: MyRequest[];
  /** A new employee's first days: the welcome card joining already provides. */
  welcome: {
    joiningDate: string;
    positionTitle: string;
    managerName: string | null;
    open: boolean;
  } | null;
  /** The organisation's day, for people who may see positions: seats and who is on leave today. */
  organisation: { approved: number; filled: number; open: number; onLeaveToday: number } | null;
  /**
   * The latest payslip (month, pay date, link; never the amount), or null when the person has none.
   * `afterExit`: it is a payment advice (paid after they left), and the card says so.
   */
  payslip: { month: string; payDate: string; link: string; afterExit: boolean } | null;
  /** The nearest birthdays, anniversaries and new joiners the person may see (never a birth year). */
  celebrations: HomeCelebration[] | null;
}

export type HomeCelebration = { personId: string; name: string; department: string } & (
  | { kind: 'birthday'; month: number; day: number; inDays: number }
  | { kind: 'anniversary'; years: number; on: string; inDays: number }
  | { kind: 'joiner'; joinedOn: string }
);

const UPCOMING_HOLIDAYS = 4;
const MY_REQUESTS = 6;

/** Needs from the approval inbox: one row per kind of approval, with the oldest wait and any SLA passed. */
export async function approvalNeeds(s: ScopedSession, now: Date): Promise<NeedRow[]> {
  const assigned = await listInbox(s, { limit: 500, at: now });
  // One count per request, even when it reaches the person twice (their own and by delegation).
  const items = [...new Map(assigned.map((item) => [item.requestId, item])).values()];
  const byType = new Map<string, typeof items>();
  for (const item of items)
    byType.set(item.entityType, [...(byType.get(item.entityType) ?? []), item]);
  return [...byType.entries()].map(([entityType, list]) => {
    const due = list
      .map((item) => item.slaDueAt)
      .filter((d): d is Date => d !== null)
      .sort((a, b) => a.getTime() - b.getTime())[0];
    return {
      id: `approvals:${entityType}`,
      kind: 'approvals' as const,
      entityType,
      count: list.length,
      href: `/staff/approvals?kind=${encodeURIComponent(entityType)}`,
      dueOn: due?.toISOString() ?? null,
      overdue: due ? due.getTime() < now.getTime() : false,
    };
  });
}

async function sentBackNeeds(s: ScopedSession): Promise<NeedRow[]> {
  const rows = await listMyRequests(s, { status: 'sent_back', limit: 20 });
  return rows.map((row) => ({
    id: `sent_back:${row.id}`,
    kind: 'sent_back' as const,
    entityType: row.entityType,
    count: 1,
    href: `/staff/approvals?tab=mine&request=${row.id}`,
    detail: row.title,
  }));
}

async function taskNeeds(
  s: ScopedSession,
  today: string,
  welcome: WelcomeView | null,
): Promise<NeedRow[]> {
  const mine = await listMyTasks(s);
  return taskRows(welcome?.tasks ?? [], mine.tasks, today);
}

async function acknowledgementNeeds(s: ScopedSession, today: string): Promise<NeedRow[]> {
  return acknowledgementRows((await listMyAcknowledgements(s)).policies, today);
}

async function onboardingNeeds(s: ScopedSession): Promise<NeedRow[]> {
  return onboardingRows((await listCases(s, { waitingOn: 'hr' })).cases);
}

/** At most this many legal entities are asked about (each answer reads the whole line of its period). */
const VERIFY_ENTITIES = 4;

/**
 * Verification: the person's own level of the newest ended period still open in each legal entity,
 * and the periods HR may close. A person without a team, or who cannot confirm yet, gets nothing.
 */
async function verificationNeeds(s: ScopedSession, today: string, now: Date): Promise<NeedRow[]> {
  const mayVerify = hasPermission(s.actor, 'period.verify.team');
  const mayClose = hasPermission(s.actor, 'period.close.prepare');
  // Reading the periods creates the missing ones: only for people who have something to do with them.
  if (!mayVerify && !mayClose) return [];
  const { periods } = await recentPeriods(s, { monthsBack: 2 }, { now });
  const newest = new Map<string, (typeof periods)[number]>();
  for (const p of periods) {
    if (!p.ended || p.status === 'closed' || p.status === 'ready' || newest.has(p.legalEntityId))
      continue;
    newest.set(p.legalEntityId, p);
  }
  const waiting = mayVerify ? [...newest.values()].slice(0, VERIFY_ENTITIES) : [];
  const views = [];
  for (const p of waiting) {
    views.push({ p, view: await settle(() => myTeam(s, { periodId: p.id }, { now })) });
  }
  return [
    ...views.flatMap(({ p, view }) =>
      verificationRows(
        {
          team: view ? { period: periodFact(p), group: view.group, blocked: view.blocked } : null,
          readyToClose: [],
        },
        today,
      ),
    ),
    ...verificationRows(
      {
        team: null,
        readyToClose: mayClose ? periods.filter((p) => p.status === 'ready').map(periodFact) : [],
      },
      today,
    ),
  ];
}

const periodFact = (p: {
  id: string;
  from: string;
  to: string;
  cutOffDate: string;
  status: string;
}) => ({
  id: p.id,
  from: p.from,
  to: p.to,
  cutOffDate: p.cutOffDate,
  status: p.status,
});

async function probationNeeds(s: ScopedSession, today: string): Promise<NeedRow[]> {
  // Every probation not yet decided; which are ending, due or over is judged against the page's day.
  const { items, dueSoonDays } = await probationTracker(s, {
    states: ['on_track', 'ending_soon', 'due', 'overdue'],
  });
  return probationRows(
    items,
    {
      review: hasPermission(s.actor, 'joining.probation.review'),
      decide: hasPermission(s.actor, 'joining.probation.decide'),
    },
    today,
    dueSoonDays,
  );
}

async function expenseNeeds(s: ScopedSession): Promise<NeedRow[]> {
  return expenseRows(await expenseWork(s));
}

async function settlementNeeds(s: ScopedSession, now: Date): Promise<NeedRow[]> {
  return settlementRows(await settlementWork(s, { now }));
}

async function exitNeeds(s: ScopedSession): Promise<NeedRow[]> {
  return exitRows(await exitWork(s));
}

async function performanceNeeds(s: ScopedSession): Promise<NeedRow[]> {
  return performanceRows(await performanceWork(s));
}

async function helpdeskNeeds(s: ScopedSession): Promise<NeedRow[]> {
  const help = await helpdeskWork(s);
  // Only a committee member has anything to ask of the confidential area (no query for anyone else).
  const confidential = help.committeeMember ? await settle(() => confidentialWork(s)) : null;
  return helpdeskRows({
    waitingOnMe: help.waitingOnMe,
    desk: help.desk,
    confidential: confidential ?? null,
  });
}

async function payrollNeeds(s: ScopedSession): Promise<NeedRow[]> {
  const me = s.actor.userId;
  if (!me) return [];
  const runs = await listRuns(s);
  return payrollRows(
    runs,
    me,
    {
      lock: hasPermission(s.actor, 'payroll.run.lock'),
      pay: hasPermission(s.actor, 'payroll.run.pay'),
    },
    (action, actor, who) => refuseActor(action, actor, { ...who }),
  );
}

async function filingNeeds(s: ScopedSession): Promise<NeedRow[]> {
  return filingRows(await myFilingsDue(s));
}

const CELEBRATION_ROWS = 5;

async function celebrationsPart(s: ScopedSession, today: string): Promise<HomeCelebration[]> {
  const all = await celebrations(s, { asOf: today });
  const who = (p: { personId: string; name: string; department: string }) => ({
    personId: p.personId,
    name: p.name,
    department: p.department,
  });
  const upcoming: (HomeCelebration & { inDays: number })[] = [
    ...all.birthdays.map((p) => ({
      ...who(p),
      kind: 'birthday' as const,
      month: p.month,
      day: p.day,
      inDays: p.inDays,
    })),
    ...all.anniversaries.map((p) => ({
      ...who(p),
      kind: 'anniversary' as const,
      years: p.years,
      on: p.on,
      inDays: p.inDays,
    })),
  ].sort((a, b) => a.inDays - b.inDays || a.name.localeCompare(b.name));
  const joiners: HomeCelebration[] = all.joiners.map((p) => ({
    ...who(p),
    kind: 'joiner' as const,
    joinedOn: p.joinedOn,
  }));
  return [...upcoming, ...joiners].slice(0, CELEBRATION_ROWS);
}

/** What waits on the person from assets and moves: signatures, and reports for asset staff. */
async function assetAndMoveNeeds(s: ScopedSession): Promise<NeedRow[]> {
  const handovers = await myUnsignedHandovers(s);
  const moves = await myMovements(s);
  const reports = hasPermission(s.actor, 'assets.register.manage')
    ? await listReports(s, { status: 'open' })
    : [];
  const row = (kind: NeedRow['kind'], count: number, href: string): NeedRow[] =>
    count > 0 ? [{ id: `${kind}:mine`, kind, count, href }] : [];
  return [
    ...row('asset_acknowledgement', handovers.length, '/staff/me/assets'),
    ...row('move_letter', moves.filter((m) => m.letter === 'ready').length, '/staff/me/moves'),
    ...row('asset_report', reports.length, '/staff/assets/reports'),
  ];
}

async function leavePart(
  s: ScopedSession,
  personId: string,
  today: string,
): Promise<NonNullable<HomeData['leave']>> {
  const balances = await balancesFor(s, { personId, asOf: today });
  const requests = await listLeaveRequests(s, {
    status: ['approved', 'pending'],
    from: today,
    personId,
  });
  const next = [...requests]
    .filter((r) => (r.effectiveTo ?? r.toDate) >= today)
    .sort((a, b) => a.fromDate.localeCompare(b.fromDate))[0];
  return {
    balances: balances
      .filter((b: BalanceView) => b.tracked && b.eligible)
      .map((b) => ({
        code: b.code,
        name: b.name,
        availableMilli: b.availableMilli,
        pendingMilli: b.pendingMilli,
      })),
    next: next
      ? {
          requestId: next.id,
          typeName: next.typeName,
          fromDate: next.fromDate,
          toDate: next.effectiveTo ?? next.toDate,
          status: next.status,
        }
      : null,
  };
}

async function holidaysPart(s: ScopedSession, personId: string, today: string) {
  const year = Number(today.slice(0, 4));
  const thisYear = await holidaysOfPerson(s, { personId, year });
  const nextYear = await holidaysOfPerson(s, { personId, year: year + 1 });
  return [...thisYear, ...nextYear]
    .filter((h) => h.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, UPCOMING_HOLIDAYS)
    .map((h) => ({ id: h.id, date: h.date, label: h.label, kind: h.kind }));
}

async function requestsPart(s: ScopedSession, timeZone: string): Promise<MyRequest[]> {
  const rows = await listMyRequests(s, { limit: MY_REQUESTS });
  const pending = rows.filter((r) => r.status === 'pending').map((r) => r.id);
  const steps = pending.length
    ? await s.tx
        .select({ requestId: approvalRequestSteps.requestId, name: approvalRequestSteps.name })
        .from(approvalRequestSteps)
        .where(
          and(
            eq(approvalRequestSteps.orgId, s.actor.orgId),
            inArray(approvalRequestSteps.requestId, pending),
            eq(approvalRequestSteps.status, 'active'),
          ),
        )
    : [];
  const stepOf = new Map(steps.map((x) => [x.requestId, x.name]));
  const closed = await closedByHr(s, rows);
  return rows.map((r) => ({
    id: r.id,
    entityType: r.entityType,
    title: r.title,
    status: r.status,
    submittedAt: r.submittedAt.toISOString(),
    submittedOn: dateIn(timeZone, r.submittedAt),
    stepName: stepOf.get(r.id) ?? null,
    closedByHr: closed.has(r.id),
  }));
}

async function organisationPart(
  s: ScopedSession,
  today: string,
): Promise<NonNullable<HomeData['organisation']>> {
  const headcount = await headcountAsOf(s, { asOf: today });
  const out = await settle(() => whoIsOut(s, today));
  const total = headcount.plan.total;
  return {
    approved: total.approved,
    filled: total.filled,
    open: total.open,
    onLeaveToday: out?.out.length ?? 0,
  };
}

async function punchPart(s: ScopedSession, now: Date): Promise<HomeData['punch']> {
  const status = await punchStatus(s, { now, checkIns: false });
  const first = status.punches.find((p) => p.direction === 'in');
  const last = status.punches.at(-1);
  const { notice } = status.capture;
  return {
    next: status.next,
    firstIn: first?.at ?? null,
    lastAt: last?.at ?? null,
    count: status.punches.length,
    selfieRequired: status.capture.selfie === 'required',
    // A check-out closes a day of the same kind: nothing is read for one worked from home.
    location: status.capture.location !== 'off' && !(status.next === 'out' && last?.kind === 'wfh'),
    noticeRequired: notice !== null && notice.retentionDays !== null && !notice.accepted,
  };
}

export async function loadHome(s: ScopedSession, options: { now?: Date } = {}): Promise<HomeData> {
  const day = await orgDay(s, options.now);
  const person = await ownPersonOrNull(s);
  const [name] = s.actor.userId
    ? await s.tx
        // The open rule tasks come with the name: the home sends no statement for them.
        .select({ name: users.name, ...myTaskColumns(s.actor.orgId, s.actor.userId, day.today) })
        .from(users)
        .where(and(eq(users.orgId, s.actor.orgId), eq(users.id, s.actor.userId)))
    : [];
  const welcomeView = await settle(() => getWelcome(s));
  const punch = await settle(() => punchPart(s, day.now));
  const approvals = await settle(() => approvalNeeds(s, day.now));
  const sentBack = await settle(() => sentBackNeeds(s));
  const tasks = await settle(() => taskNeeds(s, day.today, welcomeView));
  const acks = await settle(() => acknowledgementNeeds(s, day.today));
  const onboarding = await settle(() => onboardingNeeds(s));
  const payroll = await settle(() => payrollNeeds(s));
  const filings = await settle(() => filingNeeds(s));
  const leave = person ? await settle(() => leavePart(s, person.personId, day.today)) : null;
  const holidays = person ? await settle(() => holidaysPart(s, person.personId, day.today)) : null;
  const requests = await settle(() => requestsPart(s, day.timeZone));
  const organisation = await settle(() => organisationPart(s, day.today));
  const verification = await settle(() => verificationNeeds(s, day.today, day.now));
  const probation = await settle(() => probationNeeds(s, day.today));
  const expenses = await settle(() => expenseNeeds(s));
  const settlementsDue = await settle(() => settlementNeeds(s, day.now));
  const latest = person ? await settle(() => myLatestPayslip(s)) : null;
  const celebrationRows = await settle(() => celebrationsPart(s, day.today));
  const assetMoves = await settle(() => assetAndMoveNeeds(s));
  const exits = await settle(() => exitNeeds(s));
  const performance = await settle(() => performanceNeeds(s));
  const help = await settle(() => helpdeskNeeds(s));
  // The card shows the month, that the slip is ready and the pay date, never the amount.
  const payslip = latest
    ? {
        month: latest.month,
        payDate: latest.payDate,
        link: latest.link,
        afterExit: latest.afterExit,
      }
    : null;
  const rows = [
    ...(approvals ?? []),
    ...(sentBack ?? []),
    ...(tasks ?? []),
    ...(acks ?? []),
    ...(onboarding ?? []),
    ...(payroll ?? []),
    ...(filings ?? []),
    ...(verification ?? []),
    ...(probation ?? []),
    ...(expenses ?? []),
    ...(assetMoves ?? []),
    ...(settlementsDue ?? []),
    ...(exits ?? []),
    ...(performance ?? []),
    ...(help ?? []),
    ...(name
      ? automationTaskRows({
          open: name.tasksOpen,
          overdue: name.tasksOverdue,
          nextDue: name.tasksNextDue,
        })
      : []),
  ];
  return {
    today: day.today,
    timeZone: day.timeZone,
    firstName: firstWord(person?.fullName ?? name?.name ?? ''),
    hasPerson: person !== null,
    punch,
    needs: groupNeeds(rows),
    needsOrdered: orderNeeds(rows),
    leave,
    holidays: holidays ?? [],
    requests: requests ?? [],
    welcome:
      welcomeView && welcomeView.joined && welcomeView.open
        ? {
            joiningDate: welcomeView.joining.date,
            positionTitle: welcomeView.joiner.positionTitle,
            managerName: welcomeView.manager?.name ?? null,
            open: welcomeView.open,
          }
        : null,
    organisation,
    payslip,
    celebrations: celebrationRows,
  };
}
