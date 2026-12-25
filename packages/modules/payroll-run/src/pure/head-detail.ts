/*
 * A tax sheet for someone who checks a run but does not verify declarations: the totals the run is
 * checked against (salary, deductions claimed, exemptions, taxable income, tax), never what a person
 * spends on. Salary shows as its total only: beside this employer's own lines, an earlier employer's
 * salary would be the difference. Lines are kept by an explicit list, so a new head or claim line is
 * hidden until listed. Works on the sheet as it leaves the service (amounts as text paise).
 */

export interface SheetViewLine {
  key: string;
  label: string;
  role: string;
  amount: string;
  reference?: string | null;
}

const PAY_AND_TOTALS = new Set([
  'salary.gross',
  'salary.net',
  'deduction.professional_tax',
  'deduction.standard',
  'income.taxable',
]);

const keptInYear = (key: string) =>
  PAY_AND_TOTALS.has(key) || key.startsWith('perquisite.') || key.startsWith('tax.');

const sum = (lines: readonly SheetViewLine[]) =>
  lines.reduce((total, l) => total + BigInt(l.amount), 0n);

/** One regime's lines: exemptions and deductions claimed each as one total. */
export function totalsOnlyLines<L extends SheetViewLine>(lines: readonly L[]): L[] {
  const exempt = lines.filter((l) => l.key.startsWith('exempt.'));
  // Home-loan interest reaches the sheet as a house-property loss: it is a deduction claimed.
  const loss = -sum(lines.filter((l) => l.key === 'income.house_property'));
  const claimed = sum(lines.filter((l) => l.key === 'deduction.total')) + (loss > 0n ? loss : 0n);
  const out: L[] = [];
  const total = (key: string, label: string, role: string, amount: bigint) =>
    out.push({ key, label, role, amount: String(amount), reference: null } as SheetViewLine as L);
  let exemptDone = false;
  const exemptTotal = () => {
    if (exemptDone || sum(exempt) === 0n) return;
    exemptDone = true;
    total('exempt.total', 'Total exemptions', 'exempt', sum(exempt));
  };
  for (const line of lines) {
    // Where the exemption lines stood.
    if (line.key.startsWith('exempt.')) exemptTotal();
    if (line.key === 'income.taxable')
      total('deduction.total', 'Total deductions claimed', 'total', claimed);
    if (keptInYear(line.key)) out.push(line);
  }
  return out;
}

/** The month's working: tax deducted here and at an earlier employer as one figure. */
export function totalsOnlyTds<L extends SheetViewLine>(lines: readonly L[]): L[] {
  const previous = sum(lines.filter((l) => l.key === 'tds.deducted_previous'));
  return lines
    .filter((l) => l.key !== 'tds.deducted_previous')
    .map((l) =>
      l.key === 'tds.deducted_here' && previous !== 0n
        ? { ...l, label: 'Tax already deducted', amount: String(BigInt(l.amount) + previous) }
        : l,
    );
}
