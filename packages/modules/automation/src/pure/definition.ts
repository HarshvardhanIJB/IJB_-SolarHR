import { z } from 'zod';

/*
 * What a rule says: one trigger, optional typed conditions, one or more actions. No free
 * expressions: a condition names a fact from a fixed list and the values it may take, and a template
 * may only use the variables its trigger offers.
 */

export const CONDITION_FIELDS = [
  'legalEntityId',
  'departmentId',
  'locationId',
  'gradeId',
  'employmentType',
] as const;
export type ConditionField = (typeof CONDITION_FIELDS)[number];

export const EMPLOYMENT_TYPES = [
  'permanent',
  'fixed_term',
  'probation',
  'intern',
  'consultant',
] as const;

/** The only words a template may put between double braces. */
export const VARIABLES = [
  'personName',
  'jobTitle',
  'department',
  'date',
  'days',
  'documentType',
  'years',
  'reference',
] as const;
export type VariableName = (typeof VARIABLES)[number];

/** What a webhook may carry about a person, and only when the rule's author ticked it. */
export const PERSONAL_FIELDS = [
  'personName',
  'workEmail',
  'employeeCode',
  'jobTitle',
  'department',
] as const;
export type PersonalField = (typeof PERSONAL_FIELDS)[number];

export const DATE_FIELDS = ['dateOfJoining', 'confirmationDate', 'contractEndDate'] as const;
export type DateField = (typeof DATE_FIELDS)[number];

export const LIMITS = {
  actions: 5,
  conditions: 8,
  checklistItems: 20,
  name: 80,
  title: 120,
  message: 500,
  days: 365,
  hourlyCap: 500,
  /** Room for a month's birthdays at once in a company of a few thousand. */
  defaultHourlyCap: 200,
} as const;

const uuid = z.uuid();
const days = z.number().int().min(0).max(LIMITS.days);

/**
 * The trigger is named here; its parameters are checked by its own entry in the registry
 * (triggers.ts), which other modules add to.
 */
export const triggerSchema = z.looseObject({ key: z.string().min(1).max(60) });

/**
 * A stored trigger as code reads it: the name and the parameters of the built-in triggers. It has
 * no catch-all key on purpose: one would flatten `key` to "unknown" in the API's output types.
 */
export type TriggerConfig = {
  key: string;
  days?: number;
  field?: string;
  offsetDays?: number;
  every?: 'day' | 'week' | 'month';
  time?: string;
  weekday?: number;
  dayOfMonth?: number;
};

export const conditionSchema = z.strictObject({
  field: z.enum(CONDITION_FIELDS),
  op: z.enum(['in', 'not_in']),
  values: z.array(z.string().min(1).max(64)).min(1).max(100),
});
export type Condition = z.infer<typeof conditionSchema>;

const templateTitle = z.string().trim().min(1).max(LIMITS.title);

export const recipientSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('person'), userId: uuid }),
  z.strictObject({ type: z.literal('role'), roleKey: z.string().min(1).max(60) }),
  z.strictObject({ type: z.literal('manager') }),
]);
export type Recipient = z.infer<typeof recipientSchema>;

export const actionSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('notify'),
    to: recipientSchema,
    title: templateTitle,
    message: z.string().trim().min(1).max(LIMITS.message),
  }),
  z.strictObject({
    kind: z.literal('task'),
    to: z.discriminatedUnion('type', [
      z.strictObject({ type: z.literal('person'), userId: uuid }),
      z.strictObject({ type: z.literal('manager') }),
    ]),
    title: templateTitle,
    items: z.array(templateTitle).max(LIMITS.checklistItems),
    dueInDays: days,
  }),
  z.strictObject({
    kind: z.literal('set_field'),
    field: z.string().min(1).max(60),
    value: z.string().trim().min(1).max(200),
  }),
  z.strictObject({
    kind: z.literal('webhook'),
    endpointId: uuid,
    include: z.array(z.enum(PERSONAL_FIELDS)).max(PERSONAL_FIELDS.length),
  }),
]);
export type Action = z.infer<typeof actionSchema>;

export const definitionSchema = z.strictObject({
  trigger: triggerSchema,
  conditions: z.array(conditionSchema).max(LIMITS.conditions),
  actions: z.array(actionSchema).min(1).max(LIMITS.actions),
  hourlyCap: z.number().int().min(1).max(LIMITS.hourlyCap),
});
export type Definition = Omit<z.infer<typeof definitionSchema>, 'trigger'> & {
  trigger: TriggerConfig;
};

/** A rule that changes a field or sends data outside needs a second person. */
export function needsApproval(definition: Definition): boolean {
  return definition.actions.some((a) => a.kind === 'set_field' || a.kind === 'webhook');
}

const PLACEHOLDER = /\{\{\s*([^{}]*?)\s*\}\}/g;

export function placeholdersIn(text: string): string[] {
  return [...text.matchAll(PLACEHOLDER)].map((m) => m[1]!);
}

export function fillTemplate(text: string, vars: Partial<Record<VariableName, string>>): string {
  return text.replace(PLACEHOLDER, (_all, name: string) => vars[name as VariableName] ?? '');
}

/** Every template string of a definition. */
export function templatesOf(definition: Definition): string[] {
  return definition.actions.flatMap((action) =>
    action.kind === 'notify'
      ? [action.title, action.message]
      : action.kind === 'task'
        ? [action.title, ...action.items]
        : [],
  );
}

export interface PersonFacts {
  legalEntityId: string | null;
  departmentId: string | null;
  locationId: string | null;
  gradeId: string | null;
  employmentType: string | null;
}

/** All conditions must hold. A missing fact is in no list, so `in` fails and `not_in` holds. */
export function conditionsHold(conditions: readonly Condition[], facts: PersonFacts): boolean {
  return conditions.every((c) => {
    const value = facts[c.field];
    const listed = value !== null && c.values.includes(value);
    return c.op === 'in' ? listed : !listed;
  });
}
