import { registerPayrollOutputsModule } from './register-module';

export * from './constants';
export * from './permissions';
export * from './pure';
export { DEMO_LAYOUTS, DEMO_DELIMITED_LAYOUT, DEMO_FIXED_LAYOUT } from './demo-layouts';
export { gatherRun, figuresOf, type GatheredRun } from './gather';
export {
  downloadPayslip,
  listRunPayslips,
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
export { registerReleaseAccess, type ReopenAccess, type ReopenAccessInput } from './release-access';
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
  exportJournal,
  getJournal,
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
