import { and, asc, eq, sql } from '@solarhr/db/orm';
import { payrollOutputFiles, payrollOutputs, type Database } from '@solarhr/db';
import { systemActor, withScope, type ScopedSession } from '@solarhr/core';
import {
  registerRunLockedHook,
  registerRunPaidHook,
  runsResource,
} from '@solarhr/module-payroll-run';
import { AUDIT, OUTPUT_ERRORS } from './constants';
import { require_, type OutputDeps } from './context';
import { gatherRun } from './gather';
import { createSlips, renderQueuedSlips } from './payslips';
import { checkAgainstRun } from './pure';
import { makeRegisterFiles, writeRegisterRows } from './register';

/*
 * Generation of a locked run's outputs: the register rows, the payslips, the register files. A hook
 * queues the run when it is locked (ids only); the worker's sweep does the work under the system
 * actor and checks every total against the run's own to the paisa: a register that does not add up
 * is never written (generation fails with a stable code and nothing is stored).
 */

export class OutputsError extends Error {
  constructor(
    readonly code: string,
    readonly fields: string[] = [],
  ) {
    super(code);
    this.name = 'OutputsError';
  }
}

export type { OutputDeps };

let hooked = false;
/** Queues outputs when a run is locked, and asks for the held pay's slips when it is paid. Idempotent. */
export function registerOutputHooks(): void {
  if (hooked) return;
  hooked = true;
  registerRunLockedHook(async (s, event) => {
    await s.tx
      .insert(payrollOutputs)
      .values({ orgId: s.actor.orgId, runId: event.runId, status: 'queued' })
      .onConflictDoNothing();
  });
  registerRunPaidHook(async (s, event) => {
    await s.tx
      .update(payrollOutputs)
      .set({ slipsPending: true })
      .where(and(eq(payrollOutputs.orgId, s.actor.orgId), eq(payrollOutputs.runId, event.runId)));
  });
}

/** Makes everything for one locked run, inside the caller's transaction. */
export async function generateRunOutputs(
  s: ScopedSession,
  runId: string,
  deps: OutputDeps = {},
): Promise<{ people: number; slips: number }> {
  const g = await gatherRun(s, runId);
  const mismatches = checkAgainstRun(g.people, g.figures);
  if (mismatches.length > 0)
    throw new OutputsError(
      OUTPUT_ERRORS.totalsMismatch,
      mismatches.map((m) => m.field),
    );
  await writeRegisterRows(s, runId, g.people);
  const { made: slips } = await createSlips(s, g);
  await makeRegisterFiles(s, runId, deps);
  await s.audit({
    action: 'payroll.outputs.generated',
    entityType: AUDIT.outputs,
    entityId: runId,
    metadata: { people: g.people.length, slips },
  });
  return { people: g.people.length, slips };
}

export interface SweepResult {
  generated: number;
  failed: number;
  slips: number;
  rendered: number;
}

/**
 * One pass of the worker: generates queued runs, makes the slips of holds released by a paid run,
 * renders queued slips and the register PDFs. Safe to repeat and to run from several workers (a run
 * is claimed by a conditional update).
 */
export async function runOutputsSweep(
  db: Database,
  options: { deps?: OutputDeps; now?: Date } = {},
): Promise<SweepResult> {
  const deps = options.deps ?? {};
  const result: SweepResult = { generated: 0, failed: 0, slips: 0, rendered: 0 };
  const queued = await db
    .select({ id: payrollOutputs.id, orgId: payrollOutputs.orgId, runId: payrollOutputs.runId })
    .from(payrollOutputs)
    .where(eq(payrollOutputs.status, 'queued'))
    .orderBy(asc(payrollOutputs.createdAt));
  for (const item of queued) {
    const claimed = await db
      .update(payrollOutputs)
      .set({ status: 'running' })
      .where(and(eq(payrollOutputs.id, item.id), eq(payrollOutputs.status, 'queued')))
      .returning({ id: payrollOutputs.id });
    if (claimed.length === 0) continue;
    try {
      const made = await withScope(db, systemActor(item.orgId), (s) =>
        generateRunOutputs(s, item.runId, deps),
      );
      await db
        .update(payrollOutputs)
        .set({
          status: 'ready',
          errorCode: null,
          peopleCount: made.people,
          generatedAt: options.now ?? new Date(),
        })
        .where(eq(payrollOutputs.id, item.id));
      result.generated += 1;
      result.slips += made.slips;
    } catch (error) {
      await db
        .update(payrollOutputs)
        .set({
          status: 'failed',
          errorCode: error instanceof OutputsError ? error.code : OUTPUT_ERRORS.failed,
        })
        .where(eq(payrollOutputs.id, item.id));
      result.failed += 1;
    }
  }

  // Holds released by a run that has since been paid: their slips are due now. A person whose held
  // register row is missing keeps the run asking (`slips_pending` stays set) and the run shows why;
  // the others' slips are made and kept.
  const pending = await db
    .select({ id: payrollOutputs.id, orgId: payrollOutputs.orgId, runId: payrollOutputs.runId })
    .from(payrollOutputs)
    .where(and(eq(payrollOutputs.status, 'ready'), eq(payrollOutputs.slipsPending, true)));
  for (const item of pending) {
    try {
      const { made, waiting } = await withScope(db, systemActor(item.orgId), async (s) => {
        const g = await gatherRun(s, item.runId);
        return createSlips(s, g, { release: true });
      });
      await db
        .update(payrollOutputs)
        .set(
          waiting.length === 0
            ? { slipsPending: false, errorCode: null }
            : { errorCode: OUTPUT_ERRORS.releaseSlipWaiting },
        )
        .where(eq(payrollOutputs.id, item.id));
      result.slips += made;
      if (waiting.length > 0) result.failed += 1;
    } catch {
      result.failed += 1;
    }
  }

  if (deps.renderer) {
    const orgs = await db.selectDistinct({ orgId: payrollOutputs.orgId }).from(payrollOutputs);
    for (const { orgId } of orgs) {
      // Register PDFs the lock-time pass could not draw (no renderer then).
      const missing = await db
        .select({ runId: payrollOutputs.runId })
        .from(payrollOutputs)
        .where(
          and(
            eq(payrollOutputs.orgId, orgId),
            eq(payrollOutputs.status, 'ready'),
            sql`not exists (select 1 from ${payrollOutputFiles} f where f.run_id = ${payrollOutputs.runId} and f.kind = 'register_pdf')`,
          ),
        );
      for (const { runId } of missing)
        await withScope(db, systemActor(orgId), (s) => makeRegisterFiles(s, runId, deps)).catch(
          () => undefined,
        );
      const out = await withScope(db, systemActor(orgId), (s) =>
        renderQueuedSlips(s, { ...deps, renderer: deps.renderer! }),
      );
      result.rendered += out.rendered;
      result.failed += out.failed;
    }
  }
  return result;
}

export interface OutputsStatus {
  /** Nothing is queued for a run that is not locked yet. */
  status: 'not_locked' | 'queued' | 'running' | 'ready' | 'failed';
  /** Stable code of why it failed (no figures). */
  errorCode: string | null;
}

/** Whether the register and the slips of a run have been made. Needs `payroll.run.read`. */
export async function outputsStatus(
  s: ScopedSession,
  input: { runId: string },
): Promise<OutputsStatus> {
  require_(s, 'payroll.run.read');
  await s.get(runsResource, input.runId);
  const [row] = await s.tx
    .select({ status: payrollOutputs.status, errorCode: payrollOutputs.errorCode })
    .from(payrollOutputs)
    .where(and(eq(payrollOutputs.orgId, s.actor.orgId), eq(payrollOutputs.runId, input.runId)));
  return row
    ? { status: row.status as OutputsStatus['status'], errorCode: row.errorCode }
    : { status: 'not_locked', errorCode: null };
}
