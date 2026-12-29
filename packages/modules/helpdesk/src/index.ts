import { registerHelpdeskModule } from './register';

export * from './constants';
export * from './pure';
export * from './permissions';
export { now as helpdeskNow, setHelpdeskClockOverride } from './clock';
export { orgToday } from './context';
export { helpdeskEvents } from './events';
export {
  listChanges,
  listCommittees,
  proposeChange,
  searchStaffForNaming,
  searchStaffLogins,
  type ChangeInput,
  type ChangeView,
  type CommitteeKind,
  type CommitteeView,
} from './committee';
export {
  addAttachment,
  attachmentLink,
  addEntry,
  advanceStage,
  committeeYear,
  confidentialWork,
  declareConflict,
  escalateLateMatters,
  fileAppeal,
  fileRespondentAppeal,
  getMatter,
  listMatters,
  openToMember,
  raiseMatter,
  readersFor,
  requestConciliation,
  runConfidentialSweep,
  serveMatter,
  withdrawMatter,
  type AdvanceInput,
  type AttachmentView,
  type CommitteeYear,
  type EntryAudience,
  type EntryInput,
  type EntryView,
  type MatterDetail,
  type MatterSummary,
  type PartyView,
  type RaiseInput,
  type ServeInput,
  type Viewer,
} from './confidential';
export {
  PRIORITIES,
  addNote,
  assignCase,
  closeCase,
  findCases,
  getCase,
  getFaq,
  helpdeskWork,
  openOrdinaryCases,
  raiseCasePriority,
  type OpenCaseForRules,
  listCategories,
  listFaq,
  mayWork,
  myCases,
  queue,
  raiseCase,
  reopenCase,
  reply,
  resolveCase,
  saveCategory,
  saveFaq,
  suggestFaq,
  type CaseDetail,
  type CaseMatch,
  type CaseRow,
  type CaseStatus,
  type CategoryInput,
  type CategoryView,
  type FaqView,
  type HelpdeskWork,
  type MessageView,
  type Priority,
  type QueueFilter,
  type RaiseCaseInput,
} from './helpdesk';
export { readStageLimits, readReopenDays } from './policy';
export { HELPDESK_PACKS, POSH_DEFAULTS, HELPDESK_DEFAULTS } from './packs';
export { ensureHelpdeskDemoLimits } from './seed-packs';
export { seatDemoCommittees } from './seat';
export { registerHelpdeskModule };

registerHelpdeskModule();
