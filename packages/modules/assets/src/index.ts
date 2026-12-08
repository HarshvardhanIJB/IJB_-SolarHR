import { registerAssetsModule } from './register-module';

export * from './pure';
export * from './constants';
export * from './permissions';
export * from './catalog';
export {
  assetFilters,
  assetInput,
  createAsset,
  exportRegister,
  getAsset,
  listAssets,
  requestWriteOff,
  writeOffInput,
  writeOffPreview,
  setRepair,
  updateAsset,
  writeOffAssetId,
  type AssetFilters,
  type AssetInput,
  type AssetListRow,
} from './register';
export {
  handoverCandidates,
  handoverDocumentLink,
  handoverInput,
  issueHandover,
  listHandovers,
  prepareHandover,
  requestAcknowledgementAgain,
  returnHolding,
  returnInput,
  signHandover,
  type HandoverInput,
  type HandoverView,
  type HoldingView,
  type SuggestedKit,
} from './handover';
export * from './reports';
export * from './mine';
export {
  approveClearance,
  assetRecoveriesFor,
  CHANGED_HOLDINGS_COMMENT,
  cancelClearance,
  clearancePersonId,
  clearanceView,
  lineInput,
  listClearances,
  openClearance,
  outstandingAssets,
  setClearanceDate,
  setClearanceLine,
  submitClearance,
  type AssetRecovery,
  type ClearanceLineView,
  type ClearanceListRow,
  type ClearanceView,
} from './clearance';
export {
  assetDocumentLink,
  assetDocuments,
  completeAssetUpload,
  requestAssetUpload,
} from './documents';
export { rescopeHeldAssets } from './rescope';
export { runAssetReminders } from './reminders';
export { registerAssetsModule };

registerAssetsModule();
