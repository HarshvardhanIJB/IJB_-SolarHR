import type { SeededTestDatabase } from '@solarhr/core/testing';
import { demoMovementId, seedMovements } from './seed';

export { demoMovementId };

export const seedMovementsForTest = (t: Pick<SeededTestDatabase, 'client' | 'orgId'>) =>
  seedMovements(t.client.db, t.orgId);
