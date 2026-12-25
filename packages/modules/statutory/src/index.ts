import { registerStatutoryModule } from './register-module';

export * from './constants';
export * from './permissions';
export * from './pure';
export {
  DEMO_ESI_SHEET,
  DEMO_LAYOUTS,
  DEMO_LWF_STATEMENT,
  DEMO_PF_ECR,
  DEMO_PT_STATEMENT,
  DEMO_REGISTERS,
} from './demo-layouts';
export {
  DEFAULT_SETTINGS,
  calendarEntities,
  calendarToday,
  ensureObligation,
  entityItems,
  getCalendar,
  getSettings,
  listOwners,
  myFilingsDue,
  listRegistrations,
  openObligation,
  ownerUsers,
  saveSettings,
  settingsOverview,
  setEntityOwner,
  setObligationOwner,
  type Calendar,
  type FilingDueFact,
  type CalendarRow,
  type OwnerRef,
  type OwnerRow,
  type OwnerView,
  type RegistrationRow,
  type Settings,
  type SettingsOverview,
} from './calendar';
export {
  FileCheckError,
  downloadFile,
  generateFile,
  getFiling,
  listFilings,
  prepareFiling,
  previewFiling,
  type Deps as FilingDeps,
  type FileView,
  type FilingView,
  type GenerateResult,
  type PrepareResult,
} from './filings';
export {
  challanObligation,
  completeProofUpload,
  confirmChallan,
  listChallans,
  recordChallan,
  registerChallanApprovals,
  rejectChallan,
  requestProofUpload,
  withdrawChallan,
  type ChallanView,
  type RecordInput,
} from './challans';
export { layoutFor, listLayouts, saveLayout, type LayoutRow } from './layouts';
export {
  buildRegister,
  downloadRegister,
  listRegisterFiles,
  listRegisterTemplates,
  registerBodyHtml,
  requestRegister,
  runRegisterSweep,
  saveRegisterTemplate,
  type RegisterFileView,
  type TemplateRow,
} from './registers';
export {
  downloadMuster,
  listMusterFiles,
  listMusterLayouts,
  listMusterPeriods,
  musterCodes,
  musterEntities,
  previewMuster,
  requestMuster,
  runMusterSweep,
  saveMusterLayout,
  saveMusterNote,
  type MusterFileView,
  type MusterLayoutRow,
  type MusterView,
} from './muster';
export type { MusterPeriod } from './muster-data';
export { musterHtml, musterWorkbook } from './muster-render';
export { registerAttendanceBridge } from './attendance-bridge';
export { LATE_CLOSE_ITEMS, registerLateCloseItems } from './close-items';
export { runReminderSweep, type ReminderResult } from './reminders';
export { loadSources, type SourceLoader, type Sources } from './sources';
export type { FileDeps } from './context';
export { seedStatutory } from './seed';
export { registerStatutoryModule };

registerStatutoryModule();
