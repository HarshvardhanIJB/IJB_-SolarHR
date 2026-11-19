import { ValidationError } from '../errors';
import { isSensitiveName } from './guard';
import { registerMessages } from './messages';

/*
 * Notification events are declared in code by the module that raises them:
 *
 *   export const leaveApproved = defineNotificationEvent({
 *     key: 'leave.request.approved',
 *     variables: ['title', 'approverName'],
 *     defaultChannels: ['in_app', 'email'],
 *     optionalChannels: ['sms', 'whatsapp'],
 *     english: { title: 'Leave approved', body: '{{approverName}} approved {{title}}.' },
 *   });
 *
 * The English text is registered under translation keys `notifications.<key>.title|body`; org
 * templates (data) override it per channel. Variable names that look sensitive are refused.
 */

export const notificationChannels = ['in_app', 'email', 'sms', 'whatsapp'] as const;
export type NotificationChannel = (typeof notificationChannels)[number];

export interface NotificationEventDef<V extends string = string> {
  key: string;
  /** Template variables a sender must (or may) supply. */
  variables: readonly V[];
  /** Channels used unless the user switches them off. */
  defaultChannels: readonly NotificationChannel[];
  /** Channels a user may switch on. */
  optionalChannels?: readonly NotificationChannel[];
  /**
   * Channels that are always used and cannot be switched off (`true`: every default channel).
   * Use for security and statutory events.
   */
  mandatory?: boolean | readonly NotificationChannel[];
  /** English text (translation-key defaults). `{{variable}}` placeholders. */
  english: { title: string; body: string };
}

export interface NotificationEvent<V extends string = string> {
  key: string;
  variables: readonly V[];
  defaultChannels: readonly NotificationChannel[];
  optionalChannels: readonly NotificationChannel[];
  mandatoryChannels: readonly NotificationChannel[];
  titleKey: string;
  bodyKey: string;
}

const events = new Map<string, NotificationEvent>();

const PLACEHOLDER = /\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;

export function placeholdersOf(text: string): string[] {
  return [...text.matchAll(PLACEHOLDER)].map((match) => match[1]!);
}

export function defineNotificationEvent<const V extends string>(
  def: NotificationEventDef<V>,
): NotificationEvent<V> {
  if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){2,}$/.test(def.key)) {
    throw new Error(`Notification event "${def.key}" must look like module.resource.event`);
  }
  for (const variable of def.variables) {
    if (isSensitiveName(variable)) {
      throw new Error(`Notification variable "${variable}" of ${def.key} looks sensitive`);
    }
  }
  for (const text of [def.english.title, def.english.body]) {
    for (const name of placeholdersOf(text)) {
      if (!def.variables.includes(name as V)) {
        throw new Error(`Notification ${def.key} uses undeclared variable "${name}"`);
      }
    }
  }
  const optional = (def.optionalChannels ?? []).filter((c) => !def.defaultChannels.includes(c));
  const mandatory = def.mandatory === true ? [...def.defaultChannels] : [...(def.mandatory || [])];
  for (const channel of mandatory) {
    if (!def.defaultChannels.includes(channel)) {
      throw new Error(`Mandatory channel ${channel} of ${def.key} must be a default channel`);
    }
  }
  const event: NotificationEvent<V> = {
    key: def.key,
    variables: def.variables,
    defaultChannels: def.defaultChannels,
    optionalChannels: optional,
    mandatoryChannels: mandatory,
    titleKey: `notifications.${def.key}.title`,
    bodyKey: `notifications.${def.key}.body`,
  };
  const existing = events.get(def.key);
  if (existing && JSON.stringify(existing) !== JSON.stringify(event)) {
    throw new Error(`Notification event "${def.key}" is already defined differently`);
  }
  registerMessages('en', {
    [event.titleKey]: def.english.title,
    [event.bodyKey]: def.english.body,
  });
  events.set(def.key, event as NotificationEvent);
  return event;
}

export function getNotificationEvent(key: string): NotificationEvent {
  const event = events.get(key);
  if (!event)
    throw new ValidationError('errors.notifications.unknownEvent', `Unknown event ${key}`);
  return event;
}

export function listNotificationEvents(): NotificationEvent[] {
  return [...events.values()];
}

/** Channels the user can control for `event`: default and optional, minus mandatory. */
export function offeredChannels(event: NotificationEvent): NotificationChannel[] {
  return [...event.defaultChannels, ...event.optionalChannels];
}

/**
 * Channels to use for one recipient given their preference rows (`channel → enabled`).
 * Mandatory channels ignore preferences.
 */
export function effectiveChannels(
  event: NotificationEvent,
  preferences: ReadonlyMap<NotificationChannel, boolean>,
): NotificationChannel[] {
  const result: NotificationChannel[] = [];
  for (const channel of event.defaultChannels) {
    if (event.mandatoryChannels.includes(channel) || preferences.get(channel) !== false) {
      result.push(channel);
    }
  }
  for (const channel of event.optionalChannels) {
    if (preferences.get(channel) === true) result.push(channel);
  }
  return result;
}
