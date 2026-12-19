import {
  defineNotificationEvent,
  DomainError,
  getFieldCipher,
  notify,
  ScopedSession,
} from '@solarhr/core';

/*
 * What the module tells people. Notifications carry names, a task's title and dates, never a reason
 * or a disclosure someone typed and never a number from a person's record. A notification must never
 * fail the change it announces: a refusal part-way rolls back to a savepoint and the caller carries on.
 */

const inApp = ['in_app'] as const;

export const joiningEvents = {
  taskAssigned: defineNotificationEvent({
    key: 'joining.task.assigned',
    variables: ['taskTitle', 'joinerName', 'dueDate'],
    defaultChannels: [...inApp],
    english: {
      title: 'A joining task is yours',
      body: '“{{taskTitle}}” for {{joinerName}} is due on {{dueDate}}. Open “My joining tasks” to see it.',
    },
  }),
  taskReminder: defineNotificationEvent({
    key: 'joining.task.reminder',
    variables: ['taskTitle', 'joinerName', 'dueDate'],
    defaultChannels: [...inApp],
    english: {
      title: 'A joining task is due soon',
      body: '“{{taskTitle}}” for {{joinerName}} is due on {{dueDate}} and is still open.',
    },
  }),
  postponed: defineNotificationEvent({
    key: 'joining.record.postponed',
    variables: ['joinerName', 'joiningDate'],
    defaultChannels: [...inApp],
    english: {
      title: 'A joining date moved',
      body: '{{joinerName}} now joins on {{joiningDate}}. The due dates of the open tasks moved with it.',
    },
  }),
  didNotJoin: defineNotificationEvent({
    key: 'joining.record.did_not_join',
    variables: ['joinerName'],
    defaultChannels: [...inApp],
    english: {
      title: 'A joiner will not join',
      body: '{{joinerName}} will not join. The open tasks were cancelled and the seat stays vacant.',
    },
  }),
  buddyAssigned: defineNotificationEvent({
    key: 'joining.buddy.assigned',
    variables: ['joinerName', 'joiningDate'],
    defaultChannels: [...inApp],
    english: {
      title: 'You are a buddy',
      body: 'You are the buddy of {{joinerName}}, who joins on {{joiningDate}}. A task is waiting in “My joining tasks”.',
    },
  }),
  policyRequested: defineNotificationEvent({
    key: 'joining.policy.requested',
    variables: ['policyTitle', 'dueDate'],
    defaultChannels: [...inApp],
    english: {
      title: 'Please read and sign a policy',
      body: '“{{policyTitle}}” needs your signature by {{dueDate}}. You can open and sign it on your welcome page.',
    },
  }),
  policyReminder: defineNotificationEvent({
    key: 'joining.policy.reminder',
    variables: ['policyTitle', 'dueDate'],
    defaultChannels: [...inApp],
    english: {
      title: 'A policy is waiting for your signature',
      body: '“{{policyTitle}}” is still unsigned and due on {{dueDate}}.',
    },
  }),
  reportToSign: defineNotificationEvent({
    key: 'joining.report.to_sign',
    variables: ['placeName'],
    defaultChannels: [...inApp],
    english: {
      title: 'Your joining report is ready to sign',
      body: 'HR has recorded your reporting at {{placeName}}. Please open your welcome page and sign it.',
    },
  }),
  converted: defineNotificationEvent({
    key: 'joining.record.converted',
    variables: ['joinerName', 'employeeCode'],
    defaultChannels: [...inApp],
    english: {
      title: 'A joiner is now an employee',
      body: '{{joinerName}} joined and has employee code {{employeeCode}}. The pay assignment waits for its own approval.',
    },
  }),
  welcome: defineNotificationEvent({
    key: 'joining.record.welcome',
    variables: ['companyName'],
    defaultChannels: [...inApp],
    english: {
      title: 'Welcome to {{companyName}}',
      body: 'Your account is ready. Your welcome page tells you what happens in your first days. To sign in, choose “Forgot password” on the staff sign-in page and use the code sent to your phone.',
    },
  }),
  probationReminder: defineNotificationEvent({
    key: 'joining.probation.reminder',
    variables: ['employeeName', 'endDate'],
    defaultChannels: [...inApp],
    english: {
      title: 'A probation is ending',
      body: 'The probation of {{employeeName}} ends on {{endDate}}. Please record your review and recommendation.',
    },
  }),
  probationReviewed: defineNotificationEvent({
    key: 'joining.probation.reviewed',
    variables: ['employeeName'],
    defaultChannels: [...inApp],
    english: {
      title: 'A probation review waits for a decision',
      body: 'A recommendation for {{employeeName}} is recorded. HR decides on it.',
    },
  }),
  probationDecided: defineNotificationEvent({
    key: 'joining.probation.decided',
    variables: ['employeeName', 'outcome'],
    defaultChannels: [...inApp],
    english: {
      title: 'A probation decision is made',
      body: 'The probation of {{employeeName}}: {{outcome}}.',
    },
  }),
  letterIssued: defineNotificationEvent({
    key: 'joining.letter.issued',
    variables: ['letterName'],
    defaultChannels: [...inApp],
    english: {
      title: 'A letter is in your documents',
      body: 'Your {{letterName}} is ready.',
    },
  }),
};

/** Tells people in the app, never failing the change it announces; nobody is told about their own action. */
export async function notifyQuietly(
  s: ScopedSession,
  event: Parameters<typeof notify>[1]['event'],
  recipients: readonly (string | null | undefined)[],
  vars: Record<string, string>,
  path: string,
  options: { includeSelf?: boolean } = {},
): Promise<void> {
  const to = [...new Set(recipients.filter((id): id is string => Boolean(id)))].filter(
    (id) => options.includeSelf || id !== s.actor.userId,
  );
  if (to.length === 0) return;
  try {
    await s.tx.transaction((inner) =>
      notify(new ScopedSession(inner, s.actor, getFieldCipher()), {
        event,
        recipients: to,
        vars,
        link: { path },
      }),
    );
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
  }
}

export const STAFF_LINKS = {
  joiners: '/staff/joining',
  joiner: (id: string) => `/staff/joining/${id}`,
  myTasks: '/staff/joining/tasks',
  welcome: '/staff/welcome',
  /** Where an existing employee acknowledges a policy (the Company page lists theirs). */
  policies: '/staff/company',
  candidateWelcome: '/candidate/welcome',
  probation: '/staff/people/probation',
};
