import { and, eq, isNull, sql } from '@solarhr/db/orm';
import { legalEntities, numberSequences, sequenceFormats, type Executor } from '@solarhr/db';
import { NotFoundError, ValidationError } from '../errors';

/*
 * Document numbers (CORE-12): employee codes, requisitions, offers, vouchers, … per legal entity
 * and year. The counter is incremented by one INSERT … ON CONFLICT DO UPDATE, which takes a row
 * lock, so concurrent callers never get the same number. Call it inside the transaction that
 * creates the document: if that transaction rolls back, the number is released (no gaps).
 */

export const sequenceKinds = {
  employeeCode: 'employee_code',
  requisition: 'requisition',
  offer: 'offer',
  voucher: 'voucher',
} as const;

const TOKEN = /\{(ENTITY|YYYY|YY|FY|FY_SHORT|SEQ(?::(\d{1,2}))?)\}/g;

export function validateTemplate(template: string): void {
  const tokens = [...template.matchAll(TOKEN)].map((match) => match[1]!);
  const seq = tokens.filter((token) => token.startsWith('SEQ'));
  const unknown = template.replace(TOKEN, '').match(/\{[^}]*\}/);
  if (seq.length !== 1 || unknown) throw new ValidationError('errors.core.sequence.badTemplate');
}

/** Start year of the period that contains `onDate` (YYYY-MM-DD). */
export function periodStartYear(onDate: string, yearStartMonth: number): number {
  const [year, month] = onDate.split('-').map(Number) as [number, number];
  return month >= yearStartMonth ? year : year - 1;
}

export function periodKey(onDate: string, reset: 'yearly' | 'never', yearStartMonth: number) {
  return reset === 'never' ? 'all' : String(periodStartYear(onDate, yearStartMonth));
}

/** Renders a template: {ENTITY} {YYYY} {YY} {FY} (2026-27) {FY_SHORT} (26-27) {SEQ:n}. */
export function formatSequence(
  template: string,
  input: { value: bigint; entityCode: string; onDate: string; yearStartMonth: number },
): string {
  const start = periodStartYear(input.onDate, input.yearStartMonth);
  const end = input.yearStartMonth === 1 ? start : start + 1;
  const calendarYear = input.onDate.slice(0, 4);
  const fy = input.yearStartMonth === 1 ? `${start}` : `${start}-${String(end).slice(2)}`;
  const fyShort =
    input.yearStartMonth === 1
      ? String(start).slice(2)
      : `${String(start).slice(2)}-${String(end).slice(2)}`;
  return template.replace(TOKEN, (_match, token: string, width?: string) => {
    switch (token) {
      case 'ENTITY':
        return input.entityCode;
      case 'YYYY':
        return calendarYear;
      case 'YY':
        return calendarYear.slice(2);
      case 'FY':
        return fy;
      case 'FY_SHORT':
        return fyShort;
      default:
        return input.value.toString().padStart(width ? Number(width) : 1, '0');
    }
  });
}

export interface NextNumberInput {
  orgId: string;
  kind: string;
  /** Null for org-wide sequences. */
  legalEntityId: string | null;
  /** Business date (YYYY-MM-DD) that decides the year/period. */
  onDate: string;
}

/**
 * Allocates the next number. Use the caller's transaction (a ScopedSession's `tx` works: the
 * app role may read formats and upsert counters in its own org).
 */
export async function nextNumber(
  executor: Executor,
  input: NextNumberInput,
): Promise<{ value: bigint; formatted: string }> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.onDate)) throw new ValidationError('errors.core.badDate');
  const entityFilter = input.legalEntityId
    ? sql`(${sequenceFormats.legalEntityId} = ${input.legalEntityId} or ${sequenceFormats.legalEntityId} is null)`
    : isNull(sequenceFormats.legalEntityId);
  const [format] = await executor
    .select()
    .from(sequenceFormats)
    .where(
      and(
        eq(sequenceFormats.orgId, input.orgId),
        eq(sequenceFormats.kind, input.kind),
        entityFilter,
      ),
    )
    .orderBy(sql`${sequenceFormats.legalEntityId} nulls last`)
    .limit(1);
  if (!format) throw new NotFoundError('errors.core.sequence.noFormat');

  let entityCode = '';
  if (input.legalEntityId) {
    const [entity] = await executor
      .select({ code: legalEntities.code })
      .from(legalEntities)
      .where(and(eq(legalEntities.orgId, input.orgId), eq(legalEntities.id, input.legalEntityId)));
    if (!entity) throw new NotFoundError();
    entityCode = entity.code;
  } else if (format.template.includes('{ENTITY}')) {
    throw new ValidationError('errors.core.sequence.entityRequired');
  }

  const key = periodKey(input.onDate, format.reset, format.yearStartMonth);
  const [row] = await executor
    .insert(numberSequences)
    .values({
      orgId: input.orgId,
      legalEntityId: input.legalEntityId,
      kind: input.kind,
      periodKey: key,
      lastValue: 1n,
    })
    .onConflictDoUpdate({
      target: [
        numberSequences.orgId,
        numberSequences.legalEntityId,
        numberSequences.kind,
        numberSequences.periodKey,
      ],
      set: { lastValue: sql`${numberSequences.lastValue} + 1`, updatedAt: sql`now()` },
    })
    .returning({ value: numberSequences.lastValue });
  const value = row!.value;
  return {
    value,
    formatted: formatSequence(format.template, {
      value,
      entityCode,
      onDate: input.onDate,
      yearStartMonth: format.yearStartMonth,
    }),
  };
}
