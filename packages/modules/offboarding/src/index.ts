import { registerOffboardingModule } from './register';

export * from './constants';
export * from './permissions';
export {
  exitCaseFindings,
  FORMER_PAYMENT_CHECK as OFFBOARDING_PAYMENT_CHECK,
} from './former-check';
export {
  offboardingPolicyPack,
  demoOffboardingPolicy,
  readPolicy,
  type OffboardingPolicy,
} from './policy';
export {
  decideExit,
  decideInput,
  dismissProposal,
  raiseExit,
  raiseInput,
  resign,
  resignInput,
  resubmitExit,
  resumeExit,
  resumeInput,
  closeSentBack,
  withdrawExit,
} from './cases';
export { caseOfChange, changeInput, requestChange, withdrawChange } from './changes';
export {
  clearanceQueue,
  overrideClearance,
  signOffInput,
  signOffItem,
  type QueueRow,
} from './clearance';
export {
  letterLink,
  prepareInput,
  prepareLetters,
  runExitLetters,
  signatories,
  signInput,
  signLetter,
  type LetterDeps,
} from './letters';
export {
  answerInput,
  interviewFor,
  rehireEligibility,
  rehireInput,
  setRehire,
  submitInterview,
  type InterviewView,
} from './interview';
export { leaveOne, runOffboardingDaily, type DailyResult } from './access';
export {
  exitCandidates,
  exitOfPerson,
  exitOptions,
  exitWork,
  getClearanceExit,
  getExit,
  openExit,
  type ClearanceExitView,
  listExits,
  myExit,
  type ExitListRow,
  type ExitView,
  type MyExit,
} from './read';
export { reopenSettlementFor } from './settle';
export { noticeChoices, noticeChoicesInput, type InLieuState } from './notice-choices';
export { restoreAccessAfterReinstatement } from './reinstate';
export { clearTypedExitDate } from './typed-exit';
export { setOffboardingClockOverride } from './clock';
export { registerOffboardingModule };

export { openExitAssetClearance } from './asset-clearance';
export * from './absence';

registerOffboardingModule();
