import type { StructureComponentSnapshot } from '@solarhr/db';
import { ValidationError, type ScopedSession } from '@solarhr/core';
import { formatExplain } from '@solarhr/rules';
import type { StatutorySettings } from '@solarhr/payroll';
import { z } from 'zod';
import { orgToday, parsePaise, requireDate, requirePermission } from './common';
import { COUNTRY } from './packs';
import { compensationPermissions as p } from './permissions';
import { policyBook, salaryBand, bandPosition } from './policy';
import { SAMPLE_STATUTORY } from './preview';
import { computeSample } from './validate';

/*
 * The designer's worked breakdown (CMP-02): the payroll engine run for a sample employee on a
 * structure, with its explain output and issues exactly as the engine reports them. Money leaves
 * as text (paise). Nothing here is stored; the sample is not a person.
 */

export const previewInput = z.strictObject({
  components: z
    .array(
      z.strictObject({
        code: z.string(),
        revision: z.number().int(),
        label: z.string(),
        category: z.string(),
        formula: z.string(),
        eligibility: z.string().nullish(),
        paid: z.boolean(),
        taxable: z.boolean(),
        prorate: z.boolean(),
      }),
    )
    .min(1)
    .max(60),
  annualPay: z.string().regex(/^\d{1,15}$/),
  gradeCode: z.string().min(1).max(64),
  date: z.string().optional(),
  state: z
    .string()
    .regex(/^[A-Z]{2,3}$/)
    .nullish(),
  minimumWage: z
    .strictObject({ zone: z.string().min(1).max(64), skill: z.string().min(1).max(64) })
    .nullish(),
});
export type PreviewInput = z.input<typeof previewInput>;

export interface PreviewLine {
  code: string;
  /** A component label, or an engine translation key (`payroll.line.…`). */
  label: string;
  section: string;
  effect: 'earning' | 'deduction' | 'employer';
  amount: string;
  wageBases: string[];
  explain: string[];
}

export interface PreviewView {
  status: 'ok' | 'blocked';
  date: string;
  period: { from: string; to: string };
  regime: string | null;
  lines: PreviewLine[];
  totals: { gross: string; deductions: string; net: string; employer: string; cost: string };
  /** The wage bases the wage definition produced (names are the pack's own). */
  wageBases: Record<string, string>;
  issues: { code: string; severity: 'warning' | 'blocking'; params: Record<string, string> }[];
  band: { minPaise: string; maxPaise: string; basisPoints: number; state: string } | null;
}

export async function previewBreakdown(s: ScopedSession, raw: PreviewInput): Promise<PreviewView> {
  requirePermission(s, p['compensation.structure.read']);
  const parsed = previewInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.compensation.invalidPreview');
  const input = parsed.data;
  const date = requireDate(input.date ?? (await orgToday(s.tx, s.actor.orgId)));
  const annual = parsePaise(input.annualPay);
  const book = await policyBook(s);
  const statutory: StatutorySettings = {
    ...SAMPLE_STATUTORY,
    minimumWage: input.minimumWage ?? null,
  };
  const components: StructureComponentSnapshot[] = input.components.map((c) => ({
    ...c,
    eligibility: c.eligibility?.trim() ? c.eligibility : null,
  }));
  const result = computeSample({
    book,
    components,
    annualPaise: annual,
    gradeCode: input.gradeCode,
    date,
    state: input.state ?? null,
    statutory,
  });
  const labels = new Map(components.map((c) => [`earning.${c.code}`, c.label]));
  const band = salaryBand(book, input.gradeCode, date);
  const position = band ? bandPosition(band, annual) : null;
  const regime = (() => {
    try {
      return (
        book.resolve('wages_definition', {
          date,
          scope: { country: COUNTRY, ...(input.state ? { state: input.state } : {}) },
        }).regime ?? null
      );
    } catch {
      return null;
    }
  })();
  return {
    status: result.status,
    date,
    period: { from: result.period.from, to: result.period.to },
    regime,
    lines: result.lines.map((l) => ({
      code: l.code,
      label: labels.get(l.code) ?? l.labelKey,
      section: l.section,
      effect: l.effect,
      amount: l.amount.toString(),
      wageBases: [...l.wageBases],
      explain: l.explain.flatMap((block) => [`# ${block.title}`, ...formatExplain(block.steps)]),
    })),
    totals: {
      gross: result.totals.gross.toString(),
      deductions: result.totals.deductions.toString(),
      net: result.totals.net.toString(),
      employer: result.totals.employerContributions.toString(),
      cost: result.totals.employerCost.toString(),
    },
    wageBases: Object.fromEntries(
      Object.entries(result.facts.wageBases ?? {}).map(([k, v]) => [k, v.toString()]),
    ),
    issues: result.issues.map((i) => ({
      code: i.code,
      severity: i.severity,
      params: { ...i.params },
    })),
    band:
      band && position
        ? {
            minPaise: band.minPaise.toString(),
            maxPaise: band.maxPaise.toString(),
            basisPoints: position.basisPoints,
            state: position.state,
          }
        : null,
  };
}
