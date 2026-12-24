import { registerInterviewHooks } from './interviews/hooks';
import { registerDecisionApproval } from './scorecards/decision';
import { registerScreeningHook } from './screening/service';
import { registerPipelineHooks } from './pipeline/register';
import { registerRequisitionApproval } from './requisitions/service';

export * from './permissions';
export * from './resources';
export * from './requisitions/state';
export * from './requisitions/band';
export * from './requisitions/service';
export * from './openings/jd';
export * from './openings/service';
export * from './openings/lifecycle';
export * from './sources/service';
export * from './applications/consent';
export * from './applications/events';
export * from './applications/validate';
export * from './applications/service';
export * from './applications/public';
export * from './applications/hooks';
export * from './pipeline/state';
export * from './pipeline/hooks';
export * from './pipeline/service';
export { placeApplication, ensureOpeningStages, backfillPlacements } from './pipeline/internal';
export * from './candidates/matching';
export * from './candidates/events';
export * from './candidates/service';
export { applyProfileFields, profileView, type ProfileView } from './candidates/profile';
export * from './extraction/extractor';
export * from './extraction/schema';
export * from './extraction/service';
export * from './messages/merge-fields';
export * from './messages/service';
export * from './pool/service';
export * from './exports';
export * from './interviews/time';
export * from './interviews/state';
export * from './interviews/conflicts';
export * from './interviews/ics';
export * from './interviews/events';
export * from './interviews/service';
export { usersWithPermission } from './interviews/shared';
export * from './scorecards/consolidate';
export * from './scorecards/visibility';
export * from './scorecards/templates';
export * from './scorecards/service';
export * from './scorecards/decision';
export * from './screening/knockout';
export * from './screening/service';
export * from './screening/assessments';
export * from './checks/service';
export * from './analytics/service';
export { exportHiringList } from './analytics/export';
export * from './analytics/pure/report';
export { COST_KINDS, type CostKind } from './analytics/pure/cost';

/** Registers what the module plugs into core: the approval entity of requisitions. */
export function registerRecruitmentModule(): void {
  registerRequisitionApproval();
  registerPipelineHooks();
  registerInterviewHooks();
  registerDecisionApproval();
  registerScreeningHook();
}

registerRecruitmentModule();
