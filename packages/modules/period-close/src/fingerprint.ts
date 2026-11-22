import { createHash } from 'node:crypto';

/** The parts of a daily record a sign-off covers. */
export interface FingerprintRecord {
  workDate: string;
  status: string;
  dayType: string;
  expectedMinutes: number;
  workedMinutes: number;
  lateMinutes: number;
  earlyMinutes: number;
  flags: readonly string[];
  inputHash: string;
}

/**
 * A short fingerprint of a person's daily records for a period. It changes when any covered day
 * changes (a regularisation, an approved leave, a recompute with different inputs) and not when a
 * record is recomputed to the same result. Days without a record are part of it ("none").
 */
export function fingerprintRecords(
  days: readonly string[],
  records: readonly FingerprintRecord[],
): string {
  const byDate = new Map(records.map((r) => [r.workDate, r]));
  const lines = days.map((date) => {
    const r = byDate.get(date);
    return r
      ? [
          date,
          r.status,
          r.dayType,
          r.expectedMinutes,
          r.workedMinutes,
          r.lateMinutes,
          r.earlyMinutes,
          [...r.flags].sort().join(','),
          r.inputHash,
        ].join('|')
      : `${date}|none`;
  });
  return createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 32);
}
