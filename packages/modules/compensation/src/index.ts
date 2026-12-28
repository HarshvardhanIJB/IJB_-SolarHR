import { registerCompensationApprovals } from './approvals';
import { registerCompensationTimeline } from './timeline';

export { setCompensationClockOverride } from './clock';
export * from './permissions';
export * from './constants';
export {
  COMPENSATION_PACKS,
  COUNTRY,
  CITY_TIER_DIMENSION,
  GRADE_DIMENSION,
  gradeAllowancesPack,
  gradePolicyPack,
  salaryBandPack,
} from './packs';
export {
  bandPosition,
  entitlements,
  entitlementsFor,
  gradePolicy,
  gradePolicyFor,
  listGrades,
  policyBook,
  policyMatrix,
  salaryBand,
  salaryBandFor,
  type BandPosition,
  type BandState,
  type Entitlement,
  type GradePolicy,
  type GradeRow,
  type PolicyMatrixRow,
  type SalaryBand,
} from './policy';
export * from './validate';
export { computeSample, sampleEmployeeInput } from './validate';
export { PREVIEW_POLICY, SAMPLE_STATUTORY } from './preview';
export {
  toEngineComponents,
  toSalaryVersion,
  engineVariables,
  structureVariables,
} from './structure-model';
export * from './components';
export {
  previewBreakdown,
  previewInput,
  type PreviewInput,
  type PreviewLine,
  type PreviewView,
} from './breakdown';
export { employmentFactsList, orgToday, ownPersonId, type EmploymentFacts } from './common';
export * from './structures';
export {
  PAY_PURPOSE,
  annualPayOf,
  assignmentInput,
  listAssignmentRows,
  payOverview,
  proposePayAssignment,
  revealPayAssignment,
  type AssignmentInput,
  type AssignmentRow,
  type AssignmentView,
  type BandPlace,
  type PayOverview,
  type RevealedPay,
} from './assignments';
export {
  REVISION_REASONS,
  assertTaxYearOpen,
  getRevision,
  hasApprovedPay,
  listRevisions,
  previewRevision,
  proposeRevision,
  revisionInput,
  taxYearStartOn,
  type BandVerdict,
  type RevisionInput,
  type RevisionPreview,
  type RevisionRow,
} from './revisions';
export {
  rupees,
  myRevisionLetters,
  revisionLetterLink,
  runRevisionLetters,
  signRevisionLetter,
  type MyRevisionLetter,
  type RevisionLetterDeps,
} from './revision-letters';
export {
  closeCycle,
  createCycle,
  cycleDetail,
  cycleInput,
  decideIncrements,
  eligibleForCycle,
  incrementInput,
  listCycles,
  MIN_UNIT_PEOPLE,
  proposeIncrement,
  type CycleDetail,
  type CycleRow,
  type EligiblePerson,
  type ItemRow,
  type UnitTotal,
} from './increments';
export * from './contributions';
export * from './exceptions';
export {
  payHistoryImportSpec,
  PAY_HISTORY_SPEC_KEY,
  OUTSIDE_BAND_CODE,
  type PayHistorySummary,
} from './pay-history';
export * from './payroll-input';
export * from './overtime-check';
export { checkBudgetAgainstBand, type BandCheckInput, type BandCheckResult } from './band-check';
export { registerCompensationApprovals } from './approvals';
export { registerCompensationTimeline, TIMELINE_KEY } from './timeline';
export { ensureCompensationPacks } from './seed-packs';

/**
 * Declares the approval entities and the career-timeline source of this module (idempotent). The
 * web server calls it once at start-up, next to the requisition band check registration.
 */
export function registerCompensationModule(): void {
  registerCompensationApprovals();
  registerCompensationTimeline();
}

registerCompensationModule();
