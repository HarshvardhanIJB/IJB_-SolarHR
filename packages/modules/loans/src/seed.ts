import { createHash } from 'node:crypto';
import type { Database } from '@solarhr/db';
import { createReferenceContext } from '@solarhr/core';
import { applyLoansReference } from './reference';
import { registerLoansModule } from './register';

/*
 * The loans module's data: only its reference data (./reference.ts: permissions on the starter
 * roles and the two approval routes), applied with the demo's ids. There is no demo loan: a loan is
 * asked for, approved and paid through the product. Idempotent.
 */

export const demoLoanId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:loans:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

export async function seedLoans(db: Database, orgId: string): Promise<{ permissions: number }> {
  registerLoansModule();
  const { ctx } = await createReferenceContext(db, orgId, 'loans', { mode: 'demo' });
  const permissions = await applyLoansReference(ctx);
  return { permissions };
}
