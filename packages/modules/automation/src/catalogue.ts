import type { z } from 'zod';
import type { ScopedSession } from '@solarhr/core';
import type { ConditionField, TriggerConfig, VariableName } from './pure';
import type { PeopleIndex, PersonInfo } from './people-index';

/*
 * The two registries: what a rule can be set off by, and what a rule may set. A module adds to them
 * with `defineAutomationTrigger` / `defineAutomationField` when it is imported; nothing outside
 * these lists can fire a rule or be written by one. Both read and write through the owning module's
 * own exported functions, under the rule author's session, so the module's scope and checks apply.
 */

export type RecordType = 'helpdesk.case' | 'joining.record' | 'approval.request' | 'document';

export interface Occurrence {
  /** The same thing happening again gives the same key: that is what runs a rule once. */
  key: string;
  /** The person it is about; null for a schedule. */
  person: PersonInfo | null;
  record: { type: RecordType; id: string } | null;
  vars: Partial<Record<VariableName, string>>;
  /** Permissions a recipient needs on top of the trigger's audience (a sensitive document). */
  alsoNeeds?: readonly string[];
  /**
   * The last day (the organisation's) on which the trigger would still find this; null when it
   * stays found until something is done. A firing the hourly cap holds on that day is recorded.
   */
  lastDay: string | null;
}

export interface FindContext {
  /** The organisation's date. */
  today: string;
  now: Date;
  timeZone: string;
  /** The date and instant the rule was switched on: earlier events are not replayed. */
  since: string;
  sinceAt: Date;
  people: PeopleIndex;
}

export interface TriggerDef<P = Record<string, unknown>> {
  key: string;
  /** Whether each firing is about one person (conditions and "their manager" need one). */
  subject: 'person' | 'none';
  /** The conditions that can be judged for this trigger's subject. */
  conditionFields: readonly ConditionField[];
  variables: readonly VariableName[];
  /**
   * A recipient is told only when they hold one of these over the person: a rule tells nobody what
   * they could not see for themselves. Empty only when there is no subject.
   */
  audience: readonly string[];
  /**
   * What a recipient must also hold (any of them) to be told a variable, checked for each variable
   * the words use. A variable not listed is covered by the audience.
   */
  variableAudience?: Partial<Record<VariableName, readonly string[]>>;
  /** The person it is about is never told (an exit). */
  excludeSubject?: boolean;
  /**
   * The line manager of the seat may be told although no permission reaches the person yet: the
   * product already tells them (a joiner's manager gets joining tasks with the name and date).
   */
  lineManagerMayBeTold?: boolean;
  /**
   * How many days a rule can go unchecked before a firing may have been lost for good; null when
   * what it looks for stays there until something is done (and for a schedule, counted in slots).
   */
  keepsForDays(params: P): number | null;
  /** The kind of record a `set_field` action can act on. */
  record?: RecordType;
  /** Settable fields the trigger looks at: a rule may not set one, or it could set itself off. */
  reads: readonly string[];
  params: z.ZodType<P>;
  find(s: ScopedSession, params: P, context: FindContext): Promise<Occurrence[]>;
}

export interface FieldDef {
  key: string;
  record: RecordType;
  /** What the rule's author must hold to set it (checked at save, and again by the module). */
  permission: string;
  input: z.ZodType<string>;
  /** The fixed values, when it takes only some (the screen offers them). */
  options?: readonly string[];
  /** What the screen asks for when there are no fixed values. */
  format?: 'text' | 'time';
  /**
   * Writes through the module's own function, which records the change as the system acting for
   * the rule. `gone`: the record has moved on and takes no change.
   */
  apply(
    s: ScopedSession,
    recordId: string,
    value: string,
    rule: { ruleId: string; runId: string },
  ): Promise<'done' | 'already' | 'gone'>;
}

const triggers = new Map<string, TriggerDef<unknown>>();
const fields = new Map<string, FieldDef>();

export function defineAutomationTrigger<P>(def: TriggerDef<P>): TriggerDef<P> {
  triggers.set(def.key, def as TriggerDef<unknown>);
  return def;
}

export function defineAutomationField(def: FieldDef): FieldDef {
  fields.set(def.key, def);
  return def;
}

export function findTrigger(key: string): TriggerDef<unknown> | undefined {
  return triggers.get(key);
}

export function findField(key: string): FieldDef | undefined {
  return fields.get(key);
}

export function listTriggers(): TriggerDef<unknown>[] {
  return [...triggers.values()];
}

export function listFields(): FieldDef[] {
  return [...fields.values()];
}

/** The trigger's own parameters, without its name. */
export function paramsOf(config: TriggerConfig): Record<string, unknown> {
  return Object.fromEntries(Object.entries(config).filter(([name]) => name !== 'key'));
}
