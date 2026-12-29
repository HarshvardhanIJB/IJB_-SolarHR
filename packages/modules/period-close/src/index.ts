import { registerPeriodCloseModule } from './register';

export * from './constants';
export * from './pure';
export * from './permissions';
export * from './packs';
export * from './policy';
export * from './resources';
export { now as periodCloseNow, setPeriodCloseClockOverride } from './clock';
export * from './events';
export * from './fingerprint';
export {
  getPeriod,
  listCycleSettings,
  materialisePeriods,
  periodEntities,
  periodOn,
  periodsFor,
  saveCycleSettings,
  toCycle,
  type PeriodRow,
  type SaveCycleInput,
  type SettingsRow,
  type SettingsView,
} from './periods';
export {
  loadPeriodPeople,
  loadPeriodState,
  summariesFor,
  unresolvedFor,
  type DaySummary,
  type Issue,
  type IssueKind,
  type MemberState,
  type PeriodPerson,
  type PeriodState,
} from './state';
export {
  lineOverview,
  myTeam,
  personDays,
  recentPeriods,
  sendBack,
  signOff,
  startVerification,
  type DayRow,
  type GroupView,
  type LineView,
  type MemberView,
  type PeriodListItem,
  type SignOffInput,
  type SignOffResult,
  type TeamView,
} from './verification';
export {
  computePeriodOvertime,
  listOvertime,
  overtimeStatus,
  overtimeUncounted,
  myOvertimeMinimum,
  type OvertimeRow,
  type OvertimeRunSummary,
  type OvertimeStatus,
  type OvertimeView,
} from './overtime';
export {
  convertRemainingAbsences,
  evaluateChecks,
  preCloseChecks,
  runChecks,
  type Check,
  type CheckItem,
  type CheckKey,
  type CloseChecks,
  type ConversionResult,
} from './checks';
export {
  SOURCE_FAILED,
  closeItemSourceKeys,
  registerCloseItemSource,
  type CloseItemSource,
} from './close-items';
export {
  listCloseRequests,
  prepareClose,
  requestReopen,
  type RequestRow,
  type RequestView,
} from './close';
export {
  markSnapshotUsed,
  payableDays,
  previewPayableDays,
  snapshotIsUsed,
  snapshotVersions,
  type PayableDaysResult,
  type PayablePerson,
} from './snapshot';
export {
  listAdjustments,
  requestLateLossOfPay,
  type AdjustmentRow,
  type AdjustmentView,
} from './adjustments';
export {
  closedDatesOf,
  closedDays,
  closedPeriodsOn,
  isDayClosed,
  registerPeriodCloseLock,
} from './lock';
export { dueIntervals, runReminderJob, type ReminderResult } from './jobs';
export { ensurePeriodClosePacks } from './seed-packs';
export { registerPeriodCloseModule };
export { actorPerson, today as periodCloseToday, trustedSession } from './context';

registerPeriodCloseModule();
export { unapprovedWork, type UnapprovedWork, type UnapprovedWorkList } from './unapproved';
export { closedPersonMonth, holdsMore, paysExtra, personMonthAsOf } from './closed-months';
export { removeEmptyOwedReadBy } from './empty-owed';
export { paidAfterExitPeople } from './paid-after-exit';
export { extraWorkOutside, type ExtraWorkMonth, type ExtraWorkOutside } from './open-extra-work';
export { periodStartOn, settingMonths, settingMonthsByCompany } from './setting-months';
export { overtimeApprovalFacts, payRuleOf, type OvertimePayRule } from './overtime';
export {
  closedOvertimeRegister,
  overtimeRegister,
  registerEntries,
  verifyOvertimeRegister,
  type OvertimeRegisterView,
  type RegisterLine,
} from './overtime-register';
