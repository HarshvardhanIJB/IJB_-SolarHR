import { z } from 'zod';
import {
  KINDS,
  approveCycle,
  approveRelease,
  cancelCycle,
  closeZeroCycle,
  computeCycleNow,
  createCycle,
  createScheme,
  enterInput,
  getCycle,
  getCycleLine,
  getMyStatement,
  getScheme,
  incentivePermissions as p,
  inputPeople,
  listCycles,
  listInputs,
  listSchemes,
  myStatements,
  proposeVersion,
  requestRelease,
  schemeSpecSchema,
  sendBackCycle,
  sendForVerification,
  statementLink,
  teamIncentives,
  verifyCycle,
  voidInput,
} from '@solarhr/module-incentives';
import { permissionProcedure, router } from '../trpc';

/*
 * Incentives (WP-44). Every procedure goes through the module's services, which apply permission,
 * scope and the separate-people rules again; this file checks the shape of the input. Amounts that
 * travel in and out are text paise (or rupees, in forms); measured values are decimal text.
 */

const id = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const comment = z.string().max(500);

const share = z.object({
  personId: id,
  bps: z.number().int().optional(),
  role: z.string().max(32).optional(),
});

export const incentivesRouter = router({
  schemes: router({
    list: permissionProcedure(p['incentives.scheme.read']).query(({ ctx }) =>
      ctx.scope((s) => listSchemes(s)),
    ),
    get: permissionProcedure(p['incentives.scheme.read'])
      .input(z.object({ schemeId: id }))
      .query(({ ctx, input }) => ctx.scope((s) => getScheme(s, input.schemeId))),
    create: permissionProcedure(p['incentives.scheme.manage'])
      .input(
        z.object({
          code: z.string().max(24),
          name: z.string().max(120),
          kind: z.enum(KINDS),
          description: z.string().max(500).optional(),
          effectiveFrom: date,
          spec: schemeSpecSchema,
        }),
      )
      .mutation(({ ctx, input }) => ctx.scope((s) => createScheme(s, input))),
    propose: permissionProcedure(p['incentives.scheme.manage'])
      .input(
        z.object({
          schemeId: id,
          effectiveFrom: date,
          changeNote: z.string().max(500),
          spec: schemeSpecSchema,
        }),
      )
      .mutation(({ ctx, input }) =>
        ctx.scope((s) =>
          proposeVersion(s, input.schemeId, {
            effectiveFrom: input.effectiveFrom,
            changeNote: input.changeNote,
            spec: input.spec,
          }),
        ),
      ),
  }),
  inputs: router({
    list: permissionProcedure(p['incentives.input.read'])
      .input(
        z
          .object({ schemeId: id.optional(), from: date.optional(), to: date.optional() })
          .optional(),
      )
      .query(({ ctx, input }) => ctx.scope((s) => listInputs(s, input ?? {}))),
    people: permissionProcedure(p['incentives.input.enter']).query(({ ctx }) =>
      ctx.scope((s) => inputPeople(s)),
    ),
    enter: permissionProcedure(p['incentives.input.enter'])
      .input(
        z.object({
          schemeId: id,
          measure: z.enum(['value', 'target']),
          personId: id.optional(),
          departmentId: id.optional(),
          ref: z.string().max(120),
          periodFrom: date,
          periodTo: date,
          occurredOn: date.optional(),
          value: z.string().max(24),
          shares: z.array(share).max(30),
          evidence: z.string().max(500),
        }),
      )
      .mutation(({ ctx, input }) => ctx.scope((s) => enterInput(s, input))),
    void: permissionProcedure(p['incentives.input.enter'])
      .input(z.object({ inputId: id, reason: comment }))
      .mutation(({ ctx, input }) => ctx.scope((s) => voidInput(s, input.inputId, input.reason))),
  }),
  cycles: router({
    list: permissionProcedure(p['incentives.cycle.read'])
      .input(
        z.object({ schemeId: id.optional(), status: z.string().max(20).optional() }).optional(),
      )
      .query(({ ctx, input }) => ctx.scope((s) => listCycles(s, input ?? {}))),
    get: permissionProcedure(p['incentives.cycle.read'])
      .input(z.object({ cycleId: id }))
      .query(({ ctx, input }) => ctx.scope((s) => getCycle(s, input.cycleId))),
    line: permissionProcedure(p['incentives.cycle.read'])
      .input(z.object({ cycleId: id, personId: id }))
      .query(({ ctx, input }) => ctx.scope((s) => getCycleLine(s, input.cycleId, input.personId))),
    create: permissionProcedure(p['incentives.cycle.prepare'])
      .input(z.object({ schemeId: id, route: z.enum(['next_regular', 'off_cycle']).optional() }))
      .mutation(({ ctx, input }) => ctx.scope((s) => createCycle(s, input))),
    compute: permissionProcedure(p['incentives.cycle.prepare'])
      .input(z.object({ cycleId: id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => computeCycleNow(s, input.cycleId))),
    send: permissionProcedure(p['incentives.cycle.prepare'])
      .input(z.object({ cycleId: id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => sendForVerification(s, input))),
    verify: permissionProcedure(p['incentives.cycle.verify'])
      .input(z.object({ cycleId: id, comment: comment.optional() }))
      .mutation(({ ctx, input }) => ctx.scope((s) => verifyCycle(s, input))),
    approve: permissionProcedure(p['incentives.cycle.approve'])
      .input(z.object({ cycleId: id, comment: comment.optional() }))
      .mutation(({ ctx, input }) => ctx.scope((s) => approveCycle(s, input))),
    close: permissionProcedure(p['incentives.cycle.approve'])
      .input(z.object({ cycleId: id, reason: comment }))
      .mutation(({ ctx, input }) => ctx.scope((s) => closeZeroCycle(s, input))),
    cancel: permissionProcedure(p['incentives.cycle.prepare'])
      .input(z.object({ cycleId: id, reason: comment }))
      .mutation(({ ctx, input }) => ctx.scope((s) => cancelCycle(s, input))),
    requestRelease: permissionProcedure(p['incentives.cycle.prepare'])
      .input(z.object({ lineId: id, reason: comment }))
      .mutation(({ ctx, input }) => ctx.scope((s) => requestRelease(s, input))),
    approveRelease: permissionProcedure(p['incentives.cycle.approve'])
      .input(z.object({ lineId: id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => approveRelease(s, input))),
    sendBack: permissionProcedure(p['incentives.cycle.read'])
      .input(z.object({ cycleId: id, comment }))
      .mutation(({ ctx, input }) => ctx.scope((s) => sendBackCycle(s, input))),
  }),
  mine: router({
    list: permissionProcedure(p['incentives.statement.own']).query(({ ctx }) =>
      ctx.scope((s) => myStatements(s)),
    ),
    get: permissionProcedure(p['incentives.statement.own'])
      .input(z.object({ cycleId: id }))
      .query(({ ctx, input }) => ctx.scope((s) => getMyStatement(s, input.cycleId))),
    link: permissionProcedure(p['incentives.statement.own'])
      .input(z.object({ cycleId: id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => statementLink(s, input.cycleId))),
  }),
  team: router({
    list: permissionProcedure(p['incentives.team.read']).query(({ ctx }) =>
      ctx.scope((s) => teamIncentives(s)),
    ),
  }),
});
