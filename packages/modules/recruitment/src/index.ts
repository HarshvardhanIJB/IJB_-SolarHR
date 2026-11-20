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
export { REQUISITION_WORKFLOW_NAME, DEMO_DIRECTOR_GRADE_RANK } from './seed';

/** Registers what the module plugs into core: the approval entity of requisitions. */
export function registerRecruitmentModule(): void {
  registerRequisitionApproval();
}

registerRecruitmentModule();
