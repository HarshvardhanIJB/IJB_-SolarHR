import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { hasPermission } from '@solarhr/core';
import {
  bankLedgerNeeds,
  costReport,
  costReportWorkbook,
  downloadJournalFile,
  exportPaymentVouchers,
  exportSettlementVoucher,
  getJournalSettings,
  getPaymentVouchers,
  journalHistory,
  saveJournalSettings,
  bankFileRun,
  debitAccounts,
  downloadBankFile,
  downloadPayslip,
  exportJournal,
  exportRegister,
  reprintRegister,
  fullPayslip,
  generateBankFiles,
  getJournal,
  getOutputSettings,
  getRegister,
  importPaymentResponse,
  listBankFiles,
  listLayouts,
  listMappings,
  listPayments,
  listRunPayslips,
  mappingNeeds,
  myPayslips,
  openPayslip,
  outputsStatus,
  recordPaymentStatus,
  recordRunPaid,
  regeneratePayslip,
  rejectBankFile,
  releaseBankFile,
  saveLayout,
  saveMapping,
  saveOutputSettings,
  settlement,
  COST_BASES,
  DIMENSIONS,
  PAYMENT_STATUSES,
  SETTLEMENT_POSTINGS,
} from '@solarhr/module-payroll-outputs';
import { payrollRunNow, payrollRunToday } from '@solarhr/module-payroll-run';
import { authedProcedure, permissionProcedure, router } from '../trpc';

/*
 * The outputs of a locked payroll run (WP-34): payslips, the salary register, bank files and payment
 * status, the accounting journal and cost reports. Every procedure goes through the module's
 * services, which apply permission and scope; this file validates the shape of the input. Files are
 * never sent through here: a procedure that makes one answers with a short-lived signed link.
 * Amounts that travel in are text paise in mutations; no amount is ever part of a URL.
 */

const id = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const text = (max: number) => z.string().max(max);

const anyOf = (...permissions: string[]) =>
  authedProcedure.meta({ permissions }).use(({ ctx, next }) => {
    if (!permissions.some((p) => hasPermission(ctx.actor, p)))
      throw new TRPCError({ code: 'FORBIDDEN', message: 'errors.core.accessDenied' });
    return next();
  });

const own = permissionProcedure('payroll.payslip.own');
const slipRead = permissionProcedure('payroll.payslip.read');
const slipRegenerate = permissionProcedure('payroll.payslip.regenerate');
const registerRead = permissionProcedure('payroll.register.read');
const bankRead = permissionProcedure('payroll.bankfile.read');
const bankGenerate = permissionProcedure('payroll.bankfile.generate');
const bankRelease = permissionProcedure('payroll.bankfile.release');
const bankDownload = permissionProcedure('payroll.bankfile.download');
const paymentRecord = permissionProcedure('payroll.payment.record');
const layoutManage = permissionProcedure('payroll.layout.manage');
const journalRead = permissionProcedure('payroll.journal.read');
const mappingManage = permissionProcedure('payroll.mapping.manage');
const costRead = permissionProcedure('payroll.cost.read');
const runRead = permissionProcedure('payroll.run.read');
const runPay = permissionProcedure('payroll.run.pay');

const slips = router({
  mine: own.query(({ ctx }) => ctx.scope((s) => myPayslips(s))),
  open: anyOf('payroll.payslip.own', 'payroll.payslip.read')
    .input(z.object({ slipId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => openPayslip(s, input))),
  download: anyOf('payroll.payslip.own', 'payroll.payslip.read')
    .input(z.object({ slipId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => downloadPayslip(s, input))),
  /** The slip with identifiers in full, as a page to print: drawn now, stored nowhere, audited. */
  fullCopy: anyOf('payroll.payslip.own', 'payroll.payslip.read')
    .input(z.object({ slipId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => fullPayslip(s, input))),
  forRun: slipRead
    .input(z.object({ runId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => listRunPayslips(s, input))),
  regenerate: slipRegenerate
    .input(z.object({ slipId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => regeneratePayslip(s, input))),
});

const register = router({
  get: registerRead
    .input(z.object({ runId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => getRegister(s, input))),
  export: registerRead
    .input(z.object({ runId: id, format: z.enum(['xlsx', 'pdf']) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => exportRegister(s, input))),
  /** A locked run's register in the layout that applies now, as a page to print, marked a reprint. */
  reprint: registerRead
    .input(z.object({ runId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => reprintRegister(s, input))),
});

const layouts = router({
  list: bankRead.query(({ ctx }) => ctx.scope((s) => listLayouts(s))),
  save: layoutManage
    .input(
      z.object({
        id: id.optional(),
        key: text(40),
        name: text(80),
        definition: z.unknown(),
        active: z.boolean().optional(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => saveLayout(s, input))),
});

const bank = router({
  accounts: bankRead
    .input(z.object({ runId: id, onDate: date }))
    .query(({ ctx, input }) => ctx.scope((s) => debitAccounts(s, input))),
  files: bankRead
    .input(z.object({ runId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => listBankFiles(s, input))),
  generate: bankGenerate
    .input(
      z.object({
        runId: id,
        layoutId: id,
        debitAccountId: id,
        valueDate: date,
        personIds: z.array(id).min(1).max(2000).optional(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => generateBankFiles(s, input))),
  locate: bankRead
    .input(z.object({ fileId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => bankFileRun(s, input))),
  release: bankRelease
    .input(z.object({ fileId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => releaseBankFile(s, input))),
  reject: bankRelease
    .input(z.object({ fileId: id, comment: text(300).min(3) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => rejectBankFile(s, input))),
  download: bankDownload
    .input(z.object({ fileId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => downloadBankFile(s, input))),
});

const payments = router({
  list: bankRead
    .input(z.object({ runId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => listPayments(s, input))),
  settlement: bankRead
    .input(z.object({ runId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => settlement(s, input))),
  record: paymentRecord
    .input(
      z.object({
        paymentId: id,
        status: z.enum(PAYMENT_STATUSES),
        reason: text(200).nullish(),
        date: date.nullish(),
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => recordPaymentStatus(s, input, { now: payrollRunNow() })),
    ),
  importResponse: paymentRecord
    .input(
      z.object({
        runId: id,
        layoutId: id,
        text: z.string().max(2_000_000),
        commit: z.boolean(),
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => importPaymentResponse(s, input, { now: payrollRunNow() })),
    ),
  recordRunPaid: runPay
    .input(z.object({ runId: id }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => recordRunPaid(s, input, { now: payrollRunNow() })),
    ),
});

const voucherFormat = z.enum(['tally', 'csv']);

const journal = router({
  get: journalRead
    .input(z.object({ runId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => getJournal(s, input))),
  export: journalRead
    .input(
      z.object({
        runId: id,
        format: z.enum(['xlsx', 'tally', 'csv']),
        company: text(120).optional(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => exportJournal(s, input))),
  payments: journalRead
    .input(z.object({ runId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => getPaymentVouchers(s, input))),
  exportPayments: journalRead
    .input(z.object({ runId: id, format: voucherFormat }))
    .mutation(({ ctx, input }) => ctx.scope((s) => exportPaymentVouchers(s, input))),
  exportSettlement: journalRead
    .input(z.object({ runId: id, personId: id, format: voucherFormat }))
    .mutation(({ ctx, input }) => ctx.scope((s) => exportSettlementVoucher(s, input))),
  history: journalRead
    .input(z.object({ runId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => journalHistory(s, input))),
  download: journalRead
    .input(z.object({ runId: id, fileId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => downloadJournalFile(s, input))),
  settings: journalRead.query(({ ctx }) => ctx.scope((s) => getJournalSettings(s))),
  saveSettings: mappingManage
    .input(
      z.object({
        tallyCompanies: z.record(id, text(120)),
        costBasis: z.enum(COST_BASES),
        settlementPosting: z.enum(SETTLEMENT_POSTINGS),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => saveJournalSettings(s, input))),
});

const mapping = router({
  /** Days a leaver can sign in to read released held pay's slip: who may change it reads it. */
  releaseAccess: mappingManage.query(({ ctx }) =>
    ctx.scope(async (s) => ({ days: (await getOutputSettings(s)).releaseAccessDays })),
  ),
  list: journalRead.query(({ ctx }) => ctx.scope((s) => listMappings(s))),
  needs: mappingManage
    .input(z.object({ runId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => mappingNeeds(s, input))),
  bankNeeds: mappingManage
    .input(z.object({ runId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => bankLedgerNeeds(s, input))),
  save: mappingManage
    .input(
      z.object({
        key: text(120),
        label: text(120).optional(),
        ledger: text(100),
        splitDepartment: z.boolean(),
        splitCostCentre: z.boolean(),
        effectiveFrom: date,
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => saveMapping(s, input))),
});

const costInput = z.object({
  dimension: z.enum(DIMENSIONS),
  runId: id.optional(),
  from: date.optional(),
  to: date.optional(),
  legalEntityId: id.optional(),
});

const cost = router({
  report: costRead
    .input(costInput)
    .query(({ ctx, input }) => ctx.scope((s) => costReport(s, input))),
  export: costRead.input(costInput).mutation(({ ctx, input }) =>
    ctx.scope(async (s) => ({
      fileName: 'payroll-cost.xlsx',
      base64: (await costReportWorkbook(s, input)).toString('base64'),
    })),
  ),
  settings: costRead.query(({ ctx }) => ctx.scope((s) => getOutputSettings(s))),
  saveSettings: mappingManage
    .input(
      z.object({
        costMinGroup: z.number().int().min(1).max(50).optional(),
        releaseAccessDays: z.number().int().min(1).max(90).optional(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => saveOutputSettings(s, input))),
});

const outputs = router({
  status: runRead
    .input(z.object({ runId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => outputsStatus(s, input))),
});

export const payrollOutputs = router({
  outputs,
  today: runRead.query(({ ctx }) => ctx.scope((s) => payrollRunToday(s, payrollRunNow()))),
  slips,
  register,
  layouts,
  bank,
  payments,
  journal,
  mapping,
  cost,
});
