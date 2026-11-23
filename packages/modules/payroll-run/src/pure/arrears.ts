/*
 * Why an arrears line exists. The engine calls every correction to an earlier month "arrears", but to
 * a reader late loss of pay is not arrears: it is days of absence that were not known when the month
 * was paid. The cause is read from what the run knows (the late loss of pay and the reversals the
 * attendance period handed over); a correction for any other reason (a pay revision) keeps the word.
 */

export type ArrearsCause = 'late_lop' | 'reversal' | 'revision';

/** The pay period an engine arrears line corrects (`arrears.<period start>.<line>`). */
export function arrearsPeriodOf(code: string): string | null {
  return /^arrears\.(\d{4}-\d{2}-\d{2})\./.exec(code)?.[1] ?? null;
}

export function arrearsCauseOf(
  period: string | null,
  time: { lateLop: readonly string[]; reversals: readonly string[] },
  amount: bigint,
): ArrearsCause {
  if (period === null) return 'revision';
  const late = time.lateLop.includes(period);
  const back = time.reversals.includes(period);
  if (late && back) return amount < 0n ? 'late_lop' : 'reversal';
  if (late) return 'late_lop';
  if (back) return 'reversal';
  return 'revision';
}

/** The sheet section (and people-list chip) a cause belongs under. */
export const ARREARS_SECTION: Record<ArrearsCause, string> = {
  late_lop: 'late_loss_of_pay',
  reversal: 'loss_of_pay_taken_back',
  revision: 'arrears',
};
