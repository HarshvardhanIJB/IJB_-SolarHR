import { registerTaxDeclarationsModule } from './register';

export * from './constants';
export * from './permissions';
export * from './pure';
export { registerTaxDeclarationsModule } from './register';
export { declarationDataSchema, type DeclarationData, type DeclarationDataInput } from './data';
export {
  draftInput,
  getMyTax,
  saveDraft,
  submitDeclaration,
  type DataView,
  type InForce,
  type ItemView,
  type MyTax,
  type Regime,
  type RegimeState,
} from './declarations';
export { compareRegimes, type Comparison, type RegimeSide } from './compare';
export {
  completeProofUpload,
  openProof,
  proofUploadInput,
  requestProofUpload,
  withdrawProof,
  type ProofResult,
} from './proofs';
export {
  decideProof,
  decisionInput,
  getDeclarationRecord,
  verificationQueue,
  type DeclarationRecord,
  type QueueRow,
  type VerificationQueue,
} from './verify';
export { reopenInput, requestReopen } from './reopen';
export {
  getWindowSettings,
  proposeWindow,
  saveJoinerDays,
  windowInput,
  type TaxWindow,
  type WindowInput,
  type WindowSettings,
} from './windows';
export { taxHome, type TaxHome } from './home';
export { declarationSource } from './source';

registerTaxDeclarationsModule();
