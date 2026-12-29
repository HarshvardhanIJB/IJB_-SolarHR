/*
 * The editor's own copy of a rule: every field as the controls hold it (text), and the two ways
 * between it and a definition. Nothing is checked here; the server checks what it is sent.
 */
import type { Definition, EditorOptions } from './hooks';

export interface ConditionDraft {
  field: string;
  op: 'in' | 'not_in';
  values: string[];
}

export interface ActionDraft {
  /** Stable for React while rows are added and removed. */
  uid: number;
  kind: 'notify' | 'task' | 'set_field' | 'webhook';
  toType: 'person' | 'role' | 'manager';
  userId: string;
  roleKey: string;
  title: string;
  message: string;
  items: string;
  dueInDays: string;
  field: string;
  value: string;
  endpointId: string;
  include: string[];
}

export interface RuleDraft {
  name: string;
  trigger: string;
  days: string;
  dateField: string;
  offset: string;
  direction: 'before' | 'after';
  every: 'day' | 'week' | 'month';
  time: string;
  weekday: string;
  dayOfMonth: string;
  conditions: ConditionDraft[];
  actions: ActionDraft[];
  hourlyCap: string;
}

let uid = 0;

export function newAction(kind: ActionDraft['kind'] = 'notify'): ActionDraft {
  uid += 1;
  return {
    uid,
    kind,
    // A task is for one person, never a whole role.
    toType: kind === 'task' ? 'person' : 'role',
    userId: '',
    roleKey: 'hr_admin',
    title: '',
    message: '',
    items: '',
    dueInDays: '3',
    field: '',
    value: '',
    endpointId: '',
    include: [],
  };
}

export const emptyDraft = (): RuleDraft => ({
  name: '',
  trigger: 'person.joined',
  days: '7',
  dateField: 'dateOfJoining',
  offset: '7',
  direction: 'before',
  every: 'week',
  time: '09:00',
  weekday: '1',
  dayOfMonth: '1',
  conditions: [],
  actions: [newAction()],
  hourlyCap: '200',
});

export function draftOf(name: string, definition: Definition): RuleDraft {
  const t = definition.trigger as Record<string, unknown>;
  const offset = Number(t.offsetDays ?? -7);
  const text = (value: unknown, fallback: string) =>
    value === undefined ? fallback : String(value);
  const base = emptyDraft();
  return {
    name,
    trigger: definition.trigger.key,
    days: text(t.days, base.days),
    dateField: text(t.field, base.dateField),
    offset: String(Math.abs(offset)),
    direction: offset > 0 ? 'after' : 'before',
    every: (t.every as RuleDraft['every']) ?? base.every,
    time: text(t.time, base.time),
    weekday: text(t.weekday, base.weekday),
    dayOfMonth: text(t.dayOfMonth, base.dayOfMonth),
    conditions: definition.conditions.map((c) => ({ ...c, values: [...c.values] })),
    actions: definition.actions.map((a) => {
      const draft = newAction(a.kind);
      if (a.kind === 'notify' || a.kind === 'task') {
        draft.toType = a.to.type;
        if (a.to.type === 'person') draft.userId = a.to.userId;
        if (a.to.type === 'role') draft.roleKey = a.to.roleKey;
        draft.title = a.title;
      }
      if (a.kind === 'notify') draft.message = a.message;
      if (a.kind === 'task') {
        draft.items = a.items.join('\n');
        draft.dueInDays = String(a.dueInDays);
      }
      if (a.kind === 'set_field') {
        draft.field = a.field;
        draft.value = a.value;
      }
      if (a.kind === 'webhook') {
        draft.endpointId = a.endpointId;
        draft.include = [...a.include];
      }
      return draft;
    }),
    hourlyCap: String(definition.hourlyCap),
  };
}

const num = (text: string) => (text.trim() === '' ? Number.NaN : Number(text));

export function definitionOf(draft: RuleDraft, options: EditorOptions) {
  const about = options.triggers.find((t) => t.key === draft.trigger);
  const person = about?.subject === 'person';
  const key = draft.trigger;
  const trigger =
    key === 'schedule'
      ? {
          key,
          every: draft.every,
          time: draft.time,
          ...(draft.every === 'week' ? { weekday: num(draft.weekday) } : {}),
          ...(draft.every === 'month' ? { dayOfMonth: num(draft.dayOfMonth) } : {}),
        }
      : key === 'person.date'
        ? {
            key,
            field: draft.dateField,
            offsetDays: (draft.direction === 'before' ? -1 : 1) * num(draft.offset),
          }
        : key === 'person.joined' || key === 'exit.approved'
          ? { key }
          : { key, days: num(draft.days) };
  return {
    trigger,
    conditions: person
      ? draft.conditions.filter((c) => about?.conditionFields.includes(c.field as never) === true)
      : [],
    actions: draft.actions.map((a) => {
      const to =
        a.toType === 'person'
          ? { type: 'person', userId: a.userId }
          : a.toType === 'role'
            ? { type: 'role', roleKey: a.roleKey }
            : { type: 'manager' };
      if (a.kind === 'notify') {
        return { kind: a.kind, to, title: a.title, message: a.message };
      }
      if (a.kind === 'task') {
        return {
          kind: a.kind,
          to,
          title: a.title,
          items: a.items
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean),
          dueInDays: num(a.dueInDays),
        };
      }
      if (a.kind === 'set_field') return { kind: a.kind, field: a.field, value: a.value };
      return { kind: a.kind, endpointId: a.endpointId, include: person ? a.include : [] };
    }),
    hourlyCap: num(draft.hourlyCap),
  };
}
