import type { ScopedSession } from '@solarhr/core';
import { requestDownload, storeDocument, type DocumentDeps } from '@solarhr/core/documents';
import { AUDIT, BONUS_REGISTER_DOC_TYPE, REGISTER_FILE_ACCESS } from './constants';
import { delegated } from './context';
import { getBonusRun } from './bonus';

/*
 * The bonus register as an Excel file (STAT-05): one row per person of the run with the outcome,
 * the reason for an exclusion, months and days worked, bonus wages, the rate, the statutory bonus,
 * ex-gratia on its own columns and whether it was paid. Stored as a restricted core document and
 * handed out as a short-lived link; the export is audited (counts only).
 */

const OUTCOME: Record<string, string> = {
  eligible: 'Eligible',
  ex_gratia: 'Ex-gratia only (above the eligibility wage)',
  excluded: 'Not eligible',
};
const REASON: Record<string, string> = {
  below_days: 'Fewer days worked than the minimum',
  above_wage: 'Above the eligibility wage every month',
  no_wages: 'No bonus wages in the year',
  settled: 'Paid in the final settlement',
};
/** Exact rupee text ("1234.56"): money never passes through a float (review). */
const rupees = (paise: string | null) => {
  const p = BigInt(paise ?? '0');
  const neg = p < 0n;
  const a = neg ? -p : p;
  return `${neg ? '-' : ''}${a / 100n}.${String(a % 100n).padStart(2, '0')}`;
};

export async function exportBonusRegister(
  s: ScopedSession,
  input: { runId: string; reason: string },
  deps: DocumentDeps = {},
): Promise<{ url: string; fileName: string }> {
  // The file holds every person's figures: the same reveal rule as the screen.
  const run = await getBonusRun(s, { runId: input.runId, reveal: { reason: input.reason } });
  const { default: ExcelJS } = await import('exceljs');
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Bonus register');
  sheet.addRow([
    `Bonus register ${run.entityName}, ${run.yearFrom} to ${run.yearTo}, rate ${run.ratePercent}%`,
  ]);
  sheet.addRow([
    'Employee',
    'Outcome',
    'Reason',
    'Months',
    'Days worked',
    'Bonus wages (₹)',
    'Rate (%)',
    'Statutory bonus (₹)',
    'Ex-gratia wages (₹)',
    'Ex-gratia (₹)',
    'Paid',
  ]);
  for (const r of run.register) {
    const row = sheet.addRow([
      r.name,
      OUTCOME[r.outcome] ?? r.outcome,
      r.exclusion ? (REASON[r.exclusion] ?? r.exclusion) : '',
      r.months,
      Number(r.daysWorked),
      rupees(r.bonusWages),
      Number(r.rateApplied),
      rupees(r.bonus),
      rupees(r.exGratiaWages),
      rupees(r.exGratia),
      r.paid ? 'Yes' : 'No',
    ]);
    for (const c of [6, 8, 9, 10]) row.getCell(c).alignment = { horizontal: 'right' };
  }
  const bytes = Buffer.from(await book.xlsx.writeBuffer());
  const fileName = `bonus-register-${run.yearFrom.slice(0, 4)}-${run.yearTo.slice(2, 4)}.xlsx`;
  const stored = await storeDocument(
    delegated(s, [REGISTER_FILE_ACCESS, 'documents.document.upload', 'documents.sensitive.read']),
    {
      typeKey: BONUS_REGISTER_DOC_TYPE,
      ownerEntityType: AUDIT.bonusRun,
      ownerEntityId: run.id,
      subjectUserId: null,
      legalEntityId: run.legalEntityId,
      title: `Bonus register ${run.yearFrom.slice(0, 4)}-${run.yearTo.slice(2, 4)}`,
      fileName,
      mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      bytes,
      source: 'generated',
    },
    deps,
  );
  const link = await requestDownload(
    delegated(s, [REGISTER_FILE_ACCESS, 'documents.document.read', 'documents.sensitive.read']),
    stored.document.id,
    {},
    deps,
  );
  await s.audit({
    action: 'settlements.bonus_run.register_exported',
    entityType: AUDIT.bonusRun,
    entityId: run.id,
    metadata: { people: run.register.length, reason: input.reason.trim() },
  });
  return { url: link.url, fileName };
}
