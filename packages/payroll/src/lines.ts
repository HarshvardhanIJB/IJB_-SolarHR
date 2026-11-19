import type { ComponentExplain } from '@solarhr/rules';
import { uniq } from './context';
import type { ExplainBlock, LineEffect, LineSection, PayLine } from './output';

/** Line under construction; frozen into a PayLine at the end. */
export interface DraftLine {
  code: string;
  section: LineSection;
  effect: LineEffect;
  labelKey: string;
  labelParams?: Record<string, string>;
  amount: bigint;
  requested?: bigint;
  wageBases: string[];
  taxable?: boolean;
  forPeriod?: string;
  explain: ExplainBlock[];
  versionIds: string[];
  /** Internal: deduction / recovery type for priority ordering. */
  type?: string;
  /** Internal: wage category of an earning. */
  category?: string;
  /** Internal: cooperative recovery. */
  cooperative?: boolean;
  /** Internal: the input's own code, reported on a carry-forward. */
  rawCode?: string;
}

export function componentBlocks(
  explain: readonly ComponentExplain[],
  params: Readonly<Record<string, string>> = {},
): ExplainBlock[] {
  return explain.map((e) => ({
    title: `component:${e.name}`,
    params: { ...params, ...(e.eligible ? {} : { eligible: 'false' }) },
    steps: [...e.eligibilitySteps, ...e.steps],
  }));
}

export function freeze(line: DraftLine): PayLine {
  const out: PayLine = {
    code: line.code,
    section: line.section,
    effect: line.effect,
    labelKey: line.labelKey,
    ...(line.labelParams ? { labelParams: line.labelParams } : {}),
    amount: line.amount,
    ...(line.requested !== undefined && line.requested !== line.amount
      ? { requested: line.requested }
      : {}),
    wageBases: [...line.wageBases].sort(),
    ...(line.taxable !== undefined ? { taxable: line.taxable } : {}),
    ...(line.forPeriod !== undefined ? { forPeriod: line.forPeriod } : {}),
    explain: line.explain,
    versionIds: uniq(line.versionIds),
  };
  return out;
}
