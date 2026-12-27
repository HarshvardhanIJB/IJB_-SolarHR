import { groupLines, rowFor, rounded, type DocumentLayout, type LineRow } from './layout-model';
import { previewLines, samplePeople } from './layout-fixtures';
import { sum } from './money';
import { registerTable, type TableCell } from './register-layout';
import type { PayslipLayout } from './layout-model';
import type { StoredLine } from './register';

/*
 * Rows printed in whole rupees beside a total with paise (or the other way about) need not add up to
 * what the paper says. No amount is ever changed to make them agree: the layout screen and the
 * preview say where they differ, and by how much, on invented amounts that carry paise.
 */

export interface RoundingGap {
  /** The total's own words on the paper. */
  total: string;
  /** What the printed rows (or cells) add to, in paise. */
  rows: bigint;
  /** The total as printed, in paise. */
  printed: bigint;
}

const gap = (total: string, rows: bigint, printed: bigint): RoundingGap[] =>
  rows === printed ? [] : [{ total, rows, printed }];

/** One side of a payslip or settlement table against its total. */
function sideGap(
  rows: readonly LineRow[],
  lines: readonly StoredLine[],
  other: string,
  total: { label: string; decimals: 0 | 2 },
): RoundingGap[] {
  if (rows.length === 0) return [];
  const printed = groupLines(rows, lines, (l) => l.code, other).map((r) =>
    rounded(sum(r.items.map((l) => l.amount)), r.decimals),
  );
  return gap(total.label, sum(printed), rounded(sum(lines.map((l) => l.amount)), total.decimals));
}

const cellsSum = (cells: readonly TableCell[], places: 0 | 2) =>
  sum(cells.map((c) => (c.kind === 'money' && c.value !== null ? rounded(c.value, places) : 0n)));

export function roundingGaps(layout: DocumentLayout, payslip: PayslipLayout): RoundingGap[] {
  if (layout.document !== 'register') {
    if (layout.design === 'standard') return [];
    const lines = previewLines(layout);
    const earnings = lines.filter((l) => l.effect === 'earning');
    const deductions = lines.filter((l) => l.effect === 'deduction');
    const gross = sum(earnings.map((l) => l.amount));
    const taken = sum(deductions.map((l) => l.amount));
    return [
      ...sideGap(layout.earnings, earnings, layout.otherEarningsLabel, layout.gross),
      ...sideGap(
        layout.deductions,
        deductions,
        layout.otherDeductionsLabel,
        layout.totalDeductions,
      ),
      // The net beside the two totals as they are printed.
      ...gap(
        layout.net.label,
        rounded(gross, layout.gross.decimals) - rounded(taken, layout.totalDeductions.decimals),
        rounded(gross - taken, layout.net.decimals),
      ),
    ];
  }
  if (layout.design === 'standard') return [];
  const table = registerTable(layout, payslip, samplePeople(previewLines(payslip)), '2026-10-01');
  // The totals row against the cells printed above it.
  const columns = table.columns.flatMap((column, i) => {
    const total = table.totals[i]!;
    if (column.kind !== 'money' || total.kind !== 'money' || total.value === null) return [];
    const cells = table.rows.map((r) => r[i]!);
    return gap(
      column.label,
      cellsSum(cells, column.decimals),
      rounded(total.value, column.decimals),
    );
  });
  // A row's earnings against the gross printed beside them.
  const gross = layout.columns.find((c) => c.source.type === 'total' && c.source.total === 'gross');
  const at = gross ? table.columns.findIndex((c) => c.source === gross.key) : -1;
  const earningAt = table.columns.flatMap((column, i) => {
    const source = layout.columns.find((c) => c.key === column.source)?.source;
    const earning =
      source?.type === 'earningRows' ||
      column.source === 'other.earning' ||
      (source?.type === 'lines' &&
        source.lines.some((l) => rowFor([{ lines: ['earning.*'] }], l) !== null));
    return earning ? [i] : [];
  });
  const first = table.rows[0];
  const across =
    gross && first && earningAt.length
      ? gap(
          table.columns[at]!.label,
          sum(earningAt.map((i) => cellsSum([first[i]!], table.columns[i]!.decimals))),
          cellsSum([first[at]!], table.columns[at]!.decimals),
        )
      : [];
  return [...across, ...columns];
}
