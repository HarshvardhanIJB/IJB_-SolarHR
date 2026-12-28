import { registerPayrollOutputsModule } from './register-module';

export * from './constants';
export * from './permissions';
export * from './pure';
export { DEMO_LAYOUTS, DEMO_DELIMITED_LAYOUT, DEMO_FIXED_LAYOUT } from './demo-layouts';
export { gatherRun, figuresOf, type GatheredRun } from './gather';
export {
  downloadPayslip,
  fullPayslip,
  listRunPayslips,
  OWN_REVEAL,
  myLatestPayslip,
  myPayslips,
  openPayslip,
  readPayslipFile,
  regeneratePayslip,
  renderQueuedSlips,
  type LatestPayslip,
  type MyPayslip,
  type PayslipView,
  type RunSlipRow,
  type SlipLineView,
} from './payslips';
export { registerReleaseAccess, type KeepAccess, type KeepAccessInput } from './release-access';
export {
  OutputsError,
  generateRunOutputs,
  registerOutputHooks,
  outputsStatus,
  runOutputsSweep,
  type OutputsStatus,
  type OutputDeps,
  type SweepResult,
} from './outputs';
export {
  exportRegister,
  getRegister,
  latestPayments,
  loadRegisterPeople,
  registerHtml,
  registerWorkbook,
  reprintRegister,
  type RegisterView,
} from './register';
export {
  debitAccounts,
  bankFileRun,
  downloadBankFile,
  generateBankFiles,
  listBankFiles,
  listLayouts,
  rejectBankFile,
  releaseBankFile,
  saveLayout,
  type BankFileView,
  type DebitAccountView,
  type GenerateResult,
  type LayoutRow,
} from './bank';
export {
  importPaymentResponse,
  listPayments,
  recordPaymentStatus,
  recordRunPaid,
  settlement,
  type PaymentView,
  type ResponseImportResult,
  type Settlement,
} from './payments';
export {
  bankLedgerNeeds,
  downloadJournalFile,
  exportJournal,
  exportPaymentVouchers,
  exportSettlementVoucher,
  getJournal,
  getPaymentVouchers,
  journalHistory,
  type JournalExport,
  type JournalFileView,
  type PaymentVouchersView,
  listMappings,
  mappingNeeds,
  mappingOn,
  saveMapping,
  type JournalView,
  type MappingView,
} from './ledger';
export {
  DIMENSIONS,
  costReport,
  costReportWorkbook,
  getOutputSettings,
  saveOutputSettings,
  type CostReport,
  type CostReportInput,
  type Dimension,
} from './cost';
export { unitNames, type UnitNames } from './names';
export {
  layoutScreenData,
  previewDocument,
  previewFrame,
  type LayoutScreenData,
  type PayLineChoice,
} from './layout-screen';
export {
  canPropose,
  documentLayoutsResource,
  draftLayout,
  identifiersPermitted,
  layoutById,
  layoutForRun,
  requireReadableEntity,
  pickForRun,
  layoutInForce,
  listLayoutVersions,
  pendingLayouts,
  pickLayout,
  proposeLayout,
  type PendingLayout,
  type LayoutInForce,
  type LayoutVersionView,
} from './document-layouts';
export {
  fullValuesFor,
  periodFacts,
  type FactsRequest,
  type MaskedValues,
  type PeriodFacts,
} from './document-facts';
export {
  byPerson,
  leaveFigures,
  leaveForPeriod,
  registerLeaveBalanceSource,
  type LeaveBalanceSource,
  type PeriodBalanceRow,
} from './leave-source';
export { registerTitleSource, titlesFor, type TitleSource } from './title-source';
export { previewPage } from './page';
export {
  figureSourced,
  registerFigureSource,
  resetFigureSources,
  type FigureSource,
  type SourcedFigure,
} from './figure-sources';
export { seedPayrollOutputs } from './seed';
export { registerPayrollOutputsModule };

registerPayrollOutputsModule();
export {
  journalExtrasFor,
  registerJournalExtras,
  resetJournalExtras,
  type JournalExtrasRun,
  type JournalExtrasSource,
} from './journal-extras';
export {
  COST_BASES,
  SETTLEMENT_POSTINGS,
  getJournalSettings,
  saveJournalSettings,
  type JournalSettings,
  type SettlementPosting,
} from './journal-settings';
export {
  registerSettlementRows,
  type SettlementRow,
  type SettlementRowsSource,
} from './settlement-rows';
