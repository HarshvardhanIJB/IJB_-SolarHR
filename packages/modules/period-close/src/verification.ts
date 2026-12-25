import { and, eq, inArray, isNull } from '@solarhr/db/orm';
import {
  legalEntities,
  people,
  periodCloseConfirmations,
  periodCloseSettings,
  periodClosePeriods,
  periodCloseSendBacks,
  periodCloseSignoffs,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  notify,
  type ScopedSession,
} from '@solarhr/core';
import { dayCodesFor, type DailyRecord } from '@solarhr/module-attendance';
import { lossOfPay } from '@solarhr/module-leave';
import { loadSummaries, personCondition } from '@solarhr/module-people';
import { AUDIT } from './constants';
import {
  actorPerson,
  can,
  namesOf,
  requirePerson,
  require_,
  today as orgDate,
  trustedSession,
} from './context';
import { now as clockNow } from './clock';
import { periodCloseEvents } from './events';
import { periodClosePermissions as p } from './permissions';
import { getPeriod, materialisePeriods, periodRow, type PeriodRow } from './periods';
import { HR_GROUP, diffDays, isVerifying, type GroupState, type PeriodStatus } from './pure';
import {
  loadPeriodState,
  settleStatusOf,
  summariesFor,
  unresolvedFor,
  type DaySummary,
  type Issue,
  type MemberState,
  type PeriodState,
} from './state';

/*
 * Verification up the reporting line (ATT-06). A manager sees their direct reports with a summary
 * per person and everything unresolved, opens a person's days, sends someone back to regularise,
 * then confirms the team; the manager above sees the level below as confirmed or not and confirms
 * in turn; HR sees the whole line and confirms for people nobody above can confirm, or on a
 * manager's behalf with a reason. A sign-off is its own record with a fingerprint of the daily
 * records it covered: when one person's days change, only that person needs confirming again.
 */

type Opts = { now?: Date };

const periodOf = periodRow;

export interface PeriodListItem {
  id: string;
  legalEntityId: string;
  from: string;
  to: string;
  cutOffDate: string;
  status: PeriodStatus;
  ended: boolean;
  /** The legal entity's name, so a picker can tell periods of the same dates apart. */
  legalEntityName?: string;
}

/**
 * Recent and current periods of every legal entity with a cycle, newest first, for the pickers. A
 * period is created the first time somebody needs it. Needs any verification, period or overtime permission.
 */
export async function recentPeriods(
  s: ScopedSession,
  input: { monthsBack?: number } = {},
  options: Opts = {},
): Promise<{ today: string; periods: PeriodListItem[]; preferredEntityIds: string[] }> {
  if (
    !can(s, p['period.verify.team']) &&
    !can(s, p['period.verify.line']) &&
    !can(s, p['period.period.read']) &&
    !can(s, p['period.overtime.read'])
  )
    throw new AccessDeniedError();
  const t = trustedSession(s);
  const at = options.now ?? clockNow();
  const today = await orgDate(s, at);
  const back = Math.min(24, Math.max(1, input.monthsBack ?? 6));
  const cycles = await t.tx
    .selectDistinct({ id: periodCloseSettings.legalEntityId })
    .from(periodCloseSettings)
    .where(eq(periodCloseSettings.orgId, s.actor.orgId))
    // A fixed order: periods are created (and locked) entity by entity, so two requests never wait on each other.
    .orderBy(periodCloseSettings.legalEntityId);
  let entities = cycles;
  // The legal entities the viewer's own people work in, the one with most people first: what a screen
  // opens on. HR sees every entity, in the order of their codes.
  let preferred: string[] = [];
  if (!can(s, p['period.period.read']) && !can(s, p['period.verify.line'])) {
    // A manager sees the periods of the legal entities their team works in; an employee, their own.
    const me = await actorPerson(s);
    const own = new Set<string>();
    const team = new Map<string, Set<string>>();
    for (const permission of [p['period.overtime.read'], 'attendance.record.read']) {
      if (!can(s, permission)) continue;
      for (const x of await loadSummaries(t, await personCondition(s, permission))) {
        if (!x.legalEntityId) continue;
        own.add(x.legalEntityId);
        if (x.personId === me?.personId) continue;
        const set = team.get(x.legalEntityId) ?? new Set<string>();
        set.add(x.personId);
        team.set(x.legalEntityId, set);
      }
    }
    entities = cycles.filter((c) => own.has(c.id));
    // Entities of the viewer's team first (most people first, then by id for a fixed order); a viewer
    // with nobody under them is left with their own entity.
    preferred = [...team.entries()]
      .sort((x, y) => y[1].size - x[1].size || x[0].localeCompare(y[0]))
      .map(([id]) => id)
      .filter((id) => entities.some((e) => e.id === id));
    if (preferred.length === 0) preferred = entities.map((e) => e.id);
  } else {
    const codes = await t.tx
      .select({ id: legalEntities.id, code: legalEntities.code })
      .from(legalEntities)
      .where(eq(legalEntities.orgId, s.actor.orgId))
      .orderBy(legalEntities.code);
    preferred = codes.filter((c) => cycles.some((e) => e.id === c.id)).map((c) => c.id);
  }
  const nameOf = new Map(
    (
      await t.tx
        .select({ id: legalEntities.id, name: legalEntities.legalName })
        .from(legalEntities)
        .where(eq(legalEntities.orgId, s.actor.orgId))
    ).map((e) => [e.id, e.name]),
  );
  const out: PeriodListItem[] = [];
  const startDate = new Date(`${today}T00:00:00Z`);
  startDate.setUTCMonth(startDate.getUTCMonth() - back);
  const from = startDate.toISOString().slice(0, 10);
  for (const entity of entities) {
    const rows = await materialisePeriods(t, { legalEntityId: entity.id, from, to: today });
    for (const row of rows) {
      out.push({
        id: row.id,
        legalEntityId: row.legalEntityId,
        from: row.fromDate,
        to: row.toDate,
        cutOffDate: row.cutOffDate,
        status: row.status as PeriodStatus,
        ended: today > row.toDate,
        legalEntityName: nameOf.get(row.legalEntityId) ?? '',
      });
    }
  }
  // Newest first; periods of the same dates in the order of the viewer's entities (never by id alone).
  const rank = (id: string) => {
    const i = preferred.indexOf(id);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  out.sort(
    (a, b) =>
      b.from.localeCompare(a.from) ||
      rank(a.legalEntityId) - rank(b.legalEntityId) ||
      a.legalEntityId.localeCompare(b.legalEntityId),
  );
  return { today, periods: out, preferredEntityIds: preferred };
}

// ---------------------------------------------------------------------------------------------
// Views

export interface MemberView {
  personId: string;
  fullName: string;
  employeeCode: string | null;
  title: string | null;
  department: string | null;
  state: MemberState;
  confirmedAt: string | null;
  confirmedByName: string | null;
  onBehalf: boolean;
  sentBack: boolean;
  /** Joined or left inside the period. */
  joined: boolean;
  left: boolean;
  summary: DaySummary;
  issues: Issue[];
}

export interface GroupView {
  key: string;
  managerPersonId: string | null;
  managerName: string | null;
  managerTitle: string | null;
  parentKey: string | null;
  childKeys: string[];
  state: GroupState;
  confirmed: number;
  stale: number;
  unconfirmed: number;
  total: number;
  blockedBy: string[];
  signedAt: string | null;
  signedByName: string | null;
  onBehalf: boolean;
  issueCount: number;
  members: { personId: string; fullName: string; state: MemberState }[];
}

export interface TeamView {
  period: PeriodListItem;
  today: string;
  /** The caller's own group: null when nobody reports to them. */
  group: {
    key: string;
    state: GroupState;
    confirmed: number;
    stale: number;
    unconfirmed: number;
    total: number;
  } | null;
  members: MemberView[];
  /** The level below: groups whose managers report to the caller. */
  below: GroupView[];
  /** Who confirms the caller's own attendance. */
  confirmer: { personId: string | null; name: string | null; hr: boolean };
  canSign: boolean;
  /** Why the caller cannot confirm yet, or null when they can. */
  blocked: 'not_ended' | 'closed' | 'waiting_for_below' | 'nothing_to_confirm' | 'no_team' | null;
}

const periodItem = (row: PeriodRow, today: string): PeriodListItem => ({
  id: row.id,
  legalEntityId: row.legalEntityId,
  from: row.fromDate,
  to: row.toDate,
  cutOffDate: row.cutOffDate,
  status: row.status as PeriodStatus,
  ended: today > row.toDate,
});

function groupView(
  state: PeriodState,
  key: string,
  issueCount: number,
  signers: ReadonlyMap<string, string>,
): GroupView {
  const g = state.line.groups.find((x) => x.key === key)!;
  const progress = state.progress.get(key)!;
  const members = g.members
    .map((id) => state.personById.get(id)!)
    .sort((a, b) => a.fullName.localeCompare(b.fullName))
    .map((m) => ({
      personId: m.personId,
      fullName: m.fullName,
      state: state.memberState.get(m.personId) ?? 'unconfirmed',
    }));
  // The latest confirmation among the members.
  let latest: { at: Date; by: string; behalf: boolean } | null = null;
  for (const id of g.members) {
    const c = state.confirmations.get(id);
    if (c && state.memberState.get(id) === 'confirmed' && (!latest || c.signedAt > latest.at)) {
      latest = { at: c.signedAt, by: c.signedBy, behalf: c.kind === 'hr_on_behalf' };
    }
  }
  return {
    key,
    managerPersonId: g.managerPersonId,
    managerName: g.managerPersonId ? (state.names.get(g.managerPersonId) ?? null) : null,
    managerTitle: g.managerPersonId
      ? (state.personById.get(g.managerPersonId)?.title ?? null)
      : null,
    parentKey: g.parentKey,
    childKeys: g.childKeys,
    state: progress.state,
    confirmed: progress.confirmed,
    stale: progress.stale,
    unconfirmed: progress.unconfirmed,
    total: progress.total,
    blockedBy: progress.blockedBy,
    signedAt: latest ? latest.at.toISOString() : null,
    signedByName: latest ? (signers.get(latest.by) ?? null) : null,
    onBehalf: latest?.behalf ?? false,
    issueCount,
    members,
  };
}

/** Names of users (signers) by user id, through their person record. */
async function signerNames(
  t: ScopedSession,
  userIds: readonly string[],
): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const rows = await t.tx
    .select({ userId: people.userId, name: people.fullName })
    .from(people)
    .where(and(eq(people.orgId, t.actor.orgId), inArray(people.userId, [...new Set(userIds)])));
  return new Map(rows.filter((r) => r.userId).map((r) => [r.userId as string, r.name]));
}

/** The caller's team for a period: their direct reports, what is unresolved, and the level below. */
export async function myTeam(
  s: ScopedSession,
  input: { periodId: string },
  options: Opts = {},
): Promise<TeamView> {
  require_(s, p['period.verify.team']);
  const at = options.now ?? clockNow();
  const t = trustedSession(s);
  const me = await requirePerson(s);
  const period = await periodOf(s, input.periodId);
  const state = await loadPeriodState(t, period, at);
  await settleStatusOf(t, state);
  const own = state.line.groups.find((g) => g.key === me.personId) ?? null;
  const signers = await signerNames(
    t,
    [...state.confirmations.values()].map((c) => c.signedBy),
  );
  const summaryIds = own ? own.members : [];
  const summaries = await summariesFor(t, state, summaryIds, at);
  const issues = await unresolvedFor(t, state, own ? own.members : []);
  const issuesBy = new Map<string, Issue[]>();
  for (const issue of issues) {
    const list = issuesBy.get(issue.personId) ?? [];
    list.push(issue);
    issuesBy.set(issue.personId, list);
  }
  const members: MemberView[] = (own ? own.members : [])
    .map((id) => state.personById.get(id)!)
    .sort((a, b) => a.fullName.localeCompare(b.fullName))
    .map((m) => {
      const c = state.confirmations.get(m.personId);
      return {
        personId: m.personId,
        fullName: m.fullName,
        employeeCode: m.employeeCode,
        title: m.title,
        department: m.department,
        state: state.memberState.get(m.personId) ?? 'unconfirmed',
        confirmedAt: c ? c.signedAt.toISOString() : null,
        confirmedByName: c ? (signers.get(c.signedBy) ?? null) : null,
        onBehalf: c?.kind === 'hr_on_behalf',
        sentBack: state.sentBack.has(m.personId),
        joined: m.employedFrom > period.fromDate,
        left: m.employedTo !== null && m.employedTo < period.toDate,
        summary: summaries.get(m.personId)!,
        issues: issuesBy.get(m.personId) ?? [],
      };
    });
  const progress = own ? state.progress.get(own.key)! : null;
  const status = period.status as PeriodStatus;
  const confirmable = own ? own.members.filter((id) => id !== me.personId) : [];
  const pending = confirmable.filter((id) => state.memberState.get(id) !== 'confirmed');
  let blocked: TeamView['blocked'] = null;
  if (!own || own.members.length === 0) blocked = 'no_team';
  else if (status === 'closed') blocked = 'closed';
  else if (!state.ended) blocked = 'not_ended';
  else if (progress!.blockedBy.length > 0) blocked = 'waiting_for_below';
  else if (pending.length === 0) blocked = 'nothing_to_confirm';
  const belowKeys = own ? own.childKeys : [];
  const belowIssues = await unresolvedFor(
    t,
    state,
    belowKeys.flatMap((k) => state.line.groups.find((g) => g.key === k)?.members ?? []),
  );
  const below = belowKeys.map((key) => {
    const g = state.line.groups.find((x) => x.key === key)!;
    return groupView(
      state,
      key,
      belowIssues.filter((i) => g.members.includes(i.personId)).length,
      signers,
    );
  });
  const confirmerKey = state.line.groupOf[me.personId] ?? HR_GROUP;
  const confirmerGroup = state.line.groups.find((g) => g.key === confirmerKey);
  return {
    period: periodItem(period, state.today),
    today: state.today,
    group:
      own && progress
        ? {
            key: own.key,
            state: progress.state,
            confirmed: progress.confirmed,
            stale: progress.stale,
            unconfirmed: progress.unconfirmed,
            total: progress.total,
          }
        : null,
    members,
    below,
    confirmer: {
      personId: confirmerGroup?.managerPersonId ?? null,
      name: confirmerGroup?.managerPersonId
        ? (state.names.get(confirmerGroup.managerPersonId) ?? null)
        : null,
      // Nobody up the line can confirm them, so HR does. False for someone who is not in the period.
      hr: state.line.groupOf[me.personId] === HR_GROUP,
    },
    canSign: blocked === null && isVerifyingOrStartable(status),
    blocked,
  };
}

const isVerifyingOrStartable = (status: PeriodStatus): boolean =>
  status === 'open' || isVerifying(status);

export interface LineView {
  period: PeriodListItem;
  today: string;
  /** Days to the cut-off: negative once it has passed. */
  daysToCutOff: number;
  overdue: boolean;
  totals: { people: number; confirmed: number; stale: number; unconfirmed: number };
  groups: GroupView[];
  /** Groups whose own manager has to act now: nothing below holds them up. */
  stuckAt: string[];
  allConfirmed: boolean;
}

/** The whole reporting line for a period: who has confirmed, who has not and where it is stuck. */
export async function lineOverview(
  s: ScopedSession,
  input: { periodId: string },
  options: Opts = {},
): Promise<LineView> {
  if (!can(s, p['period.verify.line']) && !can(s, p['period.period.read']))
    throw new AccessDeniedError();
  const at = options.now ?? clockNow();
  const t = trustedSession(s);
  const period = await periodOf(s, input.periodId);
  const state = await loadPeriodState(t, period, at);
  await settleStatusOf(t, state);
  const issues = await unresolvedFor(
    t,
    state,
    state.people.map((x) => x.personId),
  );
  const signers = await signerNames(
    t,
    [...state.confirmations.values()].map((c) => c.signedBy),
  );
  const groups = state.line.groups.map((g) => {
    return groupView(
      state,
      g.key,
      issues.filter((i) => g.members.includes(i.personId)).length,
      signers,
    );
  });
  const stuckAt = groups
    .filter(
      (g) =>
        (g.state === 'ready' || g.state === 'partial') && g.blockedBy.length === 0 && g.total > 0,
    )
    .map((g) => g.key);
  let confirmed = 0;
  let stale = 0;
  let unconfirmed = 0;
  for (const m of state.memberState.values()) {
    if (m === 'confirmed') confirmed += 1;
    else if (m === 'stale') stale += 1;
    else unconfirmed += 1;
  }
  const daysToCutOff = diffDays(state.today, period.cutOffDate);
  return {
    period: periodItem(state.period, state.today),
    today: state.today,
    daysToCutOff,
    overdue: daysToCutOff < 0 && !state.allConfirmed,
    totals: { people: state.people.length, confirmed, stale, unconfirmed },
    groups,
    stuckAt,
    allConfirmed: state.allConfirmed,
  };
}

// ---------------------------------------------------------------------------------------------
// One person's days

export interface DayRow {
  date: string;
  status: string;
  dayType: string;
  holidayLabel: string | null;
  expectedMinutes: number;
  workedMinutes: number;
  lateMinutes: number;
  earlyMinutes: number;
  firstInAt: string | null;
  lastOutAt: string | null;
  flags: string[];
  /** The company's code for the day; null while it has saved none. */
  code: { code: string; name: string } | null;
  /** Loss of pay recorded for the day (thousandths of a day). */
  lopMilli: number;
  issues: Issue[];
}

async function assertCanSee(s: ScopedSession, state: PeriodState, personId: string): Promise<void> {
  if (!state.personById.has(personId)) throw new NotFoundError();
  if (
    can(s, p['period.verify.line']) ||
    can(s, p['period.verify.behalf']) ||
    can(s, p['period.period.read'])
  )
    return;
  if (can(s, p['period.verify.team'])) {
    const me = await requirePerson(s);
    if (state.line.groupOf[personId] === me.personId) return;
  }
  throw new NotFoundError();
}

/** One person's days in the period, with what is unresolved on each. Their confirmer and HR may open it. */
export async function personDays(
  s: ScopedSession,
  input: { periodId: string; personId: string },
  options: Opts = {},
): Promise<{
  person: { personId: string; fullName: string; employeeCode: string | null; title: string | null };
  period: PeriodListItem;
  state: MemberState;
  summary: DaySummary;
  days: DayRow[];
}> {
  if (
    !can(s, p['period.verify.team']) &&
    !can(s, p['period.verify.line']) &&
    !can(s, p['period.verify.behalf']) &&
    !can(s, p['period.period.read'])
  )
    throw new AccessDeniedError();
  const at = options.now ?? clockNow();
  const t = trustedSession(s);
  const period = await periodOf(s, input.periodId);
  const state = await loadPeriodState(t, period, at);
  await assertCanSee(s, state, input.personId);
  const person = state.personById.get(input.personId)!;
  const issues = await unresolvedFor(t, state, [input.personId]);
  const lop = await lossOfPay(t, {
    from: period.fromDate,
    to: period.toDate,
    personIds: [input.personId],
  });
  const lopBy = new Map<string, number>();
  for (const d of lop.days) lopBy.set(d.workDate, (lopBy.get(d.workDate) ?? 0) + d.milliDays);
  for (const r of lop.reversalsOfDays)
    lopBy.set(r.originalWorkDate, (lopBy.get(r.originalWorkDate) ?? 0) - r.milliDays);
  const summaries = await summariesFor(t, state, [input.personId], at);
  const codes = await dayCodesFor(t, {
    personIds: [input.personId],
    from: period.fromDate,
    to: period.toDate,
  });
  const codeOf = (r: DailyRecord): DayRow['code'] => {
    const found = codes?.of(input.personId, r.workDate, r);
    return found ? { code: found.code, name: found.name } : null;
  };
  const days = (state.records.get(input.personId) ?? []).map((r): DayRow => ({
    date: r.workDate,
    status: r.status,
    dayType: r.dayType,
    holidayLabel: r.holidayLabel,
    expectedMinutes: r.expectedMinutes,
    workedMinutes: r.workedMinutes,
    lateMinutes: r.lateMinutes,
    earlyMinutes: r.earlyMinutes,
    firstInAt: r.firstInAt ? r.firstInAt.toISOString() : null,
    lastOutAt: r.lastOutAt ? r.lastOutAt.toISOString() : null,
    flags: r.flags,
    code: codeOf(r),
    lopMilli: Math.max(0, lopBy.get(r.workDate) ?? 0),
    issues: issues.filter((i) => i.date === r.workDate),
  }));
  return {
    person: {
      personId: person.personId,
      fullName: person.fullName,
      employeeCode: person.employeeCode,
      title: person.title,
    },
    period: periodItem(period, state.today),
    state: state.memberState.get(input.personId) ?? 'unconfirmed',
    summary: summaries.get(input.personId)!,
    days,
  };
}

// ---------------------------------------------------------------------------------------------
// Acting

export interface SignOffInput {
  periodId: string;
  /** A manager's person id or `hr`. Omitted: the caller's own team. */
  groupKey?: string | undefined;
  /** Required (5 to 500 characters) when confirming on a manager's behalf. */
  reason?: string | undefined;
}

export interface SignOffResult {
  signoffId: string;
  groupKey: string;
  kind: 'manager' | 'hr' | 'hr_on_behalf';
  covered: number;
  status: PeriodStatus;
}

/**
 * Confirms a group: every member not yet confirmed (or whose confirmation went stale) is covered
 * by one sign-off carrying a fingerprint of their days. A manager confirms their own team, after
 * the level below is confirmed; HR confirms the HR group, or any group on its manager's behalf
 * with a reason. Nobody confirms their own days.
 */
export async function signOff(
  s: ScopedSession,
  input: SignOffInput,
  options: Opts = {},
): Promise<SignOffResult> {
  const at = options.now ?? clockNow();
  const t = trustedSession(s);
  // HR may hold no person record; a manager always does.
  const me = await actorPerson(s);
  const key = input.groupKey ?? me?.personId;
  // The right to act comes first: an employee is refused, not told the period does not exist.
  let kind: SignOffResult['kind'];
  if (me && key === me.personId) {
    require_(s, p['period.verify.team']);
    kind = 'manager';
  } else if (key === HR_GROUP) {
    require_(s, p['period.verify.behalf']);
    kind = 'hr';
  } else {
    require_(s, p['period.verify.behalf']);
    kind = 'hr_on_behalf';
  }
  if (!key) throw new NotFoundError('errors.periodClose.noPerson');
  const period = await periodOf(s, input.periodId);
  if (period.status === 'closed') throw new ConflictError('errors.periodClose.periodClosed');
  const state = await loadPeriodState(t, period, at);
  if (!state.ended) throw new ConflictError('errors.periodClose.notEnded');
  const group = state.line.groups.find((g) => g.key === key);
  if (!group) throw new NotFoundError();
  const reason = (input.reason ?? '').trim();
  if (kind === 'hr_on_behalf' && (reason.length < 5 || reason.length > 500))
    throw new ValidationError('errors.periodClose.reasonLength');

  const progress = state.progress.get(key)!;
  // In turn: a manager confirms after the level below. HR acting for a manager can unstick the line
  // with a reason; the pre-close checks still list whatever stays unconfirmed.
  if (kind !== 'hr_on_behalf' && progress.blockedBy.length > 0)
    throw new ConflictError('errors.periodClose.levelBelowOpen');

  const covered = group.members.filter(
    (id) => id !== me?.personId && state.memberState.get(id) !== 'confirmed',
  );
  if (covered.length === 0) throw new ConflictError('errors.periodClose.nothingToConfirm');

  if (period.status === 'open') {
    await t.tx
      .update(periodClosePeriods)
      .set({ status: 'verification', updatedAt: new Date() })
      .where(eq(periodClosePeriods.id, period.id));
    await s.audit({
      action: 'period_close.period.status',
      entityType: AUDIT.period,
      entityId: period.id,
      before: { status: 'open' },
      after: { status: 'verification' },
    });
    state.period = { ...state.period, status: 'verification' };
  }

  const [signoff] = await t.tx
    .insert(periodCloseSignoffs)
    .values({
      orgId: s.actor.orgId,
      periodId: period.id,
      groupKey: key,
      kind,
      signedBy: s.actor.userId!,
      reason: kind === 'hr_on_behalf' ? reason : null,
      signedAt: at,
    })
    .returning();
  await t.tx.insert(periodCloseConfirmations).values(
    covered.map((personId) => ({
      orgId: s.actor.orgId,
      signoffId: signoff!.id,
      periodId: period.id,
      personId,
      // No `createdAt`: the database stamps it, and the latest confirmation of a person wins.
      fingerprint: state.fingerprints.get(personId)!,
    })),
  );
  await t.tx
    .update(periodCloseSendBacks)
    .set({ resolvedAt: at })
    .where(
      and(
        eq(periodCloseSendBacks.orgId, s.actor.orgId),
        eq(periodCloseSendBacks.periodId, period.id),
        inArray(periodCloseSendBacks.personId, covered),
        isNull(periodCloseSendBacks.resolvedAt),
      ),
    );
  await s.audit({
    action: 'period_close.signoff.create',
    entityType: AUDIT.signoff,
    entityId: signoff!.id,
    after: {
      periodId: period.id,
      groupKey: key,
      kind,
      covered: covered.length,
      ...(kind === 'hr_on_behalf' ? { reason } : {}),
    },
  });
  // Refresh and settle: the period may now be ready.
  const fresh = await loadPeriodState(t, state.period, at);
  const status = await settleStatusOf(t, fresh);
  return { signoffId: signoff!.id, groupKey: key, kind, covered: covered.length, status };
}

/** HR (or the caller as a stand-in for nothing else): opens verification for an ended period. */
export async function startVerification(
  s: ScopedSession,
  input: { periodId: string },
  options: Opts = {},
): Promise<PeriodRow> {
  require_(s, p['period.close.prepare']);
  const at = options.now ?? clockNow();
  const period = await getPeriod(s, input.periodId);
  const today = await orgDate(s, at);
  if (today <= period.toDate) throw new ConflictError('errors.periodClose.notEnded');
  if (period.status !== 'open') throw new ConflictError('errors.periodClose.alreadyStarted');
  const [row] = await trustedSession(s)
    .tx.update(periodClosePeriods)
    .set({ status: 'verification', updatedAt: new Date() })
    .where(eq(periodClosePeriods.id, period.id))
    .returning();
  await s.audit({
    action: 'period_close.period.status',
    entityType: AUDIT.period,
    entityId: period.id,
    before: { status: 'open' },
    after: { status: 'verification' },
  });
  return row!;
}

/** Asks one person to check their attendance: a note and a notification, and the manager's list shows them as sent back. */
export async function sendBack(
  s: ScopedSession,
  input: { periodId: string; personId: string; note: string; workDate?: string | undefined },
  options: Opts = {},
): Promise<{ id: string }> {
  const at = options.now ?? clockNow();
  const t = trustedSession(s);
  if (
    !can(s, p['period.verify.team']) &&
    !can(s, p['period.verify.line']) &&
    !can(s, p['period.verify.behalf']) &&
    !can(s, p['period.period.read'])
  )
    throw new AccessDeniedError();
  const note = input.note.trim();
  if (note.length < 5 || note.length > 500)
    throw new ValidationError('errors.periodClose.noteLength');
  const period = await periodOf(s, input.periodId);
  if (period.status === 'closed') throw new ConflictError('errors.periodClose.periodClosed');
  const state = await loadPeriodState(t, period, at);
  const me = await actorPerson(s);
  await assertCanSee(s, state, input.personId);
  if (me && input.personId === me.personId) throw new ValidationError('errors.periodClose.ownDays');
  if (input.workDate && (input.workDate < period.fromDate || input.workDate > period.toDate))
    throw new ValidationError('errors.periodClose.badDate');
  const [row] = await t.tx
    .insert(periodCloseSendBacks)
    .values({
      orgId: s.actor.orgId,
      periodId: period.id,
      personId: input.personId,
      workDate: input.workDate ?? null,
      note,
      sentBy: s.actor.userId!,
      createdAt: at,
    })
    .returning({ id: periodCloseSendBacks.id });
  await s.audit({
    action: 'period_close.send_back.create',
    entityType: AUDIT.sendBack,
    entityId: row!.id,
    after: { periodId: period.id, personId: input.personId, workDate: input.workDate ?? null },
  });
  const recipient = state.personById.get(input.personId)?.userId;
  if (recipient) {
    await notify(t, {
      event: periodCloseEvents.sentBack,
      recipients: [recipient],
      vars: {
        managerName: me?.fullName ?? 'HR',
        periodLabel: `${period.fromDate} to ${period.toDate}`,
      },
      link: { path: '/staff/attendance' },
    });
  }
  return { id: row!.id };
}

/** Sends the caller's name of a person, for screens that need one (people may be out of the caller's other scopes). */
export async function personNames(
  s: ScopedSession,
  ids: readonly string[],
): Promise<Map<string, string>> {
  return namesOf(trustedSession(s), ids);
}
