import { and, desc, eq } from '@solarhr/db/orm';
import { salaryComponents } from '@solarhr/db';
import { NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import {
  compileComponents,
  evaluateComponents,
  type Regime,
  type RuleBook,
  type Scope,
} from '@solarhr/rules';
import { z } from 'zod';
import { orgToday, requireDate, requirePermission } from './common';
import { COUNTRY } from './packs';
import { AUDIT, compensationPermissions as p } from './permissions';
import { policyBook } from './policy';
import { COMPONENT_CODE } from './structure-model';
import { checkStructureFormulas, salaryCategories, wageCategories } from './validate';

/*
 * The salary component library (CMP-01). A component is a code, a label, a formula in the rules
 * formula language, a pay category (one of the wage categories of the wage-definition pack), and
 * whether it is taxable and prorated. Whether it counts for PF, ESI or bonus is NOT a setting: it
 * is derived from the category through the wage-definition pack for a date (`wageFlags`), so the
 * screen can never disagree with the rules. A revision is a new row; structures copy what they use.
 */

export const componentInput = z.strictObject({
  code: z.string().regex(COMPONENT_CODE, 'Use lowercase letters, digits and _.'),
  label: z.string().trim().min(1).max(120),
  category: z.string().min(1).max(64),
  formula: z.string().trim().min(1).max(4000),
  eligibility: z.string().trim().max(4000).nullish(),
  paid: z.boolean(),
  taxable: z.boolean(),
  prorate: z.boolean(),
  description: z.string().trim().max(500).nullish(),
  active: z.boolean().default(true),
});
export type ComponentInput = z.input<typeof componentInput>;

export interface ComponentView {
  id: string;
  code: string;
  revision: number;
  label: string;
  category: string;
  formula: string;
  eligibility: string | null;
  paid: boolean;
  taxable: boolean;
  prorate: boolean;
  description: string | null;
  active: boolean;
  updatedAt: string;
}

type Row = typeof salaryComponents.$inferSelect;
const view = (r: Row): ComponentView => ({
  id: r.id,
  code: r.code,
  revision: r.revision,
  label: r.label,
  category: r.category,
  formula: r.formula,
  eligibility: r.eligibility,
  paid: r.paid,
  taxable: r.taxable,
  prorate: r.prorate,
  description: r.description,
  active: r.active,
  updatedAt: r.createdAt.toISOString(),
});

/** The current (highest) revision of every component. */
export async function listComponents(s: ScopedSession): Promise<ComponentView[]> {
  requirePermission(s, p['compensation.component.read']);
  const rows = await s.tx
    .select()
    .from(salaryComponents)
    .where(eq(salaryComponents.orgId, s.actor.orgId))
    .orderBy(salaryComponents.code, desc(salaryComponents.revision));
  const seen = new Set<string>();
  const out: ComponentView[] = [];
  for (const r of rows) {
    if (seen.has(r.code)) continue;
    seen.add(r.code);
    out.push(view(r));
  }
  return out;
}

export async function getComponentRevision(
  s: ScopedSession,
  code: string,
  revision: number,
): Promise<ComponentView> {
  const [row] = await s.tx
    .select()
    .from(salaryComponents)
    .where(
      and(
        eq(salaryComponents.orgId, s.actor.orgId),
        eq(salaryComponents.code, code),
        eq(salaryComponents.revision, revision),
      ),
    );
  if (!row) throw new NotFoundError();
  return view(row);
}

export async function componentHistory(s: ScopedSession, code: string): Promise<ComponentView[]> {
  requirePermission(s, p['compensation.component.read']);
  const rows = await s.tx
    .select()
    .from(salaryComponents)
    .where(and(eq(salaryComponents.orgId, s.actor.orgId), eq(salaryComponents.code, code)))
    .orderBy(desc(salaryComponents.revision));
  return rows.map(view);
}

/** Creates a component (revision 1) or revises it (the next revision of the same code). */
export async function saveComponent(s: ScopedSession, raw: ComponentInput): Promise<ComponentView> {
  requirePermission(s, p['compensation.component.manage']);
  const parsed = componentInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.compensation.invalidComponent');
  const input = parsed.data;
  const book = await policyBook(s);
  const categories = wageCategories(book);
  if (categories.length > 0 && !categories.includes(input.category))
    throw new ValidationError('errors.compensation.unknownCategory');
  if (!salaryCategories(book).includes(input.category))
    throw new ValidationError('errors.compensation.terminalBenefitsCategory');

  const current = await listComponentsUnchecked(s);
  const previous = current.find((c) => c.code === input.code);
  const candidate = {
    code: input.code,
    revision: (previous?.revision ?? 0) + 1,
    label: input.label,
    category: input.category,
    formula: input.formula,
    eligibility: input.eligibility ?? null,
    paid: input.paid,
    taxable: input.taxable,
    prorate: input.prorate,
  };
  // The formula must compile alongside the rest of the library (it may read other components).
  const others = current.filter((c) => c.code !== input.code && c.active);
  const diagnostics = checkStructureFormulas(book, [...others.map(snapshotOf), candidate]).filter(
    (d) => d.component === input.code,
  );
  if (diagnostics.length > 0) throw new ValidationError('errors.compensation.invalidFormula');

  const [row] = await s.tx
    .insert(salaryComponents)
    .values({
      orgId: s.actor.orgId,
      code: input.code,
      revision: candidate.revision,
      label: input.label,
      category: input.category,
      formula: input.formula,
      eligibility: input.eligibility ?? null,
      paid: input.paid,
      taxable: input.taxable,
      prorate: input.prorate,
      description: input.description ?? null,
      active: input.active,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  await s.audit({
    action: previous ? 'compensation.component.revise' : 'compensation.component.create',
    entityType: AUDIT.component,
    entityId: row!.id,
    metadata: { code: input.code, revision: candidate.revision, category: input.category },
  });
  return view(row!);
}

async function listComponentsUnchecked(s: ScopedSession): Promise<ComponentView[]> {
  const rows = await s.tx
    .select()
    .from(salaryComponents)
    .where(eq(salaryComponents.orgId, s.actor.orgId))
    .orderBy(salaryComponents.code, desc(salaryComponents.revision));
  const seen = new Set<string>();
  return rows.filter((r) => !seen.has(r.code) && !!seen.add(r.code)).map(view);
}

export function snapshotOf(c: ComponentView) {
  return {
    code: c.code,
    revision: c.revision,
    label: c.label,
    category: c.category,
    formula: c.formula,
    eligibility: c.eligibility,
    paid: c.paid,
    taxable: c.taxable,
    prorate: c.prorate,
  };
}

// ------------------------------------------------------------------ derived wage flags

export interface WageFlags {
  /** The regime the wage definition is in under this scope on the date. */
  regime: Regime | null;
  date: string;
  pf: boolean;
  esi: boolean;
  bonus: boolean;
  gratuity: boolean;
  /** Counts only above a share of all pay (the Code's cap on excluded allowances). */
  shareLimited: boolean;
  versionId: string;
}

/**
 * Whether a pay category counts towards PF, ESI, bonus and gratuity wages on a date, derived by
 * running the wage-definition pack: a small amount in the category is added to a large basic, and
 * a base that moves counts it. Read-only by design: nothing here is stored, so it cannot disagree
 * with the rules. Under the Code, allowances the Code excludes count only above the cap share
 * (`shareLimited`), so a small amount in such a category does not move the base.
 */
export function wageFlags(
  book: RuleBook,
  category: string,
  date: string,
  scope: Scope = { country: COUNTRY },
): WageFlags | null {
  let resolution;
  try {
    resolution = book.resolve('wages_definition', { date, scope });
  } catch {
    return null;
  }
  const categories = wageCategories(book);
  const defs = resolution.components('bases').components;
  const compiled = compileComponents(
    defs,
    book.formulaEnv(Object.fromEntries(categories.map((c) => [c, 'money' as const]))),
  );
  const evaluate = (extra: bigint) => {
    const variables: Record<string, bigint> = Object.fromEntries(categories.map((c) => [c, 0n]));
    const bigBasic = 1_000_000_00n; // a large basic so a small amount never reaches a share cap
    variables.basic = (variables.basic ?? 0n) + bigBasic;
    if (extra > 0n) variables[category] = (variables[category] ?? 0n) + extra;
    const result = evaluateComponents(compiled, {
      date,
      variables,
      rules: book.session().rules({ date, scope }),
      explain: false,
    });
    const value = (name: string) => {
      const v = result.values.get(name);
      return v && v.t === 'money' ? v.v : 0n;
    };
    return {
      pf: value('pf_wage'),
      esi: value('esi_wage'),
      bonus: value('bonus_wage'),
      gratuity: value('gratuity_wage'),
    };
  };
  const base = evaluate(0n);
  const withIt = evaluate(100_00n);
  // A category that is excluded but counted once the cap share is crossed.
  const crossing = (() => {
    const v: Record<string, bigint> = Object.fromEntries(categories.map((c) => [c, 0n]));
    v[category] = 100_00n;
    const result = evaluateComponents(compiled, {
      date,
      variables: v,
      rules: book.session().rules({ date, scope }),
      explain: false,
    });
    const pf = result.values.get('pf_wage');
    return pf && pf.t === 'money' ? pf.v : 0n;
  })();
  const moved = (a: bigint, b: bigint) => b > a;
  const pf = moved(base.pf, withIt.pf);
  const esi = moved(base.esi, withIt.esi);
  const bonus = moved(base.bonus, withIt.bonus);
  const gratuity = moved(base.gratuity, withIt.gratuity);
  return {
    regime: resolution.regime ?? null,
    date,
    pf,
    esi,
    bonus,
    gratuity,
    shareLimited: !pf && crossing > 0n,
    versionId: resolution.versionId,
  };
}

/** Flags for every category on a date (the library screen's read-only columns). */
export async function wageFlagsByCategory(
  s: ScopedSession,
  date?: string,
): Promise<{ date: string; flags: Record<string, WageFlags | null> }> {
  requirePermission(s, p['compensation.component.read']);
  const on = requireDate(date ?? (await orgToday(s.tx, s.actor.orgId)));
  const book = await policyBook(s);
  const flags: Record<string, WageFlags | null> = {};
  for (const category of salaryCategories(book)) flags[category] = wageFlags(book, category, on);
  return { date: on, flags };
}
