import { randomUUID } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import {
  automationTasks,
  automationWebhookDeliveries,
  automationWebhookEndpoints,
} from '@solarhr/db';
import { assertNoSensitiveText, hasPermission, notify, type ScopedSession } from '@solarhr/core';
import { findField, type Occurrence, type TriggerDef } from './catalogue';
import { automationEvents } from './events';
import type { PeopleIndex, PersonInfo } from './people-index';
import { AUDIT, automationPermissions as p } from './permissions';
import {
  addDays,
  fillTemplate,
  spokenDate,
  type Action,
  type Definition,
  type PersonalField,
} from './pure';
import { createReach, usersOfRole, variableNeeds, type Reach } from './reach';

/*
 * What a firing would do, worked out before anything is done: the dry run shows this list and the
 * run carries it out, so the two cannot disagree. Each item either has a reason for being skipped or
 * a `run`, which may still find a reason of its own (a field already set).
 */

export interface PlannedAction {
  position: number;
  kind: Action['kind'];
  recipientUserId: string | null;
  /** Null when it will be done. */
  skip: string | null;
  /** The message a webhook action queued, set by its run. */
  deliveryId?: string;
  run?: (s: ScopedSession, runId: string) => Promise<string | null>;
}

export interface PlanContext {
  ruleId: string;
  definition: Definition;
  trigger: TriggerDef<unknown>;
  people: PeopleIndex;
  today: string;
  now: Date;
}

const personal = (person: PersonInfo, field: PersonalField): string | null =>
  field === 'personName'
    ? person.name
    : field === 'workEmail'
      ? person.workEmail
      : field === 'employeeCode'
        ? person.employeeCode
        : field === 'jobTitle'
          ? person.title
          : person.department;

export async function planActions(
  s: ScopedSession,
  context: PlanContext,
  occurrence: Occurrence,
  reach: Reach = createReach(s),
): Promise<PlannedAction[]> {
  const out: PlannedAction[] = [];
  const { definition, trigger, people, today, now } = context;
  // What the words are filled with: dates as a notification says them.
  const vars = {
    ...occurrence.vars,
    ...(occurrence.vars.date ? { date: spokenDate(occurrence.vars.date) } : {}),
  };
  const rules = {
    audience: trigger.audience,
    alsoNeeds: occurrence.alsoNeeds,
    excludeSubject: trigger.excludeSubject,
  };

  /** The logins a recipient names, each with why it is left out, if it is. */
  const recipients = async (
    to:
      { type: 'person'; userId: string } | { type: 'role'; roleKey: string } | { type: 'manager' },
    texts: readonly string[],
  ): Promise<{ userId: string | null; skip: string | null }[]> => {
    let ids: string[];
    if (to.type === 'person') ids = [to.userId];
    else if (to.type === 'role') {
      ids = await usersOfRole(s.tx, s.actor.orgId, to.roleKey, today);
    } else {
      const manager = occurrence.person ? people.managerUserId(occurrence.person) : null;
      if (!manager) return [{ userId: null, skip: 'no_manager' }];
      ids = [manager];
    }
    if (ids.length === 0) return [{ userId: null, skip: 'no_recipient' }];
    const found: { userId: string; skip: string | null }[] = [];
    for (const userId of ids) {
      // The author's reach: a rule tells nobody its author cannot see.
      if (!people.wholeCompany && !people.byUserId.has(userId) && userId !== s.actor.userId) {
        found.push({ userId, skip: 'recipient_outside_author' });
        continue;
      }
      const told = await reach.told(userId, occurrence.person, {
        ...rules,
        variableNeeds: variableNeeds(trigger, texts),
        asLineManager: to.type === 'manager' && trigger.lineManagerMayBeTold,
      });
      found.push({ userId, skip: told === 'yes' ? null : told });
    }
    return found;
  };

  for (const [position, action] of definition.actions.entries()) {
    const base = { position, kind: action.kind };
    if (action.kind === 'notify') {
      for (const who of await recipients(action.to, [action.title, action.message])) {
        out.push({
          ...base,
          recipientUserId: who.userId,
          skip: who.skip,
          ...(who.skip
            ? {}
            : {
                run: async (inner: ScopedSession) => {
                  const sent = await notify(inner, {
                    event: automationEvents.alert,
                    recipients: [who.userId!],
                    vars: {
                      title: fillTemplate(action.title, vars),
                      message: fillTemplate(action.message, vars),
                    },
                  });
                  // Nothing written: the person has switched this notice off everywhere.
                  return sent.inApp + sent.queued > 0 ? null : 'not_delivered';
                },
              }),
        });
      }
    } else if (action.kind === 'task') {
      for (const who of await recipients(action.to, [action.title, ...action.items])) {
        out.push({
          ...base,
          recipientUserId: who.userId,
          skip: who.skip,
          ...(who.skip
            ? {}
            : {
                run: async (inner: ScopedSession, runId: string) => {
                  const title = fillTemplate(action.title, vars).slice(0, 300);
                  const items = action.items.map((text) => ({
                    text: fillTemplate(text, vars).slice(0, 300),
                    done: false,
                  }));
                  assertNoSensitiveText('task', [title, ...items.map((i) => i.text)].join('\n'));
                  const dueDate = addDays(today, action.dueInDays);
                  const id = randomUUID();
                  await inner.tx.insert(automationTasks).values({
                    id,
                    orgId: inner.actor.orgId,
                    ruleId: context.ruleId,
                    runId,
                    assigneeUserId: who.userId!,
                    title,
                    items,
                    dueDate,
                  });
                  // No title in the audit log: it may name the person, and only two may read it.
                  await inner.audit({
                    action: 'automation.task.create',
                    entityType: AUDIT.task,
                    entityId: id,
                    after: { ruleId: context.ruleId, assigneeUserId: who.userId, dueDate },
                  });
                  await notify(inner, {
                    event: automationEvents.taskAssigned,
                    recipients: [who.userId!],
                    vars: { title, dueDate: spokenDate(dueDate) },
                    link: { path: '/staff/tasks' },
                  });
                  return null;
                },
              }),
        });
      }
    } else if (action.kind === 'set_field') {
      const field = findField(action.field);
      const record = occurrence.record;
      const skip = !field
        ? 'field_not_allowed'
        : !record || record.type !== field.record
          ? 'no_record'
          : null;
      out.push({
        ...base,
        recipientUserId: null,
        skip,
        ...(skip
          ? {}
          : {
              run: async (inner: ScopedSession, runId: string) => {
                const result = await field!.apply(inner, record!.id, action.value, {
                  ruleId: context.ruleId,
                  runId,
                });
                if (result === 'done') return null;
                return result === 'already' ? 'field_already_set' : 'record_changed';
              },
            }),
      });
    } else {
      const [endpoint] = await s.tx
        .select({ id: automationWebhookEndpoints.id, active: automationWebhookEndpoints.active })
        .from(automationWebhookEndpoints)
        .where(
          and(
            eq(automationWebhookEndpoints.orgId, s.actor.orgId),
            eq(automationWebhookEndpoints.id, action.endpointId),
          ),
        );
      const skip = !hasPermission(s.actor, p['automation.webhook.manage'])
        ? 'author_may_not_send'
        : !endpoint
          ? 'endpoint_missing'
          : !endpoint.active
            ? 'endpoint_off'
            : null;
      const planned: PlannedAction = {
        ...base,
        recipientUserId: null,
        skip,
        ...(skip
          ? {}
          : {
              run: async (inner: ScopedSession, runId: string) => {
                const event = `automation.${trigger.key}`;
                const person = occurrence.person;
                const payload = {
                  event,
                  ruleId: context.ruleId,
                  occurredAt: now.toISOString(),
                  personId: person?.personId ?? null,
                  record: occurrence.record,
                  ...(person && action.include.length > 0
                    ? {
                        person: Object.fromEntries(
                          action.include.map((f) => [f, personal(person, f)]),
                        ),
                      }
                    : {}),
                };
                const id = randomUUID();
                await inner.tx.insert(automationWebhookDeliveries).values({
                  id,
                  orgId: inner.actor.orgId,
                  endpointId: action.endpointId,
                  runId,
                  event,
                  payload,
                  nextAttemptAt: now,
                });
                await inner.audit({
                  action: 'automation.webhook.queue',
                  entityType: AUDIT.delivery,
                  entityId: id,
                  after: { endpointId: action.endpointId, event, personalFields: action.include },
                });
                planned.deliveryId = id;
                return null;
              },
            }),
      };
      out.push(planned);
    }
  }
  return out;
}
