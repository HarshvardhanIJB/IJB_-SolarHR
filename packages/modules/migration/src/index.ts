import { registerMigrationModule } from './register';

export * from './constants';
export * from './permissions';
export * from './pure';
export {
  discardBatch,
  getBatch,
  listBatches,
  registerMigrationApproval,
  sourceTotalsOf,
  stepOfSpec,
  submitBatch,
  uploadBatch,
  type BatchView,
  type UploadResult,
} from './staging';
export {
  checklist,
  reconciliation,
  stepStates,
  type Reconciliation,
  type StepStatus,
} from './checklist';
export { registerMigrationModule };

registerMigrationModule();
