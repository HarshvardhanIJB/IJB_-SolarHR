import { and, asc, eq, inArray, ne, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  payrollHolds,
  payrollPayGroups,
  payrollRunPeople,
  payrollRuns,
  payrollVarianceReviews,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  approveRequest,
  defineApprovalEntity,
  getFieldCipher,
  rejectRequest,
  resubmitRequest,
  submitForApproval,
  type ScopedSession,
} from '@solarhr/core';
import { markSnapshotUsed } from '@solarhr/module-period-close';
import { assertRulesVerified, recordPin } from '@solarhr/module-rules';
import {
  computeRun,
  fromJson,
  salaryTaxCalculator,
  toJson,
  type EmployeeInput,
  type EmployeeResult,
} from '@solarhr/payroll';
import { APPROVE_ENTITY, AUDIT, SEAL, VERIFY_ENTITY } from './constants';
import { assertNoAbsenceBlock } from './absence-checks';
import { assertNoBlocking } from './checks';
import {
  writeRunEvent as event,
  currentFingerprint,
  holdAfterExitPeople,
  paidElsewhere,
} from './compute';
import { can, delegated, namesOf, require_, seal, today, trustedSession, unseal } from './context';
import {
  loadEarlierByIds,
  loadEnv,
  loadRun,
  keyedHash,
  type RowExtras,
  type RunRow,
} from './gather';
import { fireRunLocked, fireRunPaid } from './hooks';
import { lockRunRow, paysRelease } from './release-check';
import { runVarianceView } from './variance-service';
import { payrollRunPermissions as p } from './permissions';
import { runsResource } from './resources';
import {
  isDate,
  rebuildHistory,
  refuseActor,
  staleFindings,
  type Fingerprint,
  type StageActors,
} from './pure';

/*
 * The stages: draft, cross-verify, approve, lock, pay. Verifying and approving go through the approval
 * engine (a one-step workflow each, held as data): the maker never approves, and the engine already
 * refuses the maker and the submitter. This file adds what the engine does not know: the preparer,
 * the verifier and the approver are three different people, nobody acts on two consecutive stages,
 * and the person who locks a run is not the one who records its payment. Send-back returns the run
 * to draft with the comment. Lock replays the run and refuses unless it is identical; after that its
 * stored rows are immutable (the database refuses any change).
 */

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sept',
  'Oct',
  'Nov',
  'Dec',
];

async function titleFor(s: ScopedSession, run: RunRow, verb: string): Promise<string> {
  const [group] = await s.tx
    .select({ code: payrollPayGroups.code, name: payrollPayGroups.name })
    .from(payrollPayGroups)
    .where(eq(payrollPayGroups.id, run.payGroupId));
  const [y, m] = run.periodFrom.split('-').map(Number) as [number, number];
  const kind =
    run.kind === 'regular'
      ? ''
      : run.kind === 'supplementary'
        ? ' (supplementary)'
        : ' (off-cycle)';
  return `${verb}: ${group?.name ?? 'payroll'}, ${MONTHS[m - 1]} ${y}${kind}`.slice(0, 200);
}

function actors(run: RunRow): StageActors {
  return {
    preparedBy: run.sentBy,
    verifiedBy: run.verifiedBy,
    approvedBy: run.approvedBy,
    lockedBy: run.lockedBy,
  };
}

/**
 * WP-39: the sign-ins of the people a run pays after they left (excluded rows do not count). Read
 * with the caller's transaction; ids only.
 */
async function afterExitPayees(s: ScopedSession, runId: string): Promise<string[]> {
  const rows = await s.tx.execute<{ user_id: string }>(
    sql`select p.user_id from payroll_run_people r join people p on p.id = r.person_id
         where r.org_id = ${s.actor.orgId}::uuid and r.run_id = ${runId}::uuid
           and r.after_exit and r.state <> 'excluded' and p.user_id is not null`,
  );
  return rows.rows.map((r) => r.user_id);
}

async function refuse(
  action: 'send' | 'verify' | 'approve' | 'lock' | 'pay',
  actor: string | null,
  run: RunRow,
  s: ScopedSession,
): Promise<void> {
  if (!actor) throw new AccessDeniedError();
  const key = refuseActor(action, actor, {
    ...actors(run),
    paidAfterExit: await afterExitPayees(s, run.id),
  });
  if (key) throw new AccessDeniedError(key);
}

async function openRequest(s: ScopedSession, entityType: string, runId: string) {
  const [request] = await s.tx
    .select()
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, entityType),
        eq(approvalRequests.entityId, runId),
        inArray(approvalRequests.status, ['pending']),
      ),
    );
  if (!request) throw new NotFoundError();
  return request;
}

/** Flagged people of a run (by the variance thresholds) who the verifier has not marked as looked at. */
async function unreviewedFlagged(s: ScopedSession, run: RunRow): Promise<string[]> {
  const view = await runVarianceView(trustedSession(s), run);
  if (!view.available) return [];
  const reviewed = await s.tx
    .select({ personId: payrollVarianceReviews.personId })
    .from(payrollVarianceReviews)
    .where(
      and(
        eq(payrollVarianceReviews.orgId, s.actor.orgId),
        eq(payrollVarianceReviews.runId, run.id),
      ),
    );
  const seen = new Set(reviewed.map((r) => r.personId));
  return view.people.filter((v) => v.flagged && !seen.has(v.personId)).map((v) => v.personId);
}

/** Starts a stage's approval, or continues one the approvals inbox sent back (the engine keeps those open). */
async function submitStage(
  s: ScopedSession,
  input: {
    entityType: string;
    runId: string;
    makerId: string;
    title: string;
    legalEntityId: string;
  },
): Promise<void> {
  const [sentBack] = await s.tx
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, input.entityType),
        eq(approvalRequests.entityId, input.runId),
        eq(approvalRequests.status, 'sent_back'),
      ),
    );
  if (sentBack) {
    await resubmitRequest(s, sentBack.id, { title: input.title, comment: null });
    return;
  }
  await submitForApproval(s, {
    entityType: input.entityType,
    entityId: input.runId,
    makerId: input.makerId,
    title: input.title,
    facts: { legalEntityId: input.legalEntityId },
  });
}

async function move(
  s: ScopedSession,
  run: RunRow,
  to: RunRow['status'],
  patch: Partial<typeof payrollRuns.$inferInsert>,
  action: string,
  comment?: string | null,
): Promise<RunRow> {
  // Only from the status the caller read: a run another transaction moved meanwhile (locked, sent
  // back, cancelled) is refused with a message, never met by the database's stage guard.
  const [updated] = await trustedSession(s)
    .tx.update(payrollRuns)
    .set({ status: to, ...patch })
    .where(and(eq(payrollRuns.id, run.id), eq(payrollRuns.status, run.status)))
    .returning();
  if (!updated) throw new ConflictError('errors.payrollRun.runChanged');
  await event(s, run.id, action, { from: run.status, to, comment: comment ?? null });
  await s.audit({
    action: `payroll.run.${action}`,
    entityType: AUDIT.run,
    entityId: run.id,
    before: { status: run.status },
    after: { status: to },
  });
  return updated!;
}

/** Sends a computed draft run for cross-verification. The sender is the preparer. Needs `payroll.run.prepare`. */
export async function sendForVerification(
  s: ScopedSession,
  input: { runId: string },
): Promise<RunRow> {
  require_(s, p['payroll.run.prepare']);
  // The run's lock: a compute queued or a person changed meanwhile is seen here, not after the send.
  const run = await lockRunRow(s, input.runId);
  if (run.status !== 'draft') throw new ConflictError('errors.payrollRun.notDraft');
  if (run.computeState !== 'done') throw new ConflictError('errors.payrollRun.notComputed');
  // Nobody sends their own payment after exit for checking either (WP-39).
  await refuse('send', s.actor.userId, run, s);
  await assertNoBlocking(s, run.id);
  const moved = await move(
    s,
    run,
    'verifying',
    {
      sentBy: s.actor.userId,
      sentAt: new Date(),
      verifiedBy: null,
      verifiedAt: null,
      approvedBy: null,
      approvedAt: null,
      sentBackComment: null,
    },
    'sent_for_verification',
  );
  await submitStage(s, {
    entityType: VERIFY_ENTITY,
    runId: run.id,
    makerId: s.actor.userId!,
    title: await titleFor(s, run, 'Verify payroll'),
    legalEntityId: run.legalEntityId,
  });
  return moved;
}

/** Marks flagged people as looked at (the verifier, while the run is being verified). Needs `payroll.run.verify`. */
export async function markReviewed(
  s: ScopedSession,
  input: { runId: string; personIds: string[]; note?: string },
): Promise<number> {
  require_(s, p['payroll.run.verify']);
  const run = await s.get(runsResource, input.runId);
  if (run.status !== 'verifying') throw new ConflictError('errors.payrollRun.notVerifying');
  await refuse('verify', s.actor.userId, run, s);
  const flagged = new Set(
    (await runVarianceView(trustedSession(s), run)).people
      .filter((v) => v.flagged)
      .map((v) => v.personId),
  );
  const ids = [...new Set(input.personIds)].filter((id) => flagged.has(id));
  if (ids.length === 0) return 0;
  const inserted = await s.tx
    .insert(payrollVarianceReviews)
    .values(
      ids.map((personId) => ({
        orgId: s.actor.orgId,
        runId: run.id,
        personId,
        reviewedBy: s.actor.userId!,
        note: input.note?.trim() || null,
      })),
    )
    .onConflictDoNothing()
    .returning({ id: payrollVarianceReviews.id });
  if (inserted.length > 0)
    await s.audit({
      action: 'payroll.run.variance_reviewed',
      entityType: AUDIT.review,
      entityId: run.id,
      after: { people: inserted.length },
    });
  return inserted.length;
}

/** The verifier passes the run on to approval, once every flagged person is marked as looked at. Needs `payroll.run.verify`. */
export async function verifyRun(
  s: ScopedSession,
  input: { runId: string; comment?: string },
): Promise<RunRow> {
  require_(s, p['payroll.run.verify']);
  const run = await s.get(runsResource, input.runId);
  if (run.status !== 'verifying') throw new ConflictError('errors.payrollRun.notVerifying');
  await refuse('verify', s.actor.userId, run, s);
  const request = await openRequest(s, VERIFY_ENTITY, run.id);
  await approveRequest(s, request.id, { comment: input.comment ?? null });
  return loadRun(s, run.id);
}

/** Approves a verified run. Needs `payroll.run.approve`. */
export async function approveRun(
  s: ScopedSession,
  input: { runId: string; comment?: string },
): Promise<RunRow> {
  require_(s, p['payroll.run.approve']);
  const run = await s.get(runsResource, input.runId);
  if (run.status !== 'approving') throw new ConflictError('errors.payrollRun.notApproving');
  await refuse('approve', s.actor.userId, run, s);
  const request = await openRequest(s, APPROVE_ENTITY, run.id);
  await approveRequest(s, request.id, { comment: input.comment ?? null });
  return loadRun(s, run.id);
}

/** Sends the run back to draft with a comment (the verifier, the approver, or whoever would lock it). */
export async function sendBackRun(
  s: ScopedSession,
  input: { runId: string; comment: string },
): Promise<RunRow> {
  if (
    !can(s, p['payroll.run.verify']) &&
    !can(s, p['payroll.run.approve']) &&
    !can(s, p['payroll.run.lock'])
  )
    throw new AccessDeniedError();
  const comment = input.comment.trim();
  if (comment.length < 3) throw new ValidationError('errors.payrollRun.commentRequired');
  const run = await s.get(runsResource, input.runId);
  if (run.status === 'verifying') {
    require_(s, p['payroll.run.verify']);
    await refuse('verify', s.actor.userId, run, s);
    const request = await openRequest(s, VERIFY_ENTITY, run.id);
    await rejectRequest(s, request.id, { comment });
  } else if (run.status === 'approving') {
    require_(s, p['payroll.run.approve']);
    await refuse('approve', s.actor.userId, run, s);
    const request = await openRequest(s, APPROVE_ENTITY, run.id);
    await rejectRequest(s, request.id, { comment });
  } else if (run.status === 'approved') {
    require_(s, p['payroll.run.lock']);
    await refuse('lock', s.actor.userId, run, s);
    await move(s, run, 'draft', { sentBackComment: comment }, 'sent_back', comment);
  } else throw new ConflictError('errors.payrollRun.cannotSendBack');
  return loadRun(s, run.id);
}

let registered = false;

/** Declares the approval entities of the two stages (idempotent). */
export function registerStageApprovals(): void {
  if (registered) return;
  registered = true;
  const back =
    (label: string) =>
    async ({
      session,
      trusted,
      request,
      comment,
    }: {
      session: ScopedSession;
      trusted: ScopedSession;
      request: { entityId: string };
      comment: string | null;
    }) => {
      const run = await loadRun(trusted, request.entityId);
      await move(
        session,
        run,
        'draft',
        { sentBackComment: comment ?? label },
        'sent_back',
        comment,
      );
    };
  defineApprovalEntity({
    entityType: VERIFY_ENTITY,
    subject: 'none',
    noSubjectReason: 'A payroll run covers every employee of the entity, not one person.',
    readPermission: p['payroll.run.read'],
    onApproved: async ({ session, trusted, request, comment }) => {
      const run = await loadRun(trusted, request.entityId);
      if (run.status !== 'verifying') throw new ConflictError('errors.payrollRun.notVerifying');
      await refuse('verify', session.actor.userId, run, session);
      const missing = await unreviewedFlagged(session, run);
      if (missing.length > 0) throw new ConflictError('errors.payrollRun.flaggedNotReviewed');
      const moved = await move(
        session,
        run,
        'approving',
        { verifiedBy: session.actor.userId, verifiedAt: new Date() },
        'verified',
        comment,
      );
      // The approval stage: the preparer is its maker, the verifier its submitter; both are barred by the engine.
      await submitStage(session, {
        entityType: APPROVE_ENTITY,
        runId: run.id,
        makerId: run.sentBy ?? session.actor.userId!,
        title: await titleFor(session, run, 'Approve payroll'),
        legalEntityId: run.legalEntityId,
      });
      void moved;
    },
    onRejected: back('Rejected at verification.'),
    onSentBack: back('Sent back at verification.'),
    onWithdrawn: back('Withdrawn.'),
  });
  defineApprovalEntity({
    entityType: APPROVE_ENTITY,
    subject: 'none',
    noSubjectReason: 'A payroll run covers every employee of the entity, not one person.',
    readPermission: p['payroll.run.read'],
    onApproved: async ({ session, trusted, request, comment }) => {
      const run = await loadRun(trusted, request.entityId);
      if (run.status !== 'approving') throw new ConflictError('errors.payrollRun.notApproving');
      await refuse('approve', session.actor.userId, run, session);
      await move(
        session,
        run,
        'approved',
        { approvedBy: session.actor.userId, approvedAt: new Date() },
        'approved',
        comment,
      );
    },
    onRejected: back('Rejected at approval.'),
    onSentBack: back('Sent back at approval.'),
    onWithdrawn: back('Withdrawn.'),
  });
}

interface ReplayRow {
  rowId: string;
  personId: string;
  state: string;
  mode: string;
  input: EmployeeInput | null;
  result: EmployeeResult | null;
  resultText: string | null;
  inputText: string | null;
  status: string | null;
}

/** Decodes the stored inputs and results of a run, history rebuilt from the earlier rows. */
export async function loadReplayRows(s: ScopedSession, runId: string): Promise<ReplayRow[]> {
  const rows = await s.tx
    .select()
    .from(payrollRunPeople)
    .where(and(eq(payrollRunPeople.orgId, s.actor.orgId), eq(payrollRunPeople.runId, runId)))
    .orderBy(asc(payrollRunPeople.personId));
  const extras = new Map<string, RowExtras>();
  for (const r of rows)
    if (r.extrasEnc)
      extras.set(r.id, fromJson<RowExtras>(await unseal(s, SEAL.extras, r.extrasEnc)));
  const refIds = [...extras.values()].flatMap((e) => e.historyRefs.map((h) => h.rowId));
  const earlier = await loadEarlierByIds(s, refIds);
  const out: ReplayRow[] = [];
  for (const r of rows) {
    if (!r.inputEnc || !r.resultEnc) {
      out.push({
        rowId: r.id,
        personId: r.personId,
        state: r.state,
        mode: r.mode,
        input: null,
        result: null,
        resultText: null,
        inputText: null,
        status: r.resultStatus,
      });
      continue;
    }
    const inputText = await unseal(s, SEAL.input, r.inputEnc);
    const resultText = await unseal(s, SEAL.result, r.resultEnc);
    const stored = fromJson<EmployeeInput>(inputText);
    const refs = extras.get(r.id)?.historyRefs ?? [];
    const input: EmployeeInput = { ...stored, history: rebuildHistory(earlier, refs) };
    out.push({
      rowId: r.id,
      personId: r.personId,
      state: r.state,
      mode: r.mode,
      input,
      result: fromJson<EmployeeResult>(resultText),
      resultText,
      inputText,
      status: r.resultStatus,
    });
  }
  return out;
}

export interface ReplayCheck {
  identical: boolean;
  /** People whose result did not replay identically (ids only). */
  differing: string[];
  establishmentsIdentical: boolean;
}

/** Recomputes the run from its stored inputs with its stored rule versions and compares it with its stored results. */
export async function replayStoredRun(s: ScopedSession, run: RunRow): Promise<ReplayCheck> {
  const rows = await loadReplayRows(s, run.id);
  const env = await loadEnv(s, run, { withSnapshot: false });
  const withInput = rows.filter((r) => r.input && r.result);
  const pins: Record<string, EmployeeResult['pins']> = {};
  for (const r of withInput) pins[r.input!.employeeId] = r.result!.pins;
  const totalsText = run.totalsEnc ? await unseal(s, SEAL.totals, run.totalsEnc) : null;
  const storedTotals = totalsText
    ? fromJson<{ establishments: { entity: string; period: { from: string }; pin: unknown }[] }>(
        totalsText,
      )
    : null;
  const establishmentPins: Record<string, { versionIds: string[] }> = {};
  for (const e of storedTotals?.establishments ?? [])
    establishmentPins[`${e.entity}|${e.period.from}`] = e.pin as { versionIds: string[] };
  const replayed = computeRun(
    env.book,
    { runId: run.id, employees: withInput.map((r) => r.input!) },
    {
      taxCalculator: salaryTaxCalculator,
      pins: { employees: pins, establishments: establishmentPins },
    },
  );
  const byId = new Map(replayed.employees.map((r) => [r.employeeId, r]));
  const differing = withInput
    .filter((r) => toJson(byId.get(r.input!.employeeId)) !== toJson(r.result))
    .map((r) => r.personId);
  const establishmentsIdentical =
    !storedTotals ||
    toJson(replayed.establishments) ===
      toJson(
        (
          await unseal(s, SEAL.totals, run.totalsEnc!).then((t) =>
            fromJson<{ establishments: unknown }>(t),
          )
        ).establishments,
      );
  return {
    identical: differing.length === 0 && establishmentsIdentical,
    differing,
    establishmentsIdentical,
  };
}

/** A keyed digest of every stored input and result of a run: equal now and at lock means nothing changed. */
export async function digestOfRun(s: ScopedSession, runId: string): Promise<string> {
  const rows = await loadReplayRows(s, runId);
  return keyedHash(
    s.actor.orgId,
    rows.map((r) => [r.personId, r.state, r.mode, r.inputText, r.resultText]),
  );
}

/**
 * Locks an approved run. Another person than the approver does it. The run is replayed from its stored
 * inputs with its stored rule versions and must come out identical; its attendance snapshot is marked
 * used (so the period cannot be reopened); its rule versions are pinned; released holds are marked
 * released. After this the database refuses any change to its rows. Needs `payroll.run.lock`.
 */
/** The lock's refusal of a second payment of a month, naming the people. */
export class MonthAlreadyPaidError extends ConflictError {
  constructor(readonly paidNames: readonly string[]) {
    super('errors.payrollRun.monthAlreadyPaid');
  }
}

export async function lockRun(s: ScopedSession, input: { runId: string }): Promise<RunRow> {
  require_(s, p['payroll.run.lock']);
  // The run's lock before anything is read (payroll release races, item 3): every writer of its
  // people, releases, holds and exclusions takes it first and checks the status after, so none can
  // change a row between this read and the commit. A compute never meets it: it needs a draft, and
  // reaching `approved` needs a send, which needs the compute done (both under this lock).
  const run = await lockRunRow(s, input.runId);
  if (run.status !== 'approved') throw new ConflictError('errors.payrollRun.notApproved');
  await refuse('lock', s.actor.userId, run, s);
  // WP-39: two runs paying the same person read each other in the year to date. Every person of the
  // run is held after the run's lock and before the staleness test, so the second waits for the
  // first, then sees it locked in its year to date and is refused as stale.
  await holdAfterExitPeople(s, run.id);
  const rows = await s.tx
    .select()
    .from(payrollRunPeople)
    .where(and(eq(payrollRunPeople.orgId, s.actor.orgId), eq(payrollRunPeople.runId, run.id)));
  // Ahead of the staleness test, which would only say the run has changed: nobody is paid a month
  // twice.
  const twice = await paidElsewhere(s, run, rows);
  if (twice.length > 0) throw new MonthAlreadyPaidError([...(await namesOf(s, twice)).values()]);
  if (run.kind === 'supplementary' && rows.every((r) => r.state === 'excluded'))
    throw new ConflictError('errors.payrollRun.nobodyInRun');
  const now = new Date();
  const findings = staleFindings(
    run.fingerprint as unknown as Fingerprint,
    await currentFingerprint(s, run),
  );
  if (findings.length > 0) throw new ConflictError('errors.payrollRun.stale');
  if (rows.some((r) => r.state === 'included' && r.mode !== 'release' && r.resultStatus !== 'ok'))
    throw new ConflictError('errors.payrollRun.blockedPeople');
  await assertNoAbsenceBlock(s, run, rows);
  // Money becomes final here: a release on a row this run does not pay is refused, never marked
  // released (WP-37 review 8; the database refuses such a row too).
  if (rows.some((r) => r.releasesRowId !== null && r.state !== 'included'))
    throw new ConflictError('errors.payrollRun.releaseNotPaid');
  const stored = run.totalsEnc
    ? fromJson<{ pin: { versionIds: string[] } }>(await unseal(s, SEAL.totals, run.totalsEnc))
    : { pin: { versionIds: [] as string[] } };
  // The rules gate of a real site, asked again of what this run used: a value may have been
  // reopened since it was sent. Ahead of the replay, which would also refuse, but only say that the
  // run could not be reproduced.
  await assertRulesVerified(s, stored.pin.versionIds);
  const replay = await replayStoredRun(s, run);
  if (!replay.identical) throw new ConflictError('errors.payrollRun.replayDiffers');
  const digest = await digestOfRun(s, run.id);

  const t = trustedSession(s);
  if (run.attendancePeriodId && run.kind !== 'off_cycle') {
    await markSnapshotUsed(
      delegated(s, ['period.snapshot.use', 'period.period.read']),
      { periodId: run.attendancePeriodId, reference: `payroll-run:${run.id}` },
      { now },
    );
  }
  if (stored.pin.versionIds.length > 0) {
    await recordPin(t, {
      refType: 'payroll.run',
      refId: run.id,
      pin: { versionIds: stored.pin.versionIds },
      periodFrom: run.periodFrom,
      periodTo: run.periodTo,
    });
  }
  // Holds released by this run.
  const releasing = rows.filter(paysRelease);
  for (const r of releasing) {
    const [held] = await t.tx
      .select()
      .from(payrollRunPeople)
      .where(eq(payrollRunPeople.id, r.releasesRowId));
    if (!held) throw new ConflictError('errors.payrollRun.holdReleasedElsewhere');
    const released = await t.tx
      .update(payrollHolds)
      .set({
        status: 'released',
        releasedInRunId: run.id,
        releasedAt: now,
        releasedBy: s.actor.userId,
      })
      .where(
        and(
          eq(payrollHolds.runId, held.runId),
          eq(payrollHolds.personId, held.personId),
          eq(payrollHolds.status, 'approved'),
        ),
      )
      .returning({ id: payrollHolds.id });
    // Nothing to release: another run already paid this hold. Paying it again here would pay the held
    // net twice; the run is refused and stays approved (send it back and take the release off).
    if (released.length !== 1) throw new ConflictError('errors.payrollRun.holdReleasedElsewhere');
  }
  const locked = await move(
    s,
    run,
    'locked',
    { lockedBy: s.actor.userId, lockedAt: now, lockedDigest: digest },
    'locked',
  );
  await fireRunLocked(s, {
    runId: run.id,
    kind: run.kind as RunRow['kind'] & ('regular' | 'supplementary' | 'off_cycle'),
    legalEntityId: run.legalEntityId,
    payGroupId: run.payGroupId,
    periodFrom: run.periodFrom,
    periodTo: run.periodTo,
    payDate: run.payDate,
  });
  return locked;
}

/** Records that a locked run has been paid: the date and the bank reference. Another person than the locker does it. Needs `payroll.run.pay`. */
export async function recordPayment(
  s: ScopedSession,
  input: { runId: string; paidOn: string; bankReference: string },
  options: { now?: Date } = {},
): Promise<RunRow> {
  require_(s, p['payroll.run.pay']);
  const run = await s.get(runsResource, input.runId);
  if (run.status !== 'locked') throw new ConflictError('errors.payrollRun.notLocked');
  await refuse('pay', s.actor.userId, run, s);
  if (run.kind === 'supplementary') {
    const [someone] = await s.tx
      .select({ id: payrollRunPeople.id })
      .from(payrollRunPeople)
      .where(
        and(
          eq(payrollRunPeople.orgId, s.actor.orgId),
          eq(payrollRunPeople.runId, run.id),
          ne(payrollRunPeople.state, 'excluded'),
        ),
      )
      .limit(1);
    if (!someone) throw new ConflictError('errors.payrollRun.nobodyInRun');
  }
  if (!isDate(input.paidOn)) throw new ValidationError('errors.payrollRun.badDate');
  const reference = input.bankReference.trim();
  if (reference.length < 3 || reference.length > 60)
    throw new ValidationError('errors.payrollRun.badReference');
  const todayDate = await today(s, options.now);
  if (input.paidOn > todayDate) throw new ValidationError('errors.payrollRun.paidInFuture');
  if (input.paidOn < run.lockedAt!.toISOString().slice(0, 10) && input.paidOn < run.periodFrom)
    throw new ValidationError('errors.payrollRun.badDate');
  const paid = await move(
    s,
    run,
    'paid',
    {
      paidBy: s.actor.userId,
      paidOn: input.paidOn,
      paidAt: options.now ?? new Date(),
      bankReference: reference,
    },
    'paid',
  );
  await fireRunPaid(s, {
    runId: run.id,
    kind: run.kind as 'regular' | 'supplementary' | 'off_cycle',
    legalEntityId: run.legalEntityId,
    payGroupId: run.payGroupId,
    periodFrom: run.periodFrom,
    periodTo: run.periodTo,
    payDate: run.payDate,
  });
  return paid;
}

export { seal, getFieldCipher };
