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
export { REQUISITION_WORKFLOW_NAME, DEMO_DIRECTOR_GRADE_RANK } from './seed';

/** Registers what the module plugs into core: the approval entity of requisitions. */
export function registerRecruitmentModule(): void {
  registerRequisitionApproval();
  registerPipelineHooks();
}

registerRecruitmentModule();
