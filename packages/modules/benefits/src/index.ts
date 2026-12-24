import { registerBenefitsModule } from './register';

export * from './pure';
export * from './permissions';
export { setBenefitsClockOverride } from './clock';
export {
  createPolicy,
  getPolicy,
  listPolicies,
  policyFormOptions,
  policyInput,
  readWindowDays,
  saveTerms,
  saveWindowDays,
  setPolicyStatus,
  termsInput,
  updatePolicy,
  windowDaysInput,
  type PolicyInput,
  type PolicyRow,
  type PolicyVersionView,
  type PolicyView,
  type TermsInput,
  type WindowDays,
} from './policies';
export type { EligibilityProblem, OpenWindow } from './eligibility';
export {
  checkEsi,
  determineEsi,
  keepCover,
  listEsiReviews,
  recordedEsi,
  type EsiReview,
  type RecordedEsi,
} from './esi';
export {
  addDependant,
  declareLifeEvent,
  dependantInput,
  endCoverInput,
  enrolmentInput,
  getEnrolment,
  hrWindowInput,
  lifeEventInput,
  listEnrolments,
  openWindow,
  previewEnrolment,
  proposeEndOfCover,
  submitEnrolment,
  withdrawEnrolment,
  type DependantInput,
  type DependantRow,
  type EnrolmentDetail,
  type EnrolmentInput,
  type EnrolmentLine,
  type EnrolmentPreview,
  type EnrolmentRow,
  type FamilySuggestion,
  type HrWindowInput,
  type LifeEventInput,
} from './enrolments';
export { listMembers, setMemberNumber, type MemberView } from './members';
export {
  listOutstanding,
  proposeWriteOff,
  writeOffInput,
  type OutstandingPremium,
} from './leavers';
export {
  createEndorsement,
  endorsementFile,
  listEndorsements,
  previewEndorsement,
  type EndorsementLineView,
  type EndorsementView,
} from './endorsements';
export {
  cardDownload,
  completeCardUpload,
  completeProofUpload,
  proofDownload,
  requestCardUpload,
  requestProofUpload,
  type UploadInput,
} from './documents';
export {
  addClaimStep,
  claimInput,
  claimStepInput,
  listClaims,
  myClaims,
  recordClaim,
  type ClaimInput,
  type ClaimStepInput,
  type ClaimView,
} from './claims';
export { myBenefits, openEnrolmentWindows, type MyBenefits, type MyPolicy } from './mine';
export { benefitStaff, type BenefitStaff } from './staff';
export { registerBenefitsModule } from './register';

registerBenefitsModule();
