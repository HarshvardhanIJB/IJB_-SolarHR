import type { Database } from '@solarhr/db';
import { applyGoLiveReference, goLiveReferenceId } from './reference';

/* Permissions and the approval route are reference data (reference.ts); there is no demo data here. */

export const goLiveSeedId = goLiveReferenceId;

export async function seedGoLive(db: Database, orgId: string): Promise<{ permissions: number }> {
  return applyGoLiveReference({ db, orgId });
}
