import { and, asc, desc, eq, inArray } from '@solarhr/db/orm';
import {
  automationRules,
  automationRunActions,
  automationRuns,
  automationWebhookDeliveries,
  users,
} from '@solarhr/db';
import {
  AccessDeniedError,
  businessDate,
  hasPermission,
  NotFoundError,
  type ScopedSession,
} from '@solarhr/core';
import { orgTimeZone } from './engine';
import { findTrigger } from './catalogue';
import { loadPeople } from './people-index';
import { automationPermissions as p } from './permissions';
import { localStamp } from './pure';
import { createReach, mayName } from './reach';

/*
 * What a rule did. The log holds ids; a person's name is read here, under the viewer's own scope,
 * so somebody who may see a rule but not a person is told only that it was about someone.
 */

export interface RunView {
  id: string;
  on: string;
  time: string;
  status: 'done' | 'partial' | 'failed' | 'nothing' | 'dropped' | 'missed';
  /** For a `missed` line: the period, and for a schedule how many runs. */
  missed: { from: string; to: string; count?: number } | null;
  triggerKey: string;
  /** Null for a schedule, and for a person outside the viewer's scope (`hasPerson` tells them apart). */
  personName: string | null;
  hasPerson: boolean;
  actions: {
    kind: string;
    outcome: 'done' | 'skipped' | 'failed';
    reasonCode: string | null;
    recipientName: string | null;
    /** For a webhook: what has become of the message. "Done" only meant it was queued. */
    delivery: { status: string; lastError: string | null } | null;
  }[];
}

export async function listRuns(
  s: ScopedSession,
  input: { ruleId: string; limit?: number | undefined },
  now: Date = new Date(),
): Promise<RunView[]> {
  if (!hasPermission(s.actor, p['automation.rule.read'])) throw new AccessDeniedError();
  const [rule] = await s.tx
    .select({ id: automationRules.id })
    .from(automationRules)
    .where(and(eq(automationRules.orgId, s.actor.orgId), eq(automationRules.id, input.ruleId)));
  if (!rule) throw new NotFoundError('errors.automation.ruleNotFound');
  const runs = await s.tx
    .select()
    .from(automationRuns)
    .where(eq(automationRuns.ruleId, rule.id))
    .orderBy(desc(automationRuns.ranAt), desc(automationRuns.id))
    .limit(Math.min(input.limit ?? 50, 200));
  if (runs.length === 0) return [];
  const actions = await s.tx
    .select()
    .from(automationRunActions)
    .where(
      inArray(
        automationRunActions.runId,
        runs.map((r) => r.id),
      ),
    )
    .orderBy(asc(automationRunActions.position), asc(automationRunActions.createdAt));
  const timeZone = await orgTimeZone(s.tx, s.actor.orgId);
  const people = runs.some((r) => r.personId)
    ? await loadPeople(s, businessDate(timeZone, now))
    : null;
  const recipientIds = [
    ...new Set(actions.flatMap((a) => (a.recipientUserId ? [a.recipientUserId] : []))),
  ];
  const recipients = new Map(
    recipientIds.length === 0
      ? []
      : (
          await s.tx
            .select({ id: users.id, name: users.name })
            .from(users)
            .where(inArray(users.id, recipientIds))
        ).map((u) => [u.id, u.name]),
  );
  const deliveryIds = actions.flatMap((a) => (a.deliveryId ? [a.deliveryId] : []));
  const deliveries = new Map(
    deliveryIds.length === 0
      ? []
      : (
          await s.tx
            .select({
              id: automationWebhookDeliveries.id,
              status: automationWebhookDeliveries.status,
              lastError: automationWebhookDeliveries.lastError,
            })
            .from(automationWebhookDeliveries)
            .where(inArray(automationWebhookDeliveries.id, deliveryIds))
        ).map((d) => [d.id, { status: d.status, lastError: d.lastError }]),
  );
  // Who each run was about, only for those the viewer could have been told about.
  const reach = createReach(s);
  const shown = new Map<string, string>();
  for (const run of runs) {
    const person = run.personId ? people?.byId.get(run.personId) : undefined;
    const trigger = findTrigger(run.triggerKey);
    if (!person || !trigger || !s.actor.userId || !people) continue;
    const about = { person, people, alsoNeeds: run.detail?.needs };
    if (await mayName(reach, s.actor.userId, trigger, about)) {
      shown.set(run.id, person.name);
    }
  }
  return runs.map((run) => {
    const stamp = localStamp(run.ranAt, timeZone);
    return {
      id: run.id,
      on: stamp.slice(0, 10),
      time: stamp.slice(11),
      status: run.status as RunView['status'],
      missed:
        run.status === 'missed' && run.detail?.from && run.detail.to
          ? {
              from: run.detail.from,
              to: run.detail.to,
              ...(run.detail.count ? { count: run.detail.count } : {}),
            }
          : null,
      triggerKey: run.triggerKey,
      personName: shown.get(run.id) ?? null,
      hasPerson: run.personId !== null,
      actions: actions
        .filter((a) => a.runId === run.id)
        .map((a) => ({
          kind: a.kind,
          outcome: a.outcome as 'done' | 'skipped' | 'failed',
          reasonCode: a.reasonCode,
          recipientName: a.recipientUserId ? (recipients.get(a.recipientUserId) ?? null) : null,
          delivery: a.deliveryId ? (deliveries.get(a.deliveryId) ?? null) : null,
        })),
    };
  });
}
