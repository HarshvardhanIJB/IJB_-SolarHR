import { and, asc, desc, eq, gte, isNull, lte, or } from '@solarhr/db/orm';
import { onboardingKitForms, onboardingKits, type Executor } from '@solarhr/db';
import { ConflictError, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { requirePermission, requireStaff, sessionToday } from '../context';
import { p } from '../permissions';
import {
  formDefinition,
  kitDefinition,
  kitFile,
  type FormDefinition,
  type KitDefinition,
  type KitFile,
  type AnswerDef,
} from './model';
import type { FormFit } from './fit';
import {
  identitiesOf,
  proposeReveals,
  proposeUnsealing,
  revealStandings,
  type RevealStanding,
} from './reveals';
import { looksSealed, sealedAs } from './answers';
import { kitProblems, type KitProblem } from './validate';

/*
 * The company's kit as stored: one cover definition and its forms, each effective-dated. Saving
 * closes the row in force and opens a new one from today (a second save the same day changes it),
 * so what a form said on a day can still be read. Editing needs the onboarding settings right.
 * What was signed is not affected: every signature keeps its own copy of the page.
 */

export interface LoadedKit {
  kit: KitDefinition;
  forms: FormDefinition[];
  /** Per form code: the form it is through its versions (see `identitiesOf`). */
  lineage: Record<string, string>;
}

const AUDIT_KIT = 'onboarding.kit';

const inForce = (
  table: typeof onboardingKits | typeof onboardingKitForms,
  orgId: string,
  asOf: string,
) =>
  and(
    eq(table.orgId, orgId),
    lte(table.effectiveFrom, asOf),
    or(isNull(table.effectiveTo), gte(table.effectiveTo, asOf)),
  );

/** The kit in force on a date, or null for a company that has defined none. No permission: internal. */
export async function loadKit(
  ex: Executor,
  orgId: string,
  asOf: string,
): Promise<LoadedKit | null> {
  const [kit] = await ex
    .select()
    .from(onboardingKits)
    .where(inForce(onboardingKits, orgId, asOf))
    .orderBy(desc(onboardingKits.effectiveFrom))
    .limit(1);
  if (!kit) return null;
  const rows = await ex
    .select()
    .from(onboardingKitForms)
    .where(inForce(onboardingKitForms, orgId, asOf))
    .orderBy(asc(onboardingKitForms.sortOrder), asc(onboardingKitForms.code));
  return {
    kit: kitDefinition.parse(kit.definition),
    forms: rows.map((r) => formDefinition.parse(r.definition)),
    lineage: Object.fromEntries(rows.map((r) => [r.code, r.lineage])),
  };
}

export const EMPTY_KIT: KitDefinition = {
  footer: '',
  cover: { title: 'Joining forms', blocks: [] },
  answers: [],
};

function manage(s: ScopedSession) {
  requireStaff(s);
  requirePermission(s, p['onboarding.settings.manage']);
}

export interface KitConfiguration {
  configured: boolean;
  kit: KitDefinition;
  forms: FormDefinition[];
  problems: KitProblem[];
  /** Per form code: the numbers approved to print in full, and those waiting for a second person. */
  reveals: Record<string, RevealStanding>;
  /**
   * Per form code (the cover sheet under `''`), for those that state a page count: what the worker
   * found, or `checking` until it has.
   */
  fits: Record<string, FormFit | 'checking'>;
}

/** The page counts of the kit as it stands. */
async function readFits(
  s: ScopedSession,
  loaded: LoadedKit,
): Promise<Record<string, FormFit | 'checking'>> {
  const orgId = s.actor.orgId;
  const forms = await s.tx
    .select({ code: onboardingKitForms.code, fit: onboardingKitForms.fit })
    .from(onboardingKitForms)
    .where(and(eq(onboardingKitForms.orgId, orgId), isNull(onboardingKitForms.effectiveTo)));
  const [kit] = await s.tx
    .select({ fit: onboardingKits.fit })
    .from(onboardingKits)
    .where(and(eq(onboardingKits.orgId, orgId), isNull(onboardingKits.effectiveTo)));
  const found = new Map<string, unknown>([
    ...forms.map((f) => [f.code, f.fit] as const),
    ['', kit?.fit],
  ]);
  const stated = [
    ...loaded.forms.filter((f) => f.layout?.pages).map((f) => f.code),
    ...(loaded.kit.cover.layout?.pages ? [''] : []),
  ];
  return Object.fromEntries(
    stated.map((code) => [code, (found.get(code) as FormFit | null | undefined) ?? 'checking']),
  );
}

export async function readKitConfiguration(s: ScopedSession): Promise<KitConfiguration> {
  manage(s);
  const loaded = await loadKit(s.tx, s.actor.orgId, await sessionToday(s));
  return {
    configured: loaded !== null,
    kit: loaded?.kit ?? EMPTY_KIT,
    forms: loaded?.forms ?? [],
    problems: loaded ? kitProblems(loaded.kit, loaded.forms) : [],
    reveals: loaded
      ? Object.fromEntries(await revealStandings(s.tx, s.actor.orgId, identitiesOf(loaded)))
      : {},
    fits: loaded ? await readFits(s, loaded) : {},
  };
}

function refuse(problems: KitProblem[]): void {
  const first = problems[0];
  if (first) {
    throw new ValidationError(
      `errors.onboarding.kit.${first.code}`,
      [first.form, first.value].filter(Boolean).join(': '),
    );
  }
}

const dayBefore = (iso: string) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** Types whose answer can hold a number somebody typed. */
const isWritten = (type: AnswerDef['type']) =>
  ['text', 'multiline', 'number', 'money'].includes(type);

/**
 * The kit as it is stored: a question that was sealed, or looks it, stays sealed until a second
 * person approves opening it, whatever the screen or a file says.
 */
function sealed(previous: KitDefinition | undefined, incoming: KitDefinition) {
  const seals = { ...previous?.seals };
  for (const answer of previous?.answers ?? []) {
    const kind = sealedAs(answer);
    if (kind) seals[answer.key] = kind;
  }
  const asked: AnswerDef[] = [];
  const answers = incoming.answers.map((answer): AnswerDef => {
    const before = previous?.answers.find((a) => a.key === answer.key);
    const written = isWritten(answer.type);
    if (answer.secret === 'none') {
      // The stored definition says "not sealed" only once a second person has agreed to it: on a
      // question that was not written it was never asked of anybody.
      if (before?.secret === 'none' && isWritten(before.type)) return answer;
      if (!written && !seals[answer.key]) return answer;
    } else {
      const own = sealedAs(answer);
      if (own) {
        seals[answer.key] = own;
        return answer;
      }
      if (!seals[answer.key]) return answer;
    }
    // Asked to be open, or sealed until now: it stays as it was until somebody else approves.
    asked.push(answer);
    const kind = seals[answer.key] ?? looksSealed(answer);
    if (!kind) {
      const { secret, ...rest } = answer;
      void secret;
      return rest;
    }
    if (!written) throw new ValidationError('errors.onboarding.kit.secretType', answer.key);
    const carried = kind === 'amount' && answer.type !== 'money' ? 'pan' : kind;
    seals[answer.key] = carried;
    return { ...answer, secret: carried };
  });
  return { definition: { ...incoming, answers, seals }, asked };
}

async function writeKit(s: ScopedSession, incoming: KitDefinition, today: string) {
  const orgId = s.actor.orgId;
  const [open] = await s.tx
    .select()
    .from(onboardingKits)
    .where(and(eq(onboardingKits.orgId, orgId), isNull(onboardingKits.effectiveTo)))
    .for('update');
  const { definition, asked } = sealed(
    open ? kitDefinition.parse(open.definition) : undefined,
    incoming,
  );
  await proposeUnsealing(s, asked);
  if (open && open.effectiveFrom >= today) {
    await s.tx
      .update(onboardingKits)
      .set({ definition, fit: null, updatedBy: s.actor.userId })
      .where(eq(onboardingKits.id, open.id));
    await forgetFits(s);
    return;
  }
  if (open) {
    await s.tx
      .update(onboardingKits)
      .set({ effectiveTo: dayBefore(today), updatedBy: s.actor.userId })
      .where(eq(onboardingKits.id, open.id));
  }
  await s.tx.insert(onboardingKits).values({
    orgId,
    definition,
    effectiveFrom: today,
    createdBy: s.actor.userId,
    updatedBy: s.actor.userId,
  });
  await forgetFits(s);
}

/** The header and footer are on every page: a change to them asks for every form to be counted again. */
async function forgetFits(s: ScopedSession) {
  await s.tx
    .update(onboardingKitForms)
    .set({ fit: null })
    .where(
      and(eq(onboardingKitForms.orgId, s.actor.orgId), isNull(onboardingKitForms.effectiveTo)),
    );
}

async function openForm(s: ScopedSession, code: string) {
  const [row] = await s.tx
    .select()
    .from(onboardingKitForms)
    .where(
      and(
        eq(onboardingKitForms.orgId, s.actor.orgId),
        eq(onboardingKitForms.code, code),
        isNull(onboardingKitForms.effectiveTo),
      ),
    )
    .for('update');
  return row ?? null;
}

async function writeForm(
  s: ScopedSession,
  form: FormDefinition,
  sortOrder: number | null,
  today: string,
) {
  const orgId = s.actor.orgId;
  const open = await openForm(s, form.code);
  const values = {
    title: form.title,
    definition: form,
    fit: null,
    sortOrder: sortOrder ?? open?.sortOrder ?? (await nextOrder(s)),
    updatedBy: s.actor.userId,
  };
  if (open && open.effectiveFrom >= today) {
    await s.tx.update(onboardingKitForms).set(values).where(eq(onboardingKitForms.id, open.id));
    return;
  }
  if (open) {
    await s.tx
      .update(onboardingKitForms)
      .set({ effectiveTo: dayBefore(today), updatedBy: s.actor.userId })
      .where(eq(onboardingKitForms.id, open.id));
  }
  await s.tx.insert(onboardingKitForms).values({
    ...values,
    ...(open ? { lineage: open.lineage } : {}),
    orgId,
    code: form.code,
    effectiveFrom: today,
    createdBy: s.actor.userId,
  });
}

async function nextOrder(s: ScopedSession): Promise<number> {
  const rows = await s.tx
    .select({ order: onboardingKitForms.sortOrder })
    .from(onboardingKitForms)
    .where(
      and(eq(onboardingKitForms.orgId, s.actor.orgId), isNull(onboardingKitForms.effectiveTo)),
    );
  return rows.reduce((max, r) => Math.max(max, r.order), 0) + 10;
}

/** A form leaves the kit from today (one added today simply ends today and no longer shows). */
async function closeForm(s: ScopedSession, code: string, today: string) {
  const open = await openForm(s, code);
  if (!open) throw new NotFoundError();
  const last = dayBefore(today);
  await s.tx
    .update(onboardingKitForms)
    .set(
      last < open.effectiveFrom
        ? { effectiveTo: last, effectiveFrom: last, updatedBy: s.actor.userId }
        : { effectiveTo: last, updatedBy: s.actor.userId },
    )
    .where(eq(onboardingKitForms.id, open.id));
}

async function current(s: ScopedSession, today: string): Promise<LoadedKit> {
  return (await loadKit(s.tx, s.actor.orgId, today)) ?? { kit: EMPTY_KIT, forms: [], lineage: {} };
}

export async function saveKitCover(s: ScopedSession, input: unknown): Promise<void> {
  manage(s);
  const definition = kitDefinition.parse(input);
  const today = await sessionToday(s);
  const loaded = await current(s, today);
  refuse(kitProblems(definition, loaded.forms));
  await writeKit(s, definition, today);
  await s.audit({
    action: 'onboarding.kit.save',
    entityType: AUDIT_KIT,
    entityId: s.actor.orgId,
    metadata: { answers: definition.answers.length },
  });
}

/** Adds a form, or replaces the one with `originalCode` (its code may change). */
export async function saveKitForm(
  s: ScopedSession,
  input: { originalCode?: string | undefined; form: unknown },
): Promise<void> {
  manage(s);
  const form = formDefinition.parse(input.form);
  const today = await sessionToday(s);
  const loaded = await current(s, today);
  const replaced = input.originalCode ?? form.code;
  if (!input.originalCode && loaded.forms.some((f) => f.code === form.code))
    throw new ConflictError('errors.onboarding.kit.duplicateCode', form.code);
  const forms = [...loaded.forms.filter((f) => f.code !== replaced), form];
  refuse(kitProblems(loaded.kit, forms));
  if (!(await loadKit(s.tx, s.actor.orgId, today))) await writeKit(s, loaded.kit, today);
  let order: number | null = null;
  if (replaced !== form.code) {
    order = (await openForm(s, replaced))?.sortOrder ?? null;
    await closeForm(s, replaced, today);
  }
  await writeForm(s, form, order, today);
  await proposeReveals(s, [form], (await current(s, today)).kit.answers);
  await s.audit({
    action: 'onboarding.kit.form.save',
    entityType: AUDIT_KIT,
    entityId: s.actor.orgId,
    metadata: { code: form.code },
  });
}

export async function retireKitForm(s: ScopedSession, code: string): Promise<void> {
  manage(s);
  await closeForm(s, code, await sessionToday(s));
  await s.audit({
    action: 'onboarding.kit.form.retire',
    entityType: AUDIT_KIT,
    entityId: s.actor.orgId,
    metadata: { code },
  });
}

/** The order the forms print and are listed in. Every form in force must be named once. */
export async function reorderKitForms(s: ScopedSession, codes: readonly string[]): Promise<void> {
  manage(s);
  const loaded = await current(s, await sessionToday(s));
  const known = new Set(loaded.forms.map((f) => f.code));
  if (codes.length !== known.size || codes.some((c) => !known.has(c)))
    throw new ConflictError('errors.onboarding.kit.changed');
  for (const [index, code] of codes.entries()) {
    const open = await openForm(s, code);
    if (!open) throw new ConflictError('errors.onboarding.kit.changed');
    await s.tx
      .update(onboardingKitForms)
      .set({ sortOrder: (index + 1) * 10, updatedBy: s.actor.userId })
      .where(eq(onboardingKitForms.id, open.id));
  }
  await s.audit({
    action: 'onboarding.kit.reorder',
    entityType: AUDIT_KIT,
    entityId: s.actor.orgId,
    metadata: { forms: codes.length },
  });
}

/** Writes a whole kit (from a file, or the demo's). Forms the file does not hold are retired. */
export async function writeKitFile(s: ScopedSession, file: KitFile, today: string): Promise<void> {
  refuse(kitProblems(file.kit, file.forms));
  const loaded = await current(s, today);
  await writeKit(s, file.kit, today);
  const kept = new Set(file.forms.map((f) => f.code));
  for (const form of loaded.forms) {
    if (!kept.has(form.code)) await closeForm(s, form.code, today);
  }
  for (const [index, form] of file.forms.entries()) {
    await writeForm(s, form, (index + 1) * 10, today);
  }
  await proposeReveals(s, file.forms, file.kit.answers);
}

export async function importKit(s: ScopedSession, input: unknown): Promise<{ forms: number }> {
  manage(s);
  const file = kitFile.parse(input);
  await writeKitFile(s, file, await sessionToday(s));
  await s.audit({
    action: 'onboarding.kit.import',
    entityType: AUDIT_KIT,
    entityId: s.actor.orgId,
    metadata: { forms: file.forms.length, answers: file.kit.answers.length },
  });
  return { forms: file.forms.length };
}

export async function exportKit(s: ScopedSession): Promise<KitFile> {
  manage(s);
  return current(s, await sessionToday(s));
}
