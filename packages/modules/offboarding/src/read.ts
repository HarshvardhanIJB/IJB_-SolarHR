import { assetsPermissions } from '@solarhr/module-assets';
import { and, asc, desc, eq, inArray, sql } from '@solarhr/db/orm';
import {
  exitCases,
  exitEvents,
  exitLetters,
  people,
  settlements,
  users,
  type ExitCaseRow,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  getRequestDetail,
  hasPermission,
  NotFoundError,
  type ScopedSession,
} from '@solarhr/core';
import { accessTo } from '@solarhr/module-people';
import {
  deadlineState,
  employedOn,
  lateAssetRecoveries,
  type DeadlineState,
} from '@solarhr/module-settlements';
import { countedForExit, exitAbsence, type ExitAbsence } from './absence/approval-view';
import { casesResource, can, myPersonId, orgToday, requireUser, trustedSession } from './context';
import { clearanceOf, clearanceQueue, maySignOff } from './clearance';
import { reopenedState } from './reinstate';
import { letterBlocks } from './letters';
import {
  caseRow,
  gradeNoticeDays,
  jobOf,
  jobsOf,
  leavesNoAdministrator,
  liveCaseOf,
  liveJob,
  pendingChangeOf,
  personUser,
  settlementOf,
  setAsideOf,
} from './load';
import { offboardingPermissions as p, CLEARANCE_PERMISSIONS } from './permissions';
import { ACCESS_NEEDS_ACTION } from './pure/access';
import { noticeSummary, type Release } from './pure/notice';
import { changeBlock, isOwnResignation, shownToPerson, visibilityOf } from './pure/stages';
import { waitingOnClearance } from './pure/clearance';
import { lettersOffered } from './pure/letters';

/*
 * Reading exits. Three ways in: HR with `offboarding.case.read` in scope sees everything but the
 * interview answers and (without its own permission) rehire eligibility; a manager with
 * `offboarding.resignation.review` sees the resignations of their reports, nothing else; a holder of
 * a clearance permission sees the checklist of the people they clear, with "leaving on" and no kind
 * of exit. The person follows their own exit in self-service (`myExit`) and never sees an exit HR
 * raised before it is approved, even if their role could read exits.
 */

/** One at a time: each item's check reads on the session's one connection. */
async function inTurn<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (const item of items) out.push(await work(item));
  return out;
}

export type ExitLevel = 'full' | 'review' | 'clearance';

const covers = (s: ScopedSession, row: ExitCaseRow, permission: string) =>
  hasPermission(s.actor, permission)
    ? s.allows(casesResource, permission, {
        orgId: s.actor.orgId,
        legalEntityId: row.legalEntityId,
        departmentId: row.departmentId,
        personId: row.personId,
      })
    : Promise.resolve(false);

/** How much of a case the actor may see (null: nothing). */
export async function levelOf(
  s: ScopedSession,
  row: ExitCaseRow,
  me?: string | null,
): Promise<ExitLevel | null> {
  if (!s.actor.userId) return null;
  const self = (me === undefined ? await myPersonId(s) : me) === row.personId;
  // The person's own case is self-service only, and an HR-raised one only once approved.
  if (self && !shownToPerson(row)) return null;
  if (self) return null;
  if (await covers(s, row, p['offboarding.case.read'])) return 'full';
  if (isOwnResignation(row) && (await covers(s, row, p['offboarding.resignation.review'])))
    return 'review';
  for (const permission of CLEARANCE_PERMISSIONS)
    if (await covers(s, row, permission)) {
      const items = await clearanceOf(s, row);
      if (items.items.some((i) => i.permission === permission)) return 'clearance';
    }
  return null;
}

async function names(s: ScopedSession, ids: readonly (string | null)[]) {
  const list = [...new Set(ids.filter((x): x is string => !!x))];
  if (list.length === 0) return new Map<string, string>();
  const rows = await trustedSession(s)
    .tx.select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.orgId, s.actor.orgId), inArray(users.id, list)));
  return new Map(rows.map((r) => [r.id, r.name]));
}

export interface ExitListRow {
  id: string;
  personId: string;
  personName: string;
  title: string;
  department: string | null;
  /** Null when the reader may not see the kind of exit. */
  reason: string | null;
  stage: string;
  lastDay: string;
  settlement: { status: string; deadline: DeadlineState; dueOn: string | null } | null;
  clearancePending: number | null;
}

const ORDER = [
  'proposed',
  'pending',
  'sent_back',
  'set_aside',
  'approved',
  'left',
  'reinstated',
  'withdrawn',
  'rejected',
  'dismissed',
];

/** Exit cases the actor may see (no interview answers, no notes, no rehire in any list). */
export async function listExits(
  s: ScopedSession,
  input: { show?: 'open' | 'all' | undefined } = {},
): Promise<{ today: string; rows: ExitListRow[]; can: { raise: boolean } }> {
  requireUser(s);
  const readable = [p['offboarding.case.read'], p['offboarding.resignation.review']];
  if (!readable.some((x) => hasPermission(s.actor, x))) throw new AccessDeniedError();
  const today = await orgToday(s.tx, s.actor.orgId);
  const stages =
    input.show === 'all'
      ? ORDER
      : ['proposed', 'pending', 'sent_back', 'set_aside', 'approved', 'left'];
  const rows = await trustedSession(s)
    .tx.select({ row: exitCases, name: people.fullName })
    .from(exitCases)
    .innerJoin(people, eq(people.id, exitCases.personId))
    .where(and(eq(exitCases.orgId, s.actor.orgId), inArray(exitCases.stage, stages)))
    .orderBy(desc(exitCases.raisedOn), asc(people.fullName));
  const me = await myPersonId(s);
  const seen: { row: ExitCaseRow; name: string; level: 'full' | 'review' }[] = [];
  for (const { row, name } of rows) {
    const level = await levelOf(s, row, me);
    if (level === 'full' || level === 'review') seen.push({ row, name, level });
  }
  const dayOf = (row: ExitCaseRow) => row.approvedLastDay ?? row.proposedLastDay;
  const jobs = new Map<string, Awaited<ReturnType<typeof jobsOf>>>();
  for (const date of new Set(seen.map((x) => dayOf(x.row))))
    jobs.set(
      date,
      await jobsOf(
        s,
        seen.filter((x) => dayOf(x.row) === date).map((x) => x.row.employmentId),
        date,
      ),
    );
  const settlementIds = seen
    .filter((x) => x.level === 'full' && x.row.settlementId)
    .map((x) => x.row.settlementId!);
  const paid = new Map(
    settlementIds.length === 0
      ? []
      : (
          await trustedSession(s)
            .tx.select({
              id: settlements.id,
              status: settlements.status,
              dueOn: settlements.dueOn,
              paidOn: settlements.paidOn,
            })
            .from(settlements)
            .where(
              and(eq(settlements.orgId, s.actor.orgId), inArray(settlements.id, settlementIds)),
            )
        ).map((x) => [x.id, x]),
  );
  const departmentNames = new Map(
    (
      await trustedSession(s).tx.execute<{ id: string; name: string }>(
        sql`select id, name from departments where org_id = ${s.actor.orgId}::uuid`,
      )
    ).rows.map((d) => [d.id, d.name]),
  );
  const out: ExitListRow[] = [];
  for (const { row, name, level } of seen) {
    const job = jobs.get(dayOf(row))?.get(row.employmentId) ?? null;
    const settlement = row.settlementId ? (paid.get(row.settlementId) ?? null) : null;
    // The asset side is the asset register's own read, one person at a time.
    const clearance =
      level === 'full' && ['approved', 'left'].includes(row.stage)
        ? await clearanceOf(s, row)
        : null;
    out.push({
      id: row.id,
      personId: row.personId,
      personName: name,
      title: job?.title ?? '',
      department: job?.departmentId ? (departmentNames.get(job.departmentId) ?? null) : null,
      reason: row.reason,
      stage: row.stage,
      lastDay: dayOf(row),
      settlement: settlement
        ? {
            status: settlement.status,
            dueOn: settlement.dueOn,
            deadline: deadlineState(
              {
                status: settlement.status as never,
                dueOn: settlement.dueOn,
                paidOn: settlement.paidOn,
              },
              today,
            ),
          }
        : null,
      clearancePending: clearance ? clearance.state.pending + clearance.state.notCleared : null,
    });
  }
  out.sort(
    (a, b) => ORDER.indexOf(a.stage) - ORDER.indexOf(b.stage) || (a.lastDay < b.lastDay ? -1 : 1),
  );
  return { today, rows: out, can: { raise: hasPermission(s.actor, p['offboarding.case.raise']) } };
}

async function departmentName(s: ScopedSession, id: string | null): Promise<string | null> {
  if (!id) return null;
  const r = await trustedSession(s).tx.execute<{ name: string }>(
    sql`select name from departments where id = ${id}::uuid`,
  );
  return r.rows[0]?.name ?? null;
}

export interface ExitView {
  today: string;
  level: 'full' | 'review';
  id: string;
  person: {
    id: string;
    name: string;
    code: string | null;
    title: string;
    department: string | null;
  };
  reason: string | null;
  origin: string;
  stage: string;
  raisedOn: string;
  raisedBy: string | null;
  note: string | null;
  notice: {
    start: string;
    requiredDays: number;
    ends: string;
    lastDay: string;
    approved: boolean;
    servedDays: number;
    shortfallDays: number;
    /** Days of an attendance-counted notice with no record. */
    unknownDays: number;
  };
  release: { kind: Release; reason: string | null } | null;
  approvalRequestId: string | null;
  noOtherApprover: boolean;
  /** The approval step waiting, by its workflow name. */
  waitingOn: string | null;
  settlement: {
    id: string | null;
    status: string | null;
    dueOn: string | null;
    deadline: DeadlineState;
    problem: string | null;
    waitingOnClearance: boolean;
    /** Asset recoveries approved after the figures were fixed (no amount). */
    lateRecoveries: { approvedOn: string }[];
  } | null;
  clearance: {
    complete: boolean;
    pending: number;
    notCleared: number;
    assets: { cleared: boolean; outstanding: number; clearanceStatus: string | null };
    items: {
      id: string;
      department: string;
      label: string;
      status: string;
      note: string | null;
      decidedBy: string | null;
      canSignOff: boolean;
    }[];
    override: { reason: string; by: string | null } | null;
  } | null;
  letters: {
    offered: string[];
    blocks: Record<string, string | null>;
    list: { id: string; kind: string; status: string; signer: string | null; canSign: boolean }[];
  } | null;
  interview: { answered: boolean } | null;
  rehire: { status: string | null; reason: string | null } | null;
  change: {
    id: string;
    kind: string;
    newLastDay: string | null;
    reason: string;
    approvalRequestId: string | null;
  } | null;
  changeBlock: string | null;
  /** The employment this exit ended is open again (shown plainly; the case is `reinstated`). */
  reopened: { on: string | null; accessState: string } | null;
  /** What the account change of this exit could not do, or left alone on purpose. */
  accessProblem: string | null;
  /** The person is the organisation's only administrator: it cannot be approved as it stands. */
  onlyAdministrator: boolean;
  /** The absence this exit came from, or during which the person resigned: what decides it. */
  absence: ExitAbsence | null;
  /** This request stepped aside for the person's resignation: since when, and where that stands. */
  setAside: { on: string; byCaseId: string; resignationStage: string } | null;
  /** On a resignation: the requests set aside for it, which its last approval waits for. */
  heldBy: { id: string; reason: string }[];
  trail: { action: string; at: string; actor: string | null; comment: string | null }[];
  can: {
    decide: boolean;
    setLastDay: boolean;
    withdraw: boolean;
    resubmit: boolean;
    requestChange: boolean;
    override: boolean;
    prepareLetters: boolean;
    recordInterview: boolean;
    readInterview: boolean;
    rehire: boolean;
    openSettlement: boolean;
    restoreAccess: boolean;
    dismiss: boolean;
    resume: boolean;
    /** Close a resignation left sent back. */
    close: boolean;
    openAssetClearance: boolean;
    raiseProposal: boolean;
  };
}

/**
 * What a department that clears sees of an exit: who, "leaving on", and its own items. No kind, no
 * grounds, no notice, no dates of raising and nobody who raised it.
 */
export interface ClearanceExitView {
  today: string;
  level: 'clearance';
  id: string;
  person: ExitView['person'];
  lastDay: string;
  items: NonNullable<ExitView['clearance']>['items'];
}

/** The case as this reader gets it: the whole one, or the clearance desk's. */
export async function openExit(
  s: ScopedSession,
  caseId: string,
): Promise<ExitView | ClearanceExitView> {
  requireUser(s);
  const level = await levelOf(s, await caseRow(s, caseId));
  return level === 'clearance' ? getClearanceExit(s, caseId) : getExit(s, caseId);
}

export async function getClearanceExit(
  s: ScopedSession,
  caseId: string,
): Promise<ClearanceExitView> {
  requireUser(s);
  const row = await caseRow(s, caseId);
  if ((await levelOf(s, row)) !== 'clearance') throw new NotFoundError();
  const lastDay = row.approvedLastDay ?? row.proposedLastDay;
  const job = await jobOf(s, row.employmentId, lastDay).catch(() => null);
  const [person] = await trustedSession(s)
    .tx.select({ name: people.fullName })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, row.personId)));
  const { items } = await clearanceOf(s, row);
  const own = [];
  for (const item of items) if (await covers(s, row, item.permission)) own.push(item);
  const who = await names(
    s,
    own.map((i) => i.decidedBy),
  );
  const liveUser = await personUser(s, row.personId);
  return {
    today: await orgToday(s.tx, s.actor.orgId),
    level: 'clearance',
    id: row.id,
    person: {
      id: row.personId,
      name: person?.name ?? '',
      code: job?.employeeCode ?? null,
      title: job?.title ?? '',
      department: job ? await departmentName(s, job.departmentId) : null,
    },
    lastDay,
    items: await inTurn(own, async (i) => ({
      id: i.id,
      department: i.department,
      label: i.label,
      status: i.status,
      note: i.note,
      decidedBy: i.decidedBy ? (who.get(i.decidedBy) ?? null) : null,
      canSignOff: await maySignOff(s, i, liveUser),
    })),
  };
}

/** One case, as much as the reader may see. */
export async function getExit(s: ScopedSession, caseId: string): Promise<ExitView> {
  const userId = requireUser(s);
  const row = await caseRow(s, caseId);
  const level = await levelOf(s, row);
  if (!level || level === 'clearance') throw new NotFoundError();
  const full = level === 'full';
  const today = await orgToday(s.tx, s.actor.orgId);
  const lastDay = row.approvedLastDay ?? row.proposedLastDay;
  const job = await jobOf(s, row.employmentId, lastDay).catch(() => null);
  const [person] = await trustedSession(s)
    .tx.select({ name: people.fullName })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, row.personId)));
  const notice = noticeSummary({
    reason: row.reason,
    noticeStart: row.noticeStart,
    requiredDays: row.noticeRequiredDays,
    lastDay,
    release: row.release as Release,
    unserved: row.noticeUnserved,
  });
  // A resignation during an absence: the card says what the settlement will count.
  const counted = await countedForExit(s, row);
  let detail: Awaited<ReturnType<typeof getRequestDetail>> | null = null;
  if (row.approvalRequestId)
    detail = await getRequestDetail(s, row.approvalRequestId).catch(() => null);
  const approvedish = ['approved', 'left'].includes(row.stage);
  const clearance = approvedish && level !== 'review' ? await clearanceOf(s, row) : null;
  const overridden = row.clearanceOverrideAt !== null;
  const settlement = full ? await settlementOf(s, row.settlementId) : null;
  const change = full || level === 'review' ? await pendingChangeOf(s, row.id) : null;
  const letters =
    full && approvedish
      ? await trustedSession(s)
          .tx.select()
          .from(exitLetters)
          .where(and(eq(exitLetters.orgId, s.actor.orgId), eq(exitLetters.caseId, row.id)))
          .orderBy(asc(exitLetters.kind))
      : [];
  const events = await trustedSession(s)
    .tx.select()
    .from(exitEvents)
    .where(and(eq(exitEvents.orgId, s.actor.orgId), eq(exitEvents.caseId, row.id)))
    .orderBy(asc(exitEvents.createdAt));
  const who = await names(s, [
    row.raisedBy,
    row.clearanceOverrideBy,
    ...events.map((e) => e.actorId),
    ...(clearance?.items.map((i) => i.decidedBy) ?? []),
    ...letters.map((l) => l.signerUserId),
  ]);
  const visibleEvents = events.filter((e) => full || !e.restricted);
  const isRaiser = row.raisedBy === userId;
  const aside = row.stage === 'set_aside';
  const resignation = aside && row.setAsideByCaseId ? await caseRow(s, row.setAsideByCaseId) : null;
  const handles = aside && (await covers(s, row, p['offboarding.case.raise']));
  // Only while the resignation waits: a finished one is held by nothing.
  const heldBy =
    full && row.reason === 'resignation' && ['pending', 'sent_back'].includes(row.stage)
      ? (await setAsideOf(s, row.employmentId)).map((r) => ({ id: r.id, reason: r.reason }))
      : [];
  const standing = aside ? await liveCaseOf(s, row.employmentId) : null;
  const open = aside && (standing === null || standing.stage === 'proposed');
  const liveUser = await personUser(s, row.personId);
  const items =
    clearance &&
    (await inTurn(clearance.items, async (i) => ({
      id: i.id,
      department: i.department,
      label: i.label,
      status: i.status,
      note: i.note,
      decidedBy: i.decidedBy ? (who.get(i.decidedBy) ?? null) : null,
      canSignOff: await maySignOff(s, i, liveUser),
    })));
  const changeProblem =
    full || level === 'review'
      ? changeBlock({
          stage: row.stage,
          today,
          lastDay: row.approvedLastDay,
          settlementStatus: settlement?.status ?? null,
          pendingChange: change !== null,
        })
      : null;
  const decide = detail?.can.decide ?? false;
  const reopened = full ? await reopenedState(s, row) : { reopened: false, reopenedOn: null };
  return {
    today,
    level,
    id: row.id,
    person: {
      id: row.personId,
      name: person?.name ?? '',
      code: job?.employeeCode ?? null,
      title: job?.title ?? '',
      department: job ? await departmentName(s, job.departmentId) : null,
    },
    reason: row.reason,
    origin: row.origin,
    stage: row.stage,
    raisedOn: row.raisedOn,
    raisedBy: row.raisedBy ? (who.get(row.raisedBy) ?? null) : null,
    note: row.note,
    notice: {
      start: row.noticeStart,
      requiredDays: row.noticeRequiredDays,
      ends: notice.noticeEnds,
      lastDay,
      approved: row.approvedLastDay !== null && approvedish,
      servedDays: counted?.served ?? notice.servedDays,
      // Days nothing is known of are neither served nor short: said as they are.
      shortfallDays:
        counted === null
          ? notice.shortfallDays
          : row.release === 'waiver'
            ? 0
            : Math.max(0, row.noticeRequiredDays - counted.served - counted.unknown),
      unknownDays: counted?.unknown ?? 0,
    },
    release:
      row.release === 'none'
        ? null
        : { kind: row.release as Release, reason: full ? row.releaseReason : null },
    approvalRequestId: row.approvalRequestId,
    noOtherApprover: detail?.noOtherApprover ?? false,
    waitingOn:
      row.stage === 'pending' && detail
        ? (detail.steps.find((st) => st.status === 'active')?.name ?? null)
        : null,
    settlement:
      full && approvedish
        ? {
            id: settlement?.id ?? null,
            status: settlement?.status ?? null,
            dueOn: settlement?.dueOn ?? null,
            deadline: settlement
              ? deadlineState(
                  {
                    status: settlement.status as never,
                    dueOn: settlement.dueOn,
                    paidOn: settlement.paidOn,
                  },
                  today,
                )
              : 'none',
            lateRecoveries: settlement
              ? (await lateAssetRecoveries(s, settlement))
                  .filter((l) => !l.recorded)
                  .map((l) => ({ approvedOn: l.approvedOn }))
              : [],
            problem: row.settlementProblem,
            waitingOnClearance: clearance ? waitingOnClearance(clearance.state, overridden) : false,
          }
        : null,
    clearance:
      clearance && items
        ? {
            complete: clearance.state.complete,
            pending: clearance.state.pending,
            notCleared: clearance.state.notCleared,
            assets: {
              cleared:
                clearance.assets.outstanding === 0 &&
                clearance.assets.clearanceStatus !== 'pending',
              outstanding: clearance.assets.outstanding,
              clearanceStatus: clearance.assets.clearanceStatus,
            },
            items,
            override:
              overridden && full
                ? {
                    reason: row.clearanceOverrideReason ?? '',
                    by: row.clearanceOverrideBy ? (who.get(row.clearanceOverrideBy) ?? null) : null,
                  }
                : overridden
                  ? { reason: '', by: null }
                  : null,
          }
        : null,
    letters:
      full && approvedish
        ? {
            offered: lettersOffered(row.reason),
            blocks: await letterBlocks(s, row),
            list: letters.map((l) => ({
              id: l.id,
              kind: l.kind,
              status: l.status,
              signer: who.get(l.signerUserId) ?? null,
              canSign: l.signerUserId === userId && l.status === 'ready',
            })),
          }
        : null,
    interview:
      full && approvedish && row.reason !== 'death'
        ? { answered: await interviewAnswered(s, row.id) }
        : null,
    rehire:
      full &&
      ((await covers(s, row, p['offboarding.rehire.read'])) ||
        (await covers(s, row, p['offboarding.rehire.manage'])))
        ? { status: row.rehireStatus, reason: row.rehireReason }
        : null,
    change: change
      ? {
          id: change.id,
          kind: change.kind,
          newLastDay: change.newLastDay,
          reason: change.reason,
          approvalRequestId: change.approvalRequestId,
        }
      : null,
    changeBlock: changeProblem,
    reopened: reopened.reopened ? { on: reopened.reopenedOn, accessState: row.accessState } : null,
    accessProblem: full ? row.accessProblem : null,
    onlyAdministrator:
      full &&
      ['proposed', 'pending', 'sent_back'].includes(row.stage) &&
      row.reason !== 'death' &&
      (await leavesNoAdministrator(s, row.personId, lastDay)),
    setAside:
      full && aside && row.setAsideOn && resignation
        ? { on: row.setAsideOn, byCaseId: resignation.id, resignationStage: resignation.stage }
        : null,
    heldBy,
    absence: row.noticeUnserved || row.reason === 'resignation' ? await exitAbsence(s, row) : null,
    trail: visibleEvents.map((e) => ({
      action: e.action,
      at: e.createdAt.toISOString(),
      actor: e.actorId ? (who.get(e.actorId) ?? null) : null,
      comment: e.restricted && !full ? null : e.comment,
    })),
    can: {
      decide,
      // After an absence the dates and the notice treatment are not the approver's to change.
      setLastDay:
        decide && !row.noticeUnserved && hasPermission(s.actor, p['offboarding.case.approve']),
      withdraw: (isRaiser && ['pending', 'sent_back'].includes(row.stage)) || handles,
      resume: handles && open && !row.noticeUnserved && liveUser !== userId,
      openAssetClearance:
        full &&
        approvedish &&
        !!clearance &&
        clearance.assets.outstanding > 0 &&
        liveUser !== userId &&
        can(s, assetsPermissions['assets.recovery.prepare']),
      close:
        isOwnResignation(row) &&
        row.stage === 'sent_back' &&
        liveUser !== userId &&
        (await covers(s, row, p['offboarding.case.raise'])),
      resubmit: isRaiser && row.stage === 'sent_back',
      requestChange:
        full && changeProblem === null && (await covers(s, row, p['offboarding.case.raise'])),
      override:
        approvedish &&
        !overridden &&
        !!clearance &&
        !clearance.state.complete &&
        (await covers(s, row, p['offboarding.clearance.override'])),
      prepareLetters: approvedish && (await covers(s, row, p['offboarding.letter.issue'])),
      recordInterview:
        approvedish &&
        row.reason !== 'death' &&
        (await covers(s, row, p['offboarding.interview.record'])),
      readInterview: approvedish && (await covers(s, row, p['offboarding.interview.read'])),
      rehire: approvedish && (await covers(s, row, p['offboarding.rehire.manage'])),
      restoreAccess:
        reopened.reopened &&
        row.accessState !== 'staff' &&
        liveUser !== userId &&
        (await covers(s, row, p['offboarding.case.raise'])),
      openSettlement:
        full &&
        approvedish &&
        !row.settlementId &&
        (await covers(s, row, p['offboarding.case.raise'])),
      dismiss: row.stage === 'proposed' && (await covers(s, row, p['offboarding.case.raise'])),
      raiseProposal:
        row.stage === 'proposed' && (await covers(s, row, p['offboarding.case.raise'])),
    },
  };
}

async function interviewAnswered(s: ScopedSession, caseId: string): Promise<boolean> {
  const r = await trustedSession(s).tx.execute<{ n: number }>(
    sql`select count(*)::int as n from exit_interviews
         where org_id = ${s.actor.orgId}::uuid and case_id = ${caseId}::uuid`,
  );
  return (r.rows[0]?.n ?? 0) > 0;
}

export interface MyExit {
  today: string;
  /** Whether the person may resign now (no exit open, employed). */
  canResign: boolean;
  /** The notice the grade policy asks for, shown on the resignation form. */
  noticeDays: number | null;
  exit: {
    id: string;
    /** Null for an exit HR raised: their own pages say only that it ends, and when. */
    reason: string | null;
    stage: string;
    raisedOn: string | null;
    noticeStart: string | null;
    noticeEnds: string | null;
    lastDay: string;
    approved: boolean;
    shortfallDays: number;
    release: Release;
    waitingOn: string | null;
    approvalRequestId: string | null;
    change: { id: string; kind: string; newLastDay: string | null } | null;
    changeBlock: string | null;
    clearance: { department: string; label: string; status: string }[];
    assetsCleared: boolean | null;
    interview: boolean;
    letters: { id: string; kind: string; status: string }[];
    can: { withdraw: boolean; requestChange: boolean; answerInterview: boolean };
  } | null;
  history: {
    id: string;
    reason: string | null;
    stage: string;
    lastDay: string;
    /** HR's words, where HR closed a resignation left sent back. */
    closedReason: string | null;
  }[];
}

/** The signed-in person's own exit (and earlier ones), as self-service shows it. */
export async function myExit(s: ScopedSession): Promise<MyExit> {
  const userId = requireUser(s);
  if (!can(s, p['offboarding.exit.own'])) throw new AccessDeniedError();
  const personId = await myPersonId(s);
  const today = await orgToday(s.tx, s.actor.orgId);
  if (!personId) return { today, canResign: false, noticeDays: null, exit: null, history: [] };
  const rows = (
    await trustedSession(s)
      .tx.select()
      .from(exitCases)
      .where(and(eq(exitCases.orgId, s.actor.orgId), eq(exitCases.personId, personId)))
      .orderBy(desc(exitCases.createdAt))
  ).filter(shownToPerson);
  const current = rows.find((r) => ['pending', 'sent_back', 'approved', 'left'].includes(r.stage));
  const job = await liveJob(s, personId, today).catch(() => null);
  let noticeDays: number | null = null;
  if (job && !current)
    try {
      noticeDays = await gradeNoticeDays(s, job.gradeCode, today);
    } catch (error) {
      // The person is told it is not set and keeps their page; raising and approving still refuse.
      if (!(error instanceof ConflictError && error.code === 'errors.offboarding.noNotice'))
        throw error;
    }
  let exit: MyExit['exit'] = null;
  if (current) {
    const lastDay = current.approvedLastDay ?? current.proposedLastDay;
    const notice = noticeSummary({
      reason: current.reason,
      noticeStart: current.noticeStart,
      requiredDays: current.noticeRequiredDays,
      lastDay,
      release: current.release as Release,
      unserved: current.noticeUnserved,
    });
    const approvedish = ['approved', 'left'].includes(current.stage);
    const clearance = approvedish ? await clearanceOf(s, current) : null;
    const settlement = await settlementOf(s, current.settlementId);
    const change = await pendingChangeOf(s, current.id);
    const block = changeBlock({
      stage: current.stage,
      today,
      lastDay: current.approvedLastDay,
      settlementStatus: settlement?.status ?? null,
      pendingChange: change !== null,
    });
    let waitingOn: string | null = null;
    if (current.stage === 'pending' && current.approvalRequestId) {
      const detail = await getRequestDetail(s, current.approvalRequestId).catch(() => null);
      waitingOn = detail?.steps.find((st) => st.status === 'active')?.name ?? null;
    }
    const letters = approvedish
      ? await trustedSession(s)
          .tx.select({ id: exitLetters.id, kind: exitLetters.kind, status: exitLetters.status })
          .from(exitLetters)
          .where(and(eq(exitLetters.orgId, s.actor.orgId), eq(exitLetters.caseId, current.id)))
          .orderBy(asc(exitLetters.kind))
      : [];
    const answered = await interviewAnswered(s, current.id);
    const own = current.origin === 'employee';
    exit = {
      id: current.id,
      reason: own ? current.reason : null,
      stage: current.stage,
      raisedOn: own ? current.raisedOn : null,
      noticeStart: own ? current.noticeStart : null,
      noticeEnds: own ? notice.noticeEnds : null,
      lastDay,
      approved: approvedish,
      shortfallDays: own ? notice.shortfallDays : 0,
      release: own ? (current.release as Release) : 'none',
      waitingOn,
      approvalRequestId: current.raisedBy === userId ? current.approvalRequestId : null,
      change:
        change && change.requestedBy === userId
          ? { id: change.id, kind: change.kind, newLastDay: change.newLastDay }
          : null,
      changeBlock: isOwnResignation(current) ? block : 'notOwn',
      clearance: (own ? (clearance?.items ?? []) : []).map((i) => ({
        department: i.department,
        label: i.label,
        status: i.status,
      })),
      assetsCleared:
        own && clearance
          ? clearance.assets.outstanding === 0 && clearance.assets.clearanceStatus !== 'pending'
          : null,
      interview: answered,
      // Only signed letters are the person's to download.
      letters: letters.filter((l) => l.status === 'signed'),
      can: {
        withdraw: current.raisedBy === userId && ['pending', 'sent_back'].includes(current.stage),
        requestChange: isOwnResignation(current) && block === null,
        answerInterview: approvedish && !answered,
      },
    };
  }
  const past = rows.filter((r) => r !== current);
  const closed = past.length
    ? await trustedSession(s)
        .tx.select({ caseId: exitEvents.caseId, comment: exitEvents.comment })
        .from(exitEvents)
        .where(
          and(
            eq(exitEvents.orgId, s.actor.orgId),
            eq(exitEvents.action, 'closed_by_hr'),
            inArray(
              exitEvents.caseId,
              past.map((r) => r.id),
            ),
          ),
        )
    : [];
  const closedWith = new Map(closed.map((e) => [e.caseId, e.comment]));
  return {
    today,
    canResign: !!job && !job.endDate && !current,
    noticeDays,
    exit,
    history: past.map((r) => ({
      id: r.id,
      reason: r.origin === 'employee' ? r.reason : null,
      stage: r.stage,
      lastDay: r.approvedLastDay ?? r.proposedLastDay,
      closedReason: closedWith.get(r.id) ?? null,
    })),
  };
}

/**
 * The exit shown on a person's job tab: the case for those who may read it, "leaving on" with the
 * date for anyone else who may see the person. Rows that only carry a typed exit date (before this
 * package) are shown by the job tab as they are, without a case.
 */
export async function exitOfPerson(
  s: ScopedSession,
  personId: string,
): Promise<{
  visibility: 'full' | 'date_only';
  caseId: string | null;
  reason: string | null;
  stage: string;
  lastDay: string;
} | null> {
  requireUser(s);
  const access = await accessTo(s, personId);
  if (!access.level && !access.self) throw new NotFoundError();
  const [row] = await trustedSession(s)
    .tx.select()
    .from(exitCases)
    .where(
      and(
        eq(exitCases.orgId, s.actor.orgId),
        eq(exitCases.personId, personId),
        inArray(exitCases.stage, ['pending', 'sent_back', 'approved', 'left']),
      ),
    )
    .orderBy(desc(exitCases.createdAt))
    .limit(1);
  if (!row) return null;
  const level = await levelOf(s, row);
  const self = access.self;
  if (self && !shownToPerson(row)) return null;
  const visibility = visibilityOf({
    canReadCase: level === 'full',
    isSelf: self,
    raisedBySelf: row.origin === 'employee',
  });
  // Before approval nobody but case readers learns an exit is coming.
  if (visibility === 'date_only' && !['approved', 'left'].includes(row.stage)) return null;
  return {
    visibility,
    caseId: level === 'full' ? row.id : null,
    reason: visibility === 'full' ? row.reason : null,
    stage: visibility === 'full' ? row.stage : 'approved',
    lastDay: row.approvedLastDay ?? row.proposedLastDay,
  };
}

/** People HR may record an exit for, by name (a live employment, no exit open, not oneself). */
export async function exitCandidates(
  s: ScopedSession,
  q: string,
): Promise<{ personId: string; name: string; title: string }[]> {
  requireUser(s);
  if (!can(s, p['offboarding.case.raise'])) throw new AccessDeniedError();
  const today = await orgToday(s.tx, s.actor.orgId);
  const like = `%${q.trim().replace(/[\\%_]/g, '\\$&')}%`;
  const found = await trustedSession(s).tx.execute<{ id: string }>(sql`
    select p.id from people p
     where p.org_id = ${s.actor.orgId}::uuid and p.full_name ilike ${like}
       and (p.user_id is null or p.user_id <> ${s.actor.userId}::uuid)
       and exists (select 1 from employments e where e.person_id = p.id
                    and e.continued_by_employment_id is null and e.end_date is null
                    and ${employedOn(today)})
     order by p.full_name limit 20`);
  const out: { personId: string; name: string; title: string }[] = [];
  for (const { id } of found.rows) {
    const job = await liveJob(s, id, today).catch(() => null);
    if (!job) continue;
    const allowed = await s.allows(casesResource, p['offboarding.case.raise'], {
      orgId: s.actor.orgId,
      legalEntityId: job.legalEntityId,
      departmentId: job.departmentId,
      personId: id,
    });
    if (allowed) out.push({ personId: id, name: job.personName, title: job.title });
  }
  return out;
}

/** How many grades that people hold today give no notice period. */
async function gradesWithoutNotice(s: ScopedSession): Promise<number> {
  const today = await orgToday(s.tx, s.actor.orgId);
  const held = await trustedSession(s).tx.execute<{ code: string }>(sql`
    select distinct g.code from employments e
      join position_versions v on v.position_id = e.position_id and v.org_id = e.org_id
       and v.effective_from <= ${today}::date
       and (v.effective_to is null or v.effective_to >= ${today}::date)
      join grades g on g.id = v.grade_id
     where e.org_id = ${s.actor.orgId}::uuid and e.end_date is null
       and e.continued_by_employment_id is null`);
  let missing = 0;
  for (const { code } of held.rows)
    try {
      await gradeNoticeDays(s, code, today);
    } catch (error) {
      if (!(error instanceof ConflictError)) throw error;
      missing += 1;
    }
  return missing;
}

/** Who can manage people or roles. */
const ADMIN_STANDS_IN = ['core.role.manage', 'core.user.manage', 'people.employment.manage'];

/** Cases that are not about the user, by the login their person has now. */
const notAbout = (userId: string) => sql`not exists (
  select 1 from people p where p.id = ${exitCases.personId} and p.org_id = ${exitCases.orgId}
     and p.user_id = ${userId}::uuid)`;

/** What waits on the signed-in person, for the home "needs" list. */
export async function exitWork(s: ScopedSession): Promise<{
  decide: number;
  proposals: number;
  clearance: number;
  waitingOnClearance: number;
  interview: { caseId: string } | null;
  letters: number;
  /** Exits whose account change needs someone to act. */
  access: number;
  /** The only administrator has died: nobody can give roles until one is appointed. */
  noAdministrator: number;
  /** Grades people hold that have no usable notice period: their exits cannot be raised. */
  noticeMissing: number;
  /** Requests set aside for a resignation that still stands, and for one that no longer does. */
  setAside: number;
  setAsideEnded: number;
}> {
  const userId = requireUser(s);
  const t = trustedSession(s);
  const out = {
    decide: 0,
    proposals: 0,
    clearance: 0,
    waitingOnClearance: 0,
    interview: null as { caseId: string } | null,
    letters: 0,
    access: 0,
    noAdministrator: 0,
    noticeMissing: 0,
    setAside: 0,
    setAsideEnded: 0,
  };
  // Urgent for everyone who manages people or roles, whether or not they read exit cases.
  if (ADMIN_STANDS_IN.some((x) => hasPermission(s.actor, x))) {
    const [gone] = await t.tx
      .select({ n: sql<number>`count(*)::int` })
      .from(exitCases)
      .where(
        and(
          eq(exitCases.orgId, s.actor.orgId),
          eq(exitCases.reason, 'death'),
          inArray(exitCases.stage, ['approved', 'left']),
          eq(exitCases.accessProblem, 'only_administrator'),
        ),
      );
    out.noAdministrator = gone?.n ?? 0;
  }
  if (hasPermission(s.actor, p['offboarding.case.raise'])) {
    out.noticeMissing = await gradesWithoutNotice(s);
    const waiting = await t.tx
      .select()
      .from(exitCases)
      .where(
        and(eq(exitCases.orgId, s.actor.orgId), eq(exitCases.stage, 'set_aside'), notAbout(userId)),
      );
    for (const row of waiting) {
      if (!(await covers(s, row, p['offboarding.case.raise']))) continue;
      const by = row.setAsideByCaseId ? await caseRow(s, row.setAsideByCaseId) : null;
      if (by && ['withdrawn', 'rejected'].includes(by.stage)) out.setAsideEnded += 1;
      else out.setAside += 1;
    }
    const stuck = await t.tx
      .select()
      .from(exitCases)
      .where(
        and(
          eq(exitCases.orgId, s.actor.orgId),
          inArray(exitCases.stage, ['approved', 'left']),
          inArray(exitCases.accessProblem, [...ACCESS_NEEDS_ACTION]),
          notAbout(userId),
        ),
      );
    for (const row of stuck) if (await covers(s, row, p['offboarding.case.raise'])) out.access += 1;
    const proposed = await t.tx
      .select()
      .from(exitCases)
      .where(
        and(
          eq(exitCases.orgId, s.actor.orgId),
          eq(exitCases.stage, 'proposed'),
          // Never one's own: raising it would be refused.
          notAbout(userId),
        ),
      );
    for (const row of proposed)
      if (await covers(s, row, p['offboarding.case.raise'])) out.proposals += 1;
  }
  if (CLEARANCE_PERMISSIONS.some((x) => hasPermission(s.actor, x))) {
    out.clearance = (await clearanceQueue(s)).filter((r) => r.status === 'pending').length;
  }
  if (hasPermission(s.actor, p['offboarding.case.read'])) {
    const open = await t.tx
      .select()
      .from(exitCases)
      .where(
        and(eq(exitCases.orgId, s.actor.orgId), eq(exitCases.stage, 'approved'), notAbout(userId)),
      );
    for (const row of open) {
      if (!row.settlementId || row.clearanceOverrideAt) continue;
      if (!(await covers(s, row, p['offboarding.case.read']))) continue;
      const { state } = await clearanceOf(s, row);
      if (!state.complete) out.waitingOnClearance += 1;
    }
  }
  const signing = await t.tx
    .select({ id: exitLetters.id })
    .from(exitLetters)
    .where(
      and(
        eq(exitLetters.orgId, s.actor.orgId),
        eq(exitLetters.signerUserId, userId),
        eq(exitLetters.status, 'ready'),
      ),
    );
  out.letters = signing.length;
  const personId = await myPersonId(s);
  if (personId && hasPermission(s.actor, p['offboarding.exit.own'])) {
    const [mine] = await t.tx
      .select({ id: exitCases.id })
      .from(exitCases)
      .where(
        and(
          eq(exitCases.orgId, s.actor.orgId),
          eq(exitCases.personId, personId),
          eq(exitCases.stage, 'approved'),
        ),
      );
    if (mine && !(await interviewAnswered(s, mine.id))) out.interview = { caseId: mine.id };
  }
  return out;
}

/** What the new-exit form needs for one person: the organisation's today and the notice days. */
export async function exitOptions(
  s: ScopedSession,
  input: { personId: string },
): Promise<{ today: string; personName: string; title: string; noticeDays: number }> {
  requireUser(s);
  if (!can(s, p['offboarding.case.raise'])) throw new AccessDeniedError();
  const today = await orgToday(s.tx, s.actor.orgId);
  const job = await liveJob(s, input.personId, today);
  const allowed = await s.allows(casesResource, p['offboarding.case.raise'], {
    orgId: s.actor.orgId,
    legalEntityId: job.legalEntityId,
    departmentId: job.departmentId,
    personId: input.personId,
  });
  if (!allowed) throw new NotFoundError();
  return {
    today,
    personName: job.personName,
    title: job.title,
    noticeDays: await gradeNoticeDays(s, job.gradeCode, today),
  };
}
