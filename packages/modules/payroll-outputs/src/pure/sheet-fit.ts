import { previewLines, samplePeople } from './layout-fixtures';
import type { PayslipLayout, RegisterLayout } from './layout-model';
import { registerTable, typeToFit } from './register-layout';

/*
 * Whether a register set to one sheet can be: judged before anyone's pay is in it, on its own
 * columns with ordinary names and figures of up to seven characters. The layout screen and the
 * proposal use the same answer.
 */

export function oneSheetType(layout: RegisterLayout, payslip: PayslipLayout): number {
  const table = registerTable(layout, payslip, samplePeople(previewLines(payslip)), '2026-10-01');
  return typeToFit(table, { money: 7, days: 4 });
}
