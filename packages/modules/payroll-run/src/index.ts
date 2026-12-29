import { registerPayrollRunModule } from './register';

export * from './constants';
export * from './pure';
export * from './permissions';
export * from './packs';
export * from './policy';
export * from './resources';
export { now as payrollRunNow, setPayrollRunClockOverride } from './clock';
export * from './sources';
export * from './hooks';
export * from './former-checks';
export {
  createPayGroup,
  getPayGroup,
  legalEntityOptions,
  listPayGroups,
  savePayGroupSettings,
  settingsOn,
  updatePayGroup,
  calendarOf,
  type GroupSettingsInput,
  type PayGroupRow,
  type PayGroupVersionRow,
  type PayGroupView,
} from './groups';
export {
  addFormerEmployees,
  addOneOffPeople,
  afterExitPayGroups,
  cancelRun,
  createRun,
  excludePerson,
  formerEmployeeOptions,
  getRun,
  includePerson,
  listRuns,
  payGroupMembers,
  payGroupsOfPeople,
  runsForPeriod,
  type CreateRunInput,
  type RunDetail,
  type RunRow,
  type RunView,
} from './runs';
export {
  queueCompute,
  runCompute,
  runComputeSweep,
  syncRunPeople,
  type ComputeSummary,
} from './compute';
export {
  runChecks,
  type Check,
  type CheckItem,
  type CheckKey,
  type CheckLink,
  type RunChecks,
} from './checks';
export {
  approveRun,
  digestOfRun,
  lockRun,
  markReviewed,
  recordPayment,
  replayStoredRun,
  sendBackRun,
  sendForVerification,
  verifyRun,
  type ReplayCheck,
} from './stages';
export {
  listAdjustmentTypes,
  listAdjustments,
  paidDaysFor,
  parseAmount,
  requestAdjustment,
  saveAdjustmentType,
  withdrawAdjustment,
  type AdjustmentTypeInput,
  type AdjustmentTypeRow,
  type AdjustmentView,
} from './adjustments';
export {
  liftHold,
  listHolds,
  releasableHolds,
  requestHold,
  selectRelease,
  unselectRelease,
  type HoldView,
} from './holds';
export { getVariance, type VarianceRowView } from './variance-service';
export { priceClosedMonth, type MonthWages } from './closed-month';
export {
  overtimeComparisons,
  runOvertimeComparisons,
  type OvertimeComparisonRow,
} from './overtime-comparison';
export {
  getPersonSheet,
  listRunPeople,
  runPeopleLocked,
  runStatutoryFacts,
  runSummary,
  type LockedLine,
  type StatutoryFacts,
  type LockedPerson,
  type PersonRowView,
  type PersonSheet,
  type RunSummary,
  type SheetLine,
} from './results';
export { ensurePayrollRunPacks } from './seed-packs';
export { today as payrollRunToday } from './context';
export {
  hasTaxDeducted,
  payGroupOfPerson,
  projectTaxYear,
  type ProjectedMonth,
  type TaxProjection,
} from './projection';
export type { DeclarationReader } from './gather';
export {
  openingPaySource,
  registerOpeningPaySource,
  resetOpeningPaySource,
  type ApprovedCover,
  type OpeningPaySource,
} from './opening';
export {
  entitySpans,
  firstPaidMonths,
  knownNilMonths,
  openRunMonths,
  openingStandings,
  type PersonOpening,
  type TaxYearRef,
} from './opening-facts';
export {
  registerTaxDeclarationSource,
  resetTaxDeclarationSource,
  taxDeclarationSource,
  type DeclarationAnswer,
  type DeclarationQuery,
  type DeclaredClaim,
  type DeclaredTax,
  type TaxDeclarationSource,
} from './declarations';
export { registerPayrollRunModule };

registerPayrollRunModule();
export {
  daysWorkedPaid,
  heldPayOf,
  paidMonthsFrom,
  previewPersonPay,
  wageHistory,
  monthCanBeRun,
  type HeldPay,
  type PaidMonth,
  type PersonPayPreview,
  type WageMonth,
} from './preview';
export {
  isReleaseConstraint,
  isReleaseOnceConstraint,
  isRunPersonConstraint,
  paidReleases,
  paidReleaseWhere,
  paysRelease,
  RELEASE_INCLUDED_CONSTRAINT,
  RELEASE_ONCE_INDEX,
} from './release-check';
export {
  monthWindow,
  owedAfterAbsence,
  owedOfCases,
  type OwedMonth,
  type OwedState,
} from './absence-checks';
