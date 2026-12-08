import '@solarhr/module-people';
import { registerRecoveryApproval } from './clearance';
import { registerAssetDocumentOwners } from './documents';
import { registerWriteOffApproval } from './register';

let done = false;
/** What the module plugs into core: its approval entities and document owners (idempotent). */
export function registerAssetsModule(): void {
  if (done) return;
  done = true;
  registerRecoveryApproval();
  registerWriteOffApproval();
  registerAssetDocumentOwners();
}
