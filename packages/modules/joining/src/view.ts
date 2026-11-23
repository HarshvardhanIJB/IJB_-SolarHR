import { desc, eq } from '@solarhr/db/orm';
import { joiningEvents as eventsTable, joinings } from '@solarhr/db';
import { hasPermission, type ScopedSession } from '@solarhr/core';
import { onboardingStatusFor } from '@solarhr/module-onboarding';
import { delegated, sessionToday, staffJoining, trustedSession, userNames } from './context';
import { viewConversion, type ConversionView } from './conversion';
import { daysBetween } from './logic';
import { managerForSeat, personNames } from './lookup';
import { joiningPermissions as p } from './permissions';
import { acknowledgementViewsFor, type AckView } from './policies';
import { defaultPlace, viewReport, type ReportView } from './report';
import { tasksOf, viewTasks, type TaskView } from './tasks';

const EVENT_NAMES = ['task', 'assignee', 'buddy', 'policy'] as const;

/** The names a history line shows, picked from an event's detail; nothing else of the detail leaves the server. */
function eventNames(detail: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!detail || typeof detail !== 'object') return out;
  for (const key of EVENT_NAMES) {
    const value = (detail as Record<string, unknown>)[key];
    if (typeof value === 'string' && value) out[key] = value;
  }
  return out;
}

export interface JoiningView {
  today: string;
  id: string;
  applicationId: string;
  personId: string;
  name: string;
  positionTitle: string;
  departmentName: string;
  gradeLabel: string;
  locationName: string | null;
  status: 'preparing' | 'joined' | 'did_not_join';
  joiningDate: string;
  originalJoiningDate: string;
  postponedTimes: number;
  daysToJoining: number;
  didNotJoinReason: string | null;
  arrangements: { place: string; time: string | null; contactName: string | null };
  onboarding: { caseId: string; status: string; itemsAccepted: number; itemsTotal: number } | null;
  manager: { name: string; positionTitle: string | null; hasLogin: boolean } | null;
  buddy: { personId: string; name: string } | null;
  tasks: TaskView[];
  policies: AckView[];
  report: ReportView;
  conversion: ConversionView;
  events: {
    kind: string;
    at: string;
    actorName: string | null;
    reason: string | null;
    /** Names the history line needs (a task, a policy, a person): plain text, never a number or a value. */
    names: Record<string, string>;
  }[];
  can: { manage: boolean; approve: boolean };
}

/** One joiner's whole record for HR: onboarding, tasks, policies, the report, the conversion and the history. */
export async function getJoiningView(s: ScopedSession, joiningId: string): Promise<JoiningView> {
  const row = await staffJoining(s, joiningId, p['joining.record.read']);
  const t = trustedSession(s);
  const today = await sessionToday(s);
  const status = await onboardingStatusFor(
    delegated(s, ['onboarding.case.read']),
    row.applicationId,
  ).catch(() => null);
  const manager = await managerForSeat(
    t,
    row.positionId,
    row.joiningDate > today ? row.joiningDate : today,
  ).catch(() => null);
  const buddy = row.buddyPersonId
    ? (await personNames(t.tx, s.actor.orgId, [row.buddyPersonId])).get(row.buddyPersonId)
    : null;
  const tasks = await viewTasks(s, await tasksOf(t, row.id), today);
  const events = await t.tx
    .select()
    .from(eventsTable)
    .where(eq(eventsTable.joiningId, row.id))
    .orderBy(desc(eventsTable.createdAt))
    .limit(40);
  const names = await userNames(
    t.tx,
    events.map((e) => e.actorId),
  );
  const facts = row.facts as {
    candidateName?: string;
    positionTitle?: string;
    departmentName?: string;
    gradeLabel?: string;
    locationName?: string | null;
  };
  const [fresh] = await t.tx.select().from(joinings).where(eq(joinings.id, row.id));
  return {
    today,
    id: row.id,
    applicationId: row.applicationId,
    personId: row.personId,
    name: facts.candidateName ?? '',
    positionTitle: facts.positionTitle ?? '',
    departmentName: facts.departmentName ?? '',
    gradeLabel: facts.gradeLabel ?? '',
    locationName: facts.locationName ?? null,
    status: row.status as JoiningView['status'],
    joiningDate: row.joiningDate,
    originalJoiningDate: row.originalJoiningDate,
    postponedTimes: row.postponedTimes,
    daysToJoining: daysBetween(today, row.joiningDate),
    didNotJoinReason: row.didNotJoinReason,
    arrangements: {
      place: fresh?.reportPlace ?? (await defaultPlace(t, row)),
      time: row.reportTime,
      contactName: row.contactName,
    },
    onboarding: status
      ? {
          caseId: status.caseId,
          status: status.status,
          itemsAccepted: status.itemsAccepted,
          itemsTotal: status.itemsTotal,
        }
      : null,
    manager: manager
      ? {
          name: manager.name,
          positionTitle: manager.positionTitle,
          hasLogin: Boolean(manager.userId),
        }
      : null,
    buddy: buddy && row.buddyPersonId ? { personId: row.buddyPersonId, name: buddy.name } : null,
    tasks,
    policies: await acknowledgementViewsFor(t, row.personId, today),
    report: await viewReport(s, row),
    conversion: await viewConversion(s, row, today),
    events: events.map((e) => ({
      kind: e.kind,
      at: e.createdAt.toISOString(),
      actorName: e.actorId ? (names.get(e.actorId) ?? null) : null,
      reason: e.reason,
      names: eventNames(e.detail),
    })),
    can: {
      manage: hasPermission(s.actor, p['joining.record.manage']),
      approve: hasPermission(s.actor, p['joining.conversion.approve']),
    },
  };
}
