import { and, eq, inArray } from '@solarhr/db/orm';
import {
  legalEntityRegistrations,
  statutoryChallans,
  statutoryObligations,
  statutoryOwners,
  statutoryReminders,
  type Database,
} from '@solarhr/db';
import { notify, systemActor, withScope, type ScopedSession } from '@solarhr/core';
import { payrollRunToday } from '@solarhr/module-payroll-run';
import { EVENTS } from './constants';
import { ensureObligation, entityItems, getSettings, ownerUsers, type OwnerRef } from './calendar';
import { calendarEntitiesResource } from './resources';
import {
  REQUIRES,
  addDaysIso,
  addMonths,
  dayLabel,
  monthBounds,
  monthLabel,
  reminderKey,
  reminderPlan,
  type ObligationKind,
} from './pure';

/*
 * The reminder job. For every open obligation it tells the owner once per lead day, and the fallback
 * role once when the due date is reached. It is safe to repeat (each lead day, tier and person is
 * decided once, recorded in a table with a unique key) and it catches up after the worker was asleep:
 * when several lead days have passed it sends the closest one and records the earlier ones as skipped.
 * "Today" is the organisation's date, taken from the clock the caller passes (never the server's
 * zone).
 */

export interface ReminderResult {
  organisations: number;
  obligations: number;
  sent: number;
  skipped: number;
}

const WHAT: Record<ObligationKind, (state: string | null) => string> = {
  pf: () => 'PF return and payment',
  esi: () => 'ESI contribution',
  pt: (s) => `Professional tax${s ? ` (${s})` : ''}`,
  lwf: (s) => `Labour welfare fund${s ? ` (${s})` : ''}`,
  tds_deposit: () => 'TDS deposit',
  tds_quarterly: () => 'Quarterly TDS return',
};

function whenWords(daysToDue: number): string {
  if (daysToDue > 1) return `in ${daysToDue} days`;
  if (daysToDue === 1) return 'tomorrow';
  if (daysToDue === 0) return 'today';
  if (daysToDue === -1) return 'a day late';
  return `${-daysToDue} days late`;
}

/** Window of past months still watched for overdue obligations. */
const LOOK_BACK_MONTHS = 4;
const LOOK_AHEAD_MONTHS = 2;
/** Days after the due date an unfinished obligation is still chased. */
const CHASE_DAYS = 120;

async function runForOrganisation(
  s: ScopedSession,
  now: Date,
): Promise<Omit<ReminderResult, 'organisations'>> {
  const out = { obligations: 0, sent: 0, skipped: 0 };
  const today = await payrollRunToday(s, now);
  const settings = await getSettings(s);
  const fromMonth = addMonths(monthBounds(today).from, -LOOK_BACK_MONTHS);
  const entities = await s.list(calendarEntitiesResource);
  const entityOwners = await s.tx
    .select()
    .from(statutoryOwners)
    .where(eq(statutoryOwners.orgId, s.actor.orgId));
  const fallbackFor = async (entityId: string) =>
    ownerUsers(s, { type: 'role', ref: settings.fallbackRoleKey }, entityId, today);
  for (const entity of entities) {
    const { items } = await entityItems(
      s,
      entity.id,
      fromMonth,
      LOOK_BACK_MONTHS + LOOK_AHEAD_MONTHS + 1,
    );
    for (const item of items) {
      if (item.dueDate < addDaysIso(today, -CHASE_DAYS)) continue;
      const known = await s.tx
        .select()
        .from(statutoryObligations)
        .where(
          and(
            eq(statutoryObligations.orgId, s.actor.orgId),
            eq(statutoryObligations.legalEntityId, entity.id),
            eq(statutoryObligations.kind, item.kind),
            eq(statutoryObligations.periodFrom, item.periodFrom),
          ),
        );
      const existing = known.find((o) => (o.stateCode ?? null) === (item.stateCode ?? null));
      if (existing) {
        const confirmed = await s.tx
          .select({ kind: statutoryChallans.kind })
          .from(statutoryChallans)
          .where(
            and(
              eq(statutoryChallans.obligationId, existing.id),
              eq(statutoryChallans.status, 'confirmed'),
            ),
          );
        const done = REQUIRES[item.kind].every((k) => confirmed.some((c) => c.kind === k));
        if (done) continue;
      }
      const ownerRule: OwnerRef | null =
        existing?.ownerType && existing.ownerRef
          ? { type: existing.ownerType as 'role' | 'user', ref: existing.ownerRef }
          : (() => {
              const hit =
                entityOwners.find((o) => o.legalEntityId === entity.id && o.kind === item.kind) ??
                entityOwners.find((o) => o.legalEntityId === entity.id && o.kind === null);
              return hit ? { type: hit.ownerType as 'role' | 'user', ref: hit.ownerRef } : null;
            })();
      const owners = await ownerUsers(
        s,
        ownerRule ?? { type: 'role', ref: settings.fallbackRoleKey },
        entity.id,
        today,
      );
      const fallbacks = (await fallbackFor(entity.id)).filter((u) => !owners.includes(u));
      const decided = existing
        ? new Set(
            (
              await s.tx
                .select()
                .from(statutoryReminders)
                .where(eq(statutoryReminders.obligationId, existing.id))
            ).map((r) =>
              reminderKey({
                lead: r.leadDays,
                tier: r.tier as 'owner' | 'fallback',
                userId: r.recipientUserId,
              }),
            ),
          )
        : new Set<string>();
      const plan = reminderPlan({
        today,
        dueDate: item.dueDate,
        leadDays: settings.leadDays,
        owners,
        fallbacks,
        decided,
      });
      if (plan.send.length === 0 && plan.skip.length === 0) continue;
      out.obligations += 1;
      const ob = existing ?? (await ensureObligation(s, { legalEntityId: entity.id, ...item }));
      for (const key of plan.skip) {
        const inserted = await s.tx
          .insert(statutoryReminders)
          .values({
            orgId: s.actor.orgId,
            obligationId: ob.id,
            leadDays: key.lead,
            tier: key.tier,
            recipientUserId: key.userId,
            outcome: 'skipped',
          })
          .onConflictDoNothing()
          .returning({ id: statutoryReminders.id });
        out.skipped += inserted.length;
      }
      for (const key of plan.send) {
        const inserted = await s.tx
          .insert(statutoryReminders)
          .values({
            orgId: s.actor.orgId,
            obligationId: ob.id,
            leadDays: key.lead,
            tier: key.tier,
            recipientUserId: key.userId,
            outcome: 'sent',
          })
          .onConflictDoNothing()
          .returning({ id: statutoryReminders.id });
        if (inserted.length === 0) continue;
        await notify(s, {
          event: EVENTS.reminder,
          recipients: [key.userId],
          vars: {
            what: `${WHAT[item.kind](item.stateCode)} for ${monthLabel(item.periodFrom)}`,
            due: dayLabel(item.dueDate),
            when: whenWords(
              Math.round(
                (Date.parse(`${item.dueDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) /
                  86_400_000,
              ),
            ),
          },
          link: { path: `/staff/compliance/filings/${ob.id}` },
        });
        out.sent += 1;
      }
    }
  }
  return out;
}

/** One pass of the worker over every organisation that has a registration. Repeat as often as you like. */
export async function runReminderSweep(
  db: Database,
  options: { now?: Date } = {},
): Promise<ReminderResult> {
  const now = options.now ?? new Date();
  const orgs = await db
    .selectDistinct({ orgId: legalEntityRegistrations.orgId })
    .from(legalEntityRegistrations);
  const result: ReminderResult = { organisations: 0, obligations: 0, sent: 0, skipped: 0 };
  for (const { orgId } of orgs) {
    const one = await withScope(db, systemActor(orgId), (s) => runForOrganisation(s, now));
    result.organisations += 1;
    result.obligations += one.obligations;
    result.sent += one.sent;
    result.skipped += one.skipped;
  }
  void inArray;
  return result;
}
