import { z } from 'zod';
import { hasPermission, type Actor } from '@solarhr/core';
import {
  closeSentBack,
  completeTask,
  createEndpoint,
  dismissTrouble,
  dryRun,
  editorOptions,
  getRule,
  listDeliveries,
  listEndpoints,
  listMyTasks,
  listRules,
  listRuns,
  ruleTasks,
  saveRule,
  sendTest,
  setEndpointActive,
  setRuleEnabled,
  setTaskItem,
} from '@solarhr/module-automation';
import { anyPermissionProcedure, authedProcedure, permissionProcedure, router } from '../trpc';

/*
 * Automation (CORE-13). Every procedure about rules and addresses requires its permission here and
 * again in the module's services. The task procedures ask for none: they reach only the caller's own
 * tasks. A dry run is a mutation so that a definition is never put in a link.
 */

const id = z.uuid();
const definition = z.unknown();

const read = permissionProcedure('automation.rule.read');
const manage = permissionProcedure('automation.rule.manage');
const webhooks = permissionProcedure('automation.webhook.manage');
const approve = permissionProcedure('automation.rule.approve');
const readAddresses = anyPermissionProcedure('automation.rule.read', 'automation.webhook.manage');

/** What the screens offer the caller; every procedure checks again. */
const canOf = (actor: Actor) => ({
  manage: hasPermission(actor, 'automation.rule.manage'),
  webhooks: hasPermission(actor, 'automation.webhook.manage'),
});

export const automationRouter = router({
  rules: router({
    list: read.query(({ ctx }) =>
      ctx.scope(async (s) => ({ rules: await listRules(s), can: canOf(ctx.actor) })),
    ),
    get: read.input(z.object({ id })).query(({ ctx, input }) =>
      ctx.scope(async (s) => {
        const rule = await getRule(s, input.id);
        const tasks = await ruleTasks(s, rule.id);
        return { ...rule, tasks };
      }),
    ),
    runs: read
      .input(z.object({ ruleId: id, limit: z.number().int().min(1).max(200).optional() }))
      .query(({ ctx, input }) => ctx.scope((s) => listRuns(s, input))),
    options: manage.query(({ ctx }) => ctx.scope((s) => editorOptions(s))),
    save: manage
      .input(
        z.object({
          ruleId: id.optional(),
          name: z.string().max(200),
          definition,
          enable: z.boolean().optional(),
        }),
      )
      .mutation(({ ctx, input }) =>
        ctx.scope((s) => saveRule(s, { ...input, definition: input.definition })),
      ),
    setEnabled: manage
      .input(z.object({ ruleId: id, on: z.boolean() }))
      .mutation(({ ctx, input }) => ctx.scope((s) => setRuleEnabled(s, input))),
    dismissTrouble: manage
      .input(z.object({ ruleId: id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => dismissTrouble(s, input.ruleId))),
    closeSentBack: approve
      .input(z.object({ ruleId: id, reason: z.string().max(400) }))
      .mutation(({ ctx, input }) => ctx.scope((s) => closeSentBack(s, input))),
    dryRun: manage
      .input(z.object({ definition }))
      .mutation(({ ctx, input }) => ctx.scope((s) => dryRun(s, input.definition))),
  }),
  webhooks: router({
    endpoints: readAddresses.query(({ ctx }) =>
      ctx.scope(async (s) => ({ endpoints: await listEndpoints(s), can: canOf(ctx.actor) })),
    ),
    deliveries: readAddresses
      .input(z.object({ ruleId: id.optional() }))
      .query(({ ctx, input }) => ctx.scope((s) => listDeliveries(s, input))),
    create: webhooks
      .input(z.object({ name: z.string().max(200), url: z.string().max(600) }))
      .mutation(({ ctx, input }) => ctx.scope((s) => createEndpoint(s, input))),
    setActive: webhooks
      .input(z.object({ id, active: z.boolean() }))
      .mutation(({ ctx, input }) => ctx.scope((s) => setEndpointActive(s, input))),
    sendTest: webhooks
      .input(z.object({ id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => sendTest(s, input.id))),
  }),
  tasks: router({
    mine: authedProcedure
      .input(z.object({ includeDone: z.boolean().optional() }))
      .query(({ ctx, input }) => ctx.scope((s) => listMyTasks(s, input))),
    complete: authedProcedure
      .input(z.object({ id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => completeTask(s, input.id))),
    setItem: authedProcedure
      .input(z.object({ taskId: id, index: z.number().int().min(0).max(100), done: z.boolean() }))
      .mutation(({ ctx, input }) => ctx.scope((s) => setTaskItem(s, input))),
  }),
});
