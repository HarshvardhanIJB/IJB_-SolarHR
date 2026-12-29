import { registerChangeApproval } from './changes';
import { registerImportApproval } from './import/service';
import { registerOrgResolvers } from './resolvers';

export * from './permissions';
export * from './resources';
export * from './structure';
export * from './positions';
export * from './people';
export * from './changes';
export * from './masters';
export * from './job-description';
export {
  headcountAsOf,
  orgChartAsOf,
  requisitionDraftFromPosition,
  type ChartData,
  type ChartDepartment,
  type HeadcountData,
  type RequisitionDraft,
} from './chart/service';
export {
  peopleReportingTo,
  registerOrgResolvers,
  resolveDepartmentHead,
  resolveReportingManager,
} from './resolvers';
export * from './import/types';
export {
  buildPlan,
  suggestMapping,
  proposeReportsTo,
  normKey,
  parseGradeRank,
  functionMismatch,
} from './import/plan';
export { parseHierarchyWorkbook } from './import/parse';
export {
  annotatedHierarchy,
  applyFix,
  commitBatch,
  decideItems,
  getBatch,
  IMPORT_ENTITY_TYPE,
  listBatches,
  setMapping,
  submitBatch,
  uploadHierarchy,
  type BatchState,
  type BatchSummary,
  type CommitSummary,
  type OverrideInput,
} from './import/service';

/** Registers everything the organisation module plugs into core: resolvers and approval entities. */
export function registerOrgModule(): void {
  registerOrgResolvers();
  registerChangeApproval();
  registerImportApproval();
}

registerOrgModule();
