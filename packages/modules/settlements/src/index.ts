import { registerSettlementsModule } from './register';

export * from './constants';
export * from './pure';
export * from './permissions';
export {
  registerSettlementGate,
  requireSettlementGates,
  settlementBlocks,
  type SettlementBlock,
  type SettlementGate,
} from './gates';
export * from './packs';
export * from './policy';
export * from './resources';
export { now as settlementsNow, setSettlementsClockOverride } from './clock';
export { orgToday as settlementsToday } from './context';
export {
  addRecovery,
  approveSettlement,
  cancelSettlement,
  chooseOvertime,
  settleOwedByAdjustment,
  owedFigure,
  type CancelEmployment,
  getSettlement,
  getSettlementFigures,
  listSettlements,
  openSettlement,
  recomputeSettlement,
  recordLateRecovery,
  recordRecovery,
  reopenSettlement,
  removeRecovery,
  sendBackSettlement,
  waiveNoticeDays,
  sendForVerification,
  setHold,
  settlementCandidates,
  startSettlement,
  verifySettlement,
  referenceOf,
  type OpenSettlementInput,
  type SettlementListRow,
  type SettlementRow,
  type SettlementView,
} from './settlements';
export {
  approveBonusRun,
  bonusLimits,
  bonusRunOptions,
  cancelBonusRun,
  computeBonusRun,
  createBonusRun,
  getBonusRun,
  listBonusRuns,
  sendBackBonusRun,
  sendBonusRun,
  updateBonusRun,
  type BonusRegisterRow,
  type BonusRunListRow,
  type BonusRunView,
} from './bonus';
export {
  accrualTotal,
  computeAccrual,
  gratuityOverview,
  listAccruals,
  type GratuityRow,
} from './gratuity';
export {
  downloadStatement,
  fullStatement,
  fullStatementOffered,
  myStatements,
  readStatementFile,
  renderQueuedStatements,
  requestStatement,
  runStatementSweep,
  statementData,
} from './statement';
export { lateAssetRecoveries, type LateAssetRecovery } from './late';
export { settlementWork, type SettlementWork, type SettlementWorkItem } from './work';
export { ensureSettlementPacks } from './seed-packs';
export { exportBonusRegister } from './register-file';
export { registerSettlementsModule };

registerSettlementsModule();
export {
  bonusPayerOf,
  gratuityPaidFor,
  payerSettlements,
  serviceOf,
  serviceStarts,
  type ServiceOf,
} from './service';
export {
  bonusUnpaid,
  type BonusUnpaidRow,
  type UnpaidAction,
  type UnpaidCannot,
  type UnpaidClaim,
} from './unpaid';
export { claimLive, holderOf, type ClaimHolder } from './claims';
/** Employed on a date across seat moves (WP-55): for other modules' raw queries over `employments e`. */
export { employedOn, serviceSince, SERVICE_SINCE } from './employed';

// WP-39: payroll's former-payment registry, for modules that depend on settlements but not on
// payroll-run (offboarding registers its exit cases there), and this module's own check name.
export {
  registerFormerPaymentCheck,
  requireFormerPaymentChecks,
  type FormerPaymentFinding,
} from '@solarhr/module-payroll-run';
export { FORMER_PAYMENT_CHECK } from './payroll';
// The attendance period a month's run reads for a person (offboarding decides absence pay by it).
export {
  monthWindow,
  owedOfCases,
  type OwedMonth,
  type OwedState,
} from '@solarhr/module-payroll-run';
export { previewStatement } from './preview';

export { absenceExitOf, attendedNotice, noticeAmount, type AbsenceExit } from './facts';
