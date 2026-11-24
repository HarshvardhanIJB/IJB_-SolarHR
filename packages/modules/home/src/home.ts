import { and, eq, inArray } from '@solarhr/db/orm';
import { approvalRequestSteps, users } from '@solarhr/db';
import { hasPermission, listInbox, listMyRequests, type ScopedSession } from '@solarhr/core';
import { punchStatus } from '@solarhr/module-attendance';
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
  type WelcomeView,
} from '@solarhr/module-joining';
import { listCases } from '@solarhr/module-onboarding';
import { headcountAsOf } from '@solarhr/module-org';
import { listRuns, refuseActor } from '@solarhr/module-payroll-run';
import { dateIn, firstWord, orgDay, ownPersonOrNull, settle } from './context';
import { groupNeeds, isPast, orderNeeds, type NeedGroups, type NeedRow } from './pure';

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
  /** A slot for the latest payslip: payroll outputs fill it in when its own-payslip read exists. */
  payslip: null;
}

const UPCOMING_HOLIDAYS = 4;
const MY_REQUESTS = 6;
const TASK_ROWS = 5;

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
  const rows: NeedRow[] = [];
  for (const task of welcome?.tasks ?? []) {
    if (task.status !== 'open') continue;
    rows.push({
      id: `joining_task:${task.id}`,
      kind: 'joining_task',
      count: 1,
      href: '/staff/welcome',
      dueOn: task.dueDate,
      overdue: task.overdue,
      detail: task.title,
    });
  }
  const mine = await listMyTasks(s);
  for (const task of mine.tasks) {
    if (task.status !== 'open') continue;
    rows.push({
      id: `joining_task:${task.id}`,
      kind: 'joining_task',
      count: 1,
      href: '/staff/joining/tasks',
      dueOn: task.dueDate,
      overdue: task.overdue || isPast(task.dueDate, today),
      detail: `${task.joinerName}: ${task.title}`,
    });
  }
  return orderNeeds(rows).slice(0, TASK_ROWS);
}

async function acknowledgementNeeds(s: ScopedSession, today: string): Promise<NeedRow[]> {
  const { policies } = await listMyAcknowledgements(s);
  const open = policies.filter((p) => p.status !== 'signed');
  if (open.length === 0) return [];
  const due = open
    .map((p) => p.dueDate)
    .filter((d): d is string => d !== null)
    .sort()[0];
  return [
    {
      id: 'acknowledgement:policies',
      kind: 'acknowledgement',
      count: open.length,
      href: '/staff/welcome',
      dueOn: due ?? null,
      overdue: open.some((p) => p.overdue) || isPast(due, today),
      detail: open.length === 1 ? open[0]!.policyTitle : null,
    },
  ];
}

async function onboardingNeeds(s: ScopedSession): Promise<NeedRow[]> {
  const { cases } = await listCases(s, { waitingOn: 'hr' });
  if (cases.length === 0) return [];
  return [
    {
      id: 'onboarding:desk',
      kind: 'onboarding',
      count: cases.length,
      href: '/staff/hiring/onboarding',
      overdue: cases.some((c) => c.overdue),
    },
  ];
}

/**
 * Payroll stages that are not approvals: the run waits for someone to lock it, or to record the
 * payment. Verify and approve arrive as approvals in the inbox already. The engine's own rule on who
 * may act (never the person who acted just before) is applied.
 */
async function payrollNeeds(s: ScopedSession): Promise<NeedRow[]> {
  const me = s.actor.userId;
  if (!me) return [];
  const runs = await listRuns(s);
  const rows: NeedRow[] = [];
  for (const run of runs) {
    const action =
      run.status === 'approved' && hasPermission(s.actor, 'payroll.run.lock')
        ? 'lock'
        : run.status === 'locked' && hasPermission(s.actor, 'payroll.run.pay')
          ? 'pay'
          : null;
    if (!action) continue;
    if (refuseActor(action, me, { ...run.actorIds }) !== null) continue;
    rows.push({
      id: `payroll_stage:${run.id}:${action}`,
      kind: 'payroll_stage',
      count: 1,
      href: `/staff/payroll/runs/${run.id}`,
      dueOn: run.payDate,
      detail: run.groupName,
      params: { action },
    });
  }
  return rows;
}

async function leavePart(
  s: ScopedSession,
  personId: string,
  today: string,
): Promise<NonNullable<HomeData['leave']>> {
  const [balances, requests] = await Promise.all([
    balancesFor(s, { personId, asOf: today }),
    listLeaveRequests(s, { status: ['approved', 'pending'], from: today, personId }),
  ]);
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
  const [thisYear, nextYear] = await Promise.all([
    holidaysOfPerson(s, { personId, year }),
    holidaysOfPerson(s, { personId, year: year + 1 }),
  ]);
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
  return rows.map((r) => ({
    id: r.id,
    entityType: r.entityType,
    title: r.title,
    status: r.status,
    submittedAt: r.submittedAt.toISOString(),
    submittedOn: dateIn(timeZone, r.submittedAt),
    stepName: stepOf.get(r.id) ?? null,
  }));
}

async function organisationPart(
  s: ScopedSession,
  today: string,
): Promise<NonNullable<HomeData['organisation']>> {
  const [headcount, out] = await Promise.all([
    headcountAsOf(s, { asOf: today }),
    settle(() => whoIsOut(s, today)),
  ]);
  const total = headcount.plan.total;
  return {
    approved: total.approved,
    filled: total.filled,
    open: total.open,
    onLeaveToday: out?.out.length ?? 0,
  };
}

async function punchPart(s: ScopedSession, now: Date): Promise<HomeData['punch']> {
  const status = await punchStatus(s, { now });
  const first = status.punches.find((p) => p.direction === 'in');
  const last = status.punches.at(-1);
  return {
    next: status.next,
    firstIn: first?.at ?? null,
    lastAt: last?.at ?? null,
    count: status.punches.length,
    selfieRequired: status.capture.selfie === 'required',
    location: status.capture.location !== 'off',
  };
}

export async function loadHome(s: ScopedSession, options: { now?: Date } = {}): Promise<HomeData> {
  const day = await orgDay(s, options.now);
  const person = await ownPersonOrNull(s);
  const [name] = s.actor.userId
    ? await s.tx
        .select({ name: users.name })
        .from(users)
        .where(and(eq(users.orgId, s.actor.orgId), eq(users.id, s.actor.userId)))
    : [];
  const welcomeView = await settle(() => getWelcome(s));
  const [
    punch,
    approvals,
    sentBack,
    tasks,
    acks,
    onboarding,
    payroll,
    leave,
    holidays,
    requests,
    organisation,
  ] = await Promise.all([
    settle(() => punchPart(s, day.now)),
    settle(() => approvalNeeds(s, day.now)),
    settle(() => sentBackNeeds(s)),
    settle(() => taskNeeds(s, day.today, welcomeView)),
    settle(() => acknowledgementNeeds(s, day.today)),
    settle(() => onboardingNeeds(s)),
    settle(() => payrollNeeds(s)),
    person ? settle(() => leavePart(s, person.personId, day.today)) : Promise.resolve(null),
    person ? settle(() => holidaysPart(s, person.personId, day.today)) : Promise.resolve(null),
    settle(() => requestsPart(s, day.timeZone)),
    settle(() => organisationPart(s, day.today)),
  ]);
  const rows = [
    ...(approvals ?? []),
    ...(sentBack ?? []),
    ...(tasks ?? []),
    ...(acks ?? []),
    ...(onboarding ?? []),
    ...(payroll ?? []),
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
    payslip: null,
  };
}
