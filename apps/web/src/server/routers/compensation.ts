import { z } from 'zod';
import {
  checkBudgetAgainstBand,
  contributionInput,
  contributionOverview,
  createDraftVersion,
  createStructure,
  componentHistory,
  componentInput,
  compensationPermissions as p,
  discardDraftVersion,
  draftInput,
  employmentFactsList,
  exceptionInput,
  getStructure,
  getVersion,
  assignmentInput,
  listAssignmentRows,
  listComponents,
  listExceptions,
  listGradeMaps,
  listGrades,
  listStructures,
  orgToday,
  payOverview,
  policyMatrix,
  previewBreakdown,
  previewInput,
  proposeContribution,
  proposeGradeMap,
  proposePayAssignment,
  registerCompensationModule,
  requestException,
  revealException,
  revealPayAssignment,
  saveComponent,
  saveDraftVersion,
  StructureInvalidError,
  structureInput,
  submitStructureVersion,
  validateStoredVersion,
  validateVersionContent,
  wageFlagsByCategory,
  workStates,
  type StructureReport,
} from '@solarhr/module-compensation';
import { registerSalaryBandCheck } from '@solarhr/module-recruitment';
import { TRPCError } from '@trpc/server';
import { hasPermission } from '@solarhr/core';
import { authedProcedure, permissionProcedure, router } from '../trpc';

/*
 * Compensation setup (WP-30). Every procedure names the permission it needs (in addition to the
 * services, which check the same permission and the person-level scope again), and money never
 * crosses the wire as a number: amounts are paise in text, pay is masked unless revealed.
 *
 * Start-up wiring of this module lives here, because this file is the module's entry in the web
 * server: the approval entities and the career-timeline source are declared, and the salary-band
 * check of requisition budgets is registered with the recruitment module.
 */
registerCompensationModule();
registerSalaryBandCheck((s, input) =>
  checkBudgetAgainstBand(s, {
    gradeCode: input.gradeCode,
    minPaise: input.minPaise,
    maxPaise: input.maxPaise,
    asOf: input.asOf,
  }),
);

const id = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** A validation report as JSON: money in paise text, diagnostics as they are. */
function reportJson(report: StructureReport) {
  return {
    ok: report.ok,
    diagnostics: report.diagnostics,
    engineProblems: report.engineProblems,
    warnings: report.warnings,
    unchecked: report.unchecked.map((u) => ({
      ...u,
      annualPayPaise: u.annualPayPaise?.toString() ?? null,
    })),
    findings: report.findings.map((f) => ({
      ...f,
      annualPayPaise: f.annualPayPaise.toString(),
      excessPaise: f.excessPaise.toString(),
      excludedTotalPaise: f.excludedTotalPaise.toString(),
      totalRemunerationPaise: f.totalRemunerationPaise.toString(),
      components: f.components.map((c) => ({ ...c, amountPaise: c.amountPaise.toString() })),
    })),
    checked: report.checked.map((c) => ({
      ...c,
      annualPayPaise: c.annualPayPaise.toString(),
      addBackPaise: c.addBackPaise.toString(),
    })),
  };
}

/** A refused submission comes back as data (the report), not as an error string. */
async function refusable<T>(work: () => Promise<T>) {
  try {
    return { ok: true as const, value: await work() };
  } catch (error) {
    if (error instanceof StructureInvalidError)
      return { ok: false as const, report: reportJson(error.report) };
    throw error;
  }
}

/**
 * The organisation's date (its own time zone), computed here once and handed to the screens. No
 * screen works out "today" from the browser's clock: server and browser can be on different days
 * (a few hours every night between UTC and India), which breaks hydration and shows the wrong
 * day. Any compensation read permission is enough.
 */
const READ_PERMISSIONS = [
  p['compensation.component.read'],
  p['compensation.structure.read'],
  p['compensation.policy.read'],
  p['compensation.pay.read'],
  p['compensation.contribution.read'],
  p['compensation.exception.read'],
];
const today = authedProcedure.query(({ ctx }) => {
  if (!READ_PERMISSIONS.some((permission) => hasPermission(ctx.actor, permission)))
    throw new TRPCError({ code: 'FORBIDDEN', message: 'errors.core.accessDenied' });
  return ctx.scope((s) => orgToday(s.tx, s.actor.orgId));
});

const policy = router({
  matrix: permissionProcedure(p['compensation.policy.read'])
    .input(z.object({ asOf: date.optional() }).optional())
    .query(({ ctx, input }) =>
      ctx.scope(async (s) => {
        const asOf = input?.asOf ?? (await orgToday(s.tx, s.actor.orgId));
        const rows = await policyMatrix(s, asOf);
        return {
          asOf,
          rows: rows.map((r) => ({
            grade: r.grade,
            noticeDays: r.policy.noticeDays,
            probationMonths: r.policy.probationMonths,
            approvalLimitPaise: r.policy.approvalLimitPaise?.toString() ?? null,
            travelClass: r.policy.travelClass,
            band: r.policy.band
              ? {
                  minPaise: r.policy.band.minPaise.toString(),
                  maxPaise: r.policy.band.maxPaise.toString(),
                }
              : null,
            allowances: r.allowances.map((a) => ({
              key: a.key,
              perDay: a.perDay,
              paise: a.paise?.toString() ?? null,
              byTier: a.byTier
                ? Object.fromEntries(Object.entries(a.byTier).map(([k, v]) => [k, v.toString()]))
                : null,
            })),
          })),
        };
      }),
    ),
  grades: permissionProcedure(p['compensation.policy.read']).query(({ ctx }) =>
    ctx.scope((s) => listGrades(s)),
  ),
});

const components = router({
  list: permissionProcedure(p['compensation.component.read']).query(({ ctx }) =>
    ctx.scope((s) => listComponents(s)),
  ),
  history: permissionProcedure(p['compensation.component.read'])
    .input(z.object({ code: z.string().max(64) }))
    .query(({ ctx, input }) => ctx.scope((s) => componentHistory(s, input.code))),
  flags: permissionProcedure(p['compensation.component.read'])
    .input(z.object({ date: date.optional() }).optional())
    .query(({ ctx, input }) => ctx.scope((s) => wageFlagsByCategory(s, input?.date))),
  save: permissionProcedure(p['compensation.component.manage'])
    .input(componentInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => saveComponent(s, input))),
});

const structures = router({
  list: permissionProcedure(p['compensation.structure.read']).query(({ ctx }) =>
    ctx.scope((s) => listStructures(s)),
  ),
  get: permissionProcedure(p['compensation.structure.read'])
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => getStructure(s, input.id))),
  version: permissionProcedure(p['compensation.structure.read'])
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => getVersion(s, input.id))),
  create: permissionProcedure(p['compensation.structure.manage'])
    .input(structureInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => createStructure(s, input))),
  createDraft: permissionProcedure(p['compensation.structure.manage'])
    .input(z.object({ structureId: id, draft: draftInput }))
    .mutation(({ ctx, input }) =>
      ctx.scope(async (s) => {
        const made = await createDraftVersion(s, input.structureId, input.draft);
        return { id: made.id, report: reportJson(made.report) };
      }),
    ),
  saveDraft: permissionProcedure(p['compensation.structure.manage'])
    .input(z.object({ versionId: id, draft: draftInput }))
    .mutation(({ ctx, input }) =>
      ctx.scope(async (s) =>
        reportJson((await saveDraftVersion(s, input.versionId, input.draft)).report),
      ),
    ),
  /** Validates content that is not saved yet (the designer calls it while typing). */
  check: permissionProcedure(p['compensation.structure.read'])
    .input(draftInput)
    .query(({ ctx, input }) =>
      ctx.scope(async (s) => {
        const components = input.components.map((c) => ({
          ...c,
          eligibility: c.eligibility?.trim() ? c.eligibility : null,
        }));
        return reportJson(
          await validateVersionContent(s, {
            components,
            effectiveFrom: input.effectiveFrom,
            effectiveTo: null,
            grades: input.grades,
            levels: input.levels,
          }),
        );
      }),
    ),
  validate: permissionProcedure(p['compensation.structure.read'])
    .input(z.object({ versionId: id }))
    .query(({ ctx, input }) =>
      ctx.scope(async (s) => reportJson(await validateStoredVersion(s, input.versionId))),
    ),
  preview: permissionProcedure(p['compensation.structure.read'])
    .input(previewInput)
    .query(({ ctx, input }) => ctx.scope((s) => previewBreakdown(s, input))),
  submit: permissionProcedure(p['compensation.structure.manage'])
    .input(z.object({ versionId: id }))
    .mutation(({ ctx, input }) =>
      ctx.scope(async (s) => {
        const outcome = await refusable(() => submitStructureVersion(s, input.versionId));
        return outcome.ok ? { ok: true as const, ...outcome.value } : outcome;
      }),
    ),
  discard: permissionProcedure(p['compensation.structure.manage'])
    .input(z.object({ versionId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => discardDraftVersion(s, input.versionId))),
  states: permissionProcedure(p['compensation.structure.read']).query(({ ctx }) =>
    ctx.scope((s) => workStates(s)),
  ),
  gradeMaps: router({
    list: permissionProcedure(p['compensation.structure.read']).query(({ ctx }) =>
      ctx.scope((s) => listGradeMaps(s)),
    ),
    propose: permissionProcedure(p['compensation.structure.manage'])
      .input(z.object({ gradeId: id, structureId: id, effectiveFrom: date }))
      .mutation(({ ctx, input }) =>
        ctx.scope(async (s) => {
          const outcome = await refusable(() => proposeGradeMap(s, input));
          return outcome.ok ? { ok: true as const, ...outcome.value } : outcome;
        }),
      ),
  }),
});

const pay = router({
  list: permissionProcedure(p['compensation.pay.read']).query(({ ctx }) =>
    ctx.scope((s) => listAssignmentRows(s)),
  ),
  overview: permissionProcedure(p['compensation.pay.read'])
    .input(z.object({ employmentId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => payOverview(s, input.employmentId))),
  propose: permissionProcedure(p['compensation.pay.manage'])
    .input(z.object({ employmentId: id, assignment: assignmentInput }))
    .mutation(({ ctx, input }) =>
      ctx.scope(async (s) => {
        const outcome = await refusable(() =>
          proposePayAssignment(s, input.employmentId, input.assignment),
        );
        return outcome.ok ? { ok: true as const, ...outcome.value } : outcome;
      }),
    ),
  reveal: permissionProcedure(p['compensation.pay.read'])
    .input(z.object({ assignmentId: id, reason: z.string().max(300) }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => revealPayAssignment(s, input.assignmentId, input.reason)),
    ),
  /** People in scope to choose from (name, code, grade): no pay, no personal contact data. */
  employees: permissionProcedure(p['compensation.pay.read']).query(({ ctx }) =>
    ctx.scope(async (s) => {
      const today = await orgToday(s.tx, s.actor.orgId);
      const list = await employmentFactsList(s, today, p['compensation.pay.read']);
      return list
        .filter((f) => f.endDate === null || f.endDate >= today)
        .map((f) => ({
          employmentId: f.employmentId,
          personId: f.personId,
          name: f.personName,
          code: f.employeeCode,
          title: f.title,
          gradeCode: f.gradeCode,
          startDate: f.startDate,
        }));
    }),
  ),
});

const contributions = router({
  overview: permissionProcedure(p['compensation.contribution.read'])
    .input(z.object({ employmentId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => contributionOverview(s, input.employmentId))),
  propose: permissionProcedure(p['compensation.contribution.manage'])
    .input(z.object({ employmentId: id, setting: contributionInput }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => proposeContribution(s, input.employmentId, input.setting)),
    ),
});

const exceptions = router({
  list: permissionProcedure(p['compensation.exception.read'])
    .input(z.object({ employmentId: id.optional() }).optional())
    .query(({ ctx, input }) => ctx.scope((s) => listExceptions(s, input ?? {}))),
  request: permissionProcedure(p['compensation.exception.manage'])
    .input(z.object({ employmentId: id, exception: exceptionInput }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => requestException(s, input.employmentId, input.exception)),
    ),
  reveal: permissionProcedure(p['compensation.exception.read'])
    .input(z.object({ id, reason: z.string().max(300) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => revealException(s, input.id, input.reason))),
});

export const compensation = router({
  today,
  policy,
  components,
  structures,
  pay,
  contributions,
  exceptions,
});
