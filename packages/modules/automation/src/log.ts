import { and, asc, desc, eq, inArray } from '@solarhr/db/orm';
import { automationRules, automationRunActions, automationRuns, users } from '@solarhr/db';
import {
  AccessDeniedError,
  businessDate,
  hasPermission,
  NotFoundError,
  type ScopedSession,
} from '@solarhr/core';
import { orgTimeZone } from './engine';
import { loadPeople } from './people-index';
import { automationPermissions as p } from './permissions';
import { localStamp } from './pure';

/*
 * What a rule did. The log holds ids; a person's name is read here, under the viewer's own scope,
 * so somebody who may see a rule but not a person is told only that it was about someone.
 */

export interface RunView {
  id: string;
  on: string;
  time: string;
  status: 'done' | 'partial' | 'failed';
  triggerKey: string;
  /** Null for a schedule, and for a person outside the viewer's scope (`hasPerson` tells them apart). */
  personName: string | null;
  hasPerson: boolean;
  actions: {
    kind: string;
    outcome: 'done' | 'skipped' | 'failed';
    reasonCode: string | null;
    recipientName: string | null;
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
  return runs.map((run) => {
    const stamp = localStamp(run.ranAt, timeZone);
    return {
      id: run.id,
      on: stamp.slice(0, 10),
      time: stamp.slice(11),
      status: run.status as RunView['status'],
      triggerKey: run.triggerKey,
      personName: run.personId ? (people?.byId.get(run.personId)?.name ?? null) : null,
      hasPerson: run.personId !== null,
      actions: actions
        .filter((a) => a.runId === run.id)
        .map((a) => ({
          kind: a.kind,
          outcome: a.outcome as 'done' | 'skipped' | 'failed',
          reasonCode: a.reasonCode,
          recipientName: a.recipientUserId ? (recipients.get(a.recipientUserId) ?? null) : null,
        })),
    };
  });
}
