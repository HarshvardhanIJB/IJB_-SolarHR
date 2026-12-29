import { and, eq } from '@solarhr/db/orm';
import { approvalRequests, attendanceDeviceSettings, users } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  defineApprovalEntity,
  submitForApproval,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { attendancePermissions as p } from './permissions';
import { can } from './person';

/*
 * The company's own two numbers for device imports (WP-63a).
 *
 * How old a read may be before a second person confirms it, so a file cannot quietly rewrite a
 * period long past: 45 days until it says otherwise.
 *
 * Whether reads added to a day that already has punches need a second person: yes until it says
 * otherwise. A company whose staff use both the phone and a gate may decide not, and that decision
 * takes two people: one asks, another approves.
 */

export const DEFAULT_CONFIRM_OLDER_THAN_DAYS = 45;

/** The approval a second person gives before the rule for punched days changes. */
export const DEVICE_RULE_APPROVAL = 'attendance.device_rule';
const SETTINGS = 'attendance.device_settings';

export interface DevicePolicy {
  confirmOlderThanDays: number;
  confirmPunchedDays: boolean;
}

export async function devicePolicy(s: ScopedSession): Promise<DevicePolicy> {
  const [row] = await s.tx
    .select({
      confirmOlderThanDays: attendanceDeviceSettings.confirmOlderThanDays,
      confirmPunchedDays: attendanceDeviceSettings.confirmPunchedDays,
    })
    .from(attendanceDeviceSettings)
    .where(eq(attendanceDeviceSettings.orgId, s.actor.orgId));
  return row ?? { confirmOlderThanDays: DEFAULT_CONFIRM_OLDER_THAN_DAYS, confirmPunchedDays: true };
}

export interface DeviceSettingsView extends DevicePolicy {
  /** A change of the punched-days rule that is waiting for its second person. */
  proposed: { confirmPunchedDays: boolean; by: string | null } | null;
}

export async function deviceSettings(s: ScopedSession): Promise<DeviceSettingsView> {
  if (!can(s, p['attendance.device.read'])) throw new AccessDeniedError();
  const [open] = await s.tx
    .select({ facts: approvalRequests.facts, by: users.name })
    .from(approvalRequests)
    .leftJoin(users, eq(users.id, approvalRequests.makerId))
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, DEVICE_RULE_APPROVAL),
        eq(approvalRequests.status, 'pending'),
      ),
    );
  return {
    ...(await devicePolicy(s)),
    proposed: open
      ? {
          confirmPunchedDays: (open.facts as Record<string, unknown>).confirmPunchedDays === true,
          by: open.by,
        }
      : null,
  };
}

const write = async (s: ScopedSession, patch: Partial<DevicePolicy>, by: string | null) => {
  const before = await devicePolicy(s);
  const after = { ...before, ...patch };
  await s.tx
    .insert(attendanceDeviceSettings)
    .values({ orgId: s.actor.orgId, ...after, createdBy: by })
    .onConflictDoUpdate({
      target: attendanceDeviceSettings.orgId,
      set: { ...patch, updatedBy: by },
    });
  return { before, after };
};

export async function saveDeviceSettings(
  s: ScopedSession,
  input: { confirmOlderThanDays: number },
): Promise<{ confirmOlderThanDays: number }> {
  if (!can(s, p['attendance.device.manage'])) throw new AccessDeniedError();
  const days = input.confirmOlderThanDays;
  if (!Number.isInteger(days) || days < 1 || days > 3650)
    throw new ValidationError('errors.attendance.deviceAge');
  const { before } = await write(s, { confirmOlderThanDays: days }, s.actor.userId);
  await s.audit({
    action: 'attendance.device.settings_saved',
    entityType: SETTINGS,
    entityId: s.actor.orgId,
    before: { confirmOlderThanDays: before.confirmOlderThanDays },
    after: { confirmOlderThanDays: days },
  });
  return { confirmOlderThanDays: days };
}

/** Asks for the punched-days rule to change; nothing changes until another person approves. */
export async function requestPunchedDaysRule(
  s: ScopedSession,
  input: { confirmPunchedDays: boolean },
): Promise<void> {
  if (!can(s, p['attendance.device.manage'])) throw new AccessDeniedError();
  if ((await devicePolicy(s)).confirmPunchedDays === input.confirmPunchedDays)
    throw new ConflictError('errors.attendance.deviceRuleSame');
  // One request at a time: the organisation is the record it is about.
  await submitForApproval(s, {
    entityType: DEVICE_RULE_APPROVAL,
    entityId: s.actor.orgId,
    makerId: s.actor.userId!,
    title: input.confirmPunchedDays
      ? 'Device reads on days with punches: ask a second person again'
      : 'Device reads on days with punches: stop asking a second person',
    facts: { confirmPunchedDays: input.confirmPunchedDays },
  });
}

/** Declares the approval entity once, at import. */
export function registerDeviceRuleApproval(): void {
  defineApprovalEntity({
    entityType: DEVICE_RULE_APPROVAL,
    subject: 'none',
    noSubjectReason: 'A company setting for device imports; it is about no one person.',
    readPermission: p['attendance.device.manage'],
    onApproved: async ({ session, facts }) => {
      const { before, after } = await write(
        session,
        { confirmPunchedDays: facts.confirmPunchedDays === true },
        session.actor.userId,
      );
      await session.audit({
        action: 'attendance.device.rule_changed',
        entityType: SETTINGS,
        entityId: session.actor.orgId,
        before: { confirmPunchedDays: before.confirmPunchedDays },
        after: { confirmPunchedDays: after.confirmPunchedDays },
      });
    },
  });
}
