import { addDays } from './dates';
import type { TypeRules } from './type-rules';

/* Compensatory days: how much an off day worked earns, and until when it may be used. */

type Bands = NonNullable<TypeRules['compOff']>['bands'];

/** Thousandths of a day earned by so many worked minutes; 0 when no band covers them. */
export function compOffMilli(workedMinutes: number, bands: Bands): number {
  const fitting = bands.filter(
    (b) =>
      workedMinutes >= b.fromHours * 60 && (b.toHours === null || workedMinutes <= b.toHours * 60),
  );
  return fitting.reduce((best, b) => Math.max(best, b.day * 1000), 0);
}

export function compOffExpiry(input: {
  workDate: string;
  approvedOn: string;
  validityDays: number;
  validFrom: 'work_date' | 'approval';
}): string | null {
  if (input.validityDays <= 0) return null;
  const from = input.validFrom === 'work_date' ? input.workDate : input.approvedOn;
  return addDays(from, input.validityDays);
}
