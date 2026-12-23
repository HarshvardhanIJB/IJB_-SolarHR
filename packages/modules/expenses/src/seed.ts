import { createHash } from 'node:crypto';
import { expenseDimensions, expenseLedgerMappings, type Database } from '@solarhr/db';
import { createReferenceContext } from '@solarhr/core';
import {
  DEMO_CATEGORIES,
  DEMO_COST_CENTRES,
  DEMO_EFFECTIVE_FROM,
  DEMO_PROJECTS,
} from './demo-policy';
import { applyExpensesReference } from './reference';
import { registerExpensesModule } from './register';
import { ensureExpensePacks } from './seed-packs';

/*
 * Demo data for the invented organisation (WP-40): expenses' reference data (./reference.ts, with
 * the demo's ids), then invented categories, projects, cost centres and ledger names and the expense
 * policy pack's invented demo version. Idempotent. Nothing here is a real company's policy.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:expenses:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

/** Invented ledger names of the demo company's accounts. */
export const DEMO_LEDGERS: Record<string, string> = {
  LOCAL_TRAVEL: 'Local Conveyance (Demo)',
  MEALS: 'Staff Meals (Demo)',
  LODGING: 'Travelling - Lodging (Demo)',
  FARE: 'Travelling - Fares (Demo)',
  FUEL: 'Vehicle Fuel (Demo)',
  COMMS: 'Telephone and Internet (Demo)',
  OFFICE: 'Office Expenses (Demo)',
  MEDICAL: 'Staff Medical Aid (Demo)',
  'credit:salary': 'Employee Reimbursements Payable (Demo)',
  'credit:bank_transfer': 'Demo Bank Current A/c',
  'credit:upi': 'Demo Bank Current A/c',
  'credit:cheque': 'Demo Bank Current A/c',
  'credit:cash': 'Cash in Hand (Demo)',
};

export async function seedExpenses(
  db: Database,
  orgId: string,
  options: { demoData?: boolean } = {},
): Promise<{ permissions: number; categories: number }> {
  registerExpensesModule();
  const { ctx } = await createReferenceContext(db, orgId, 'expenses', { mode: 'demo' });
  const permissions = await applyExpensesReference(ctx);

  let categories = 0;
  if (options.demoData !== false) {
    const dims = [
      ...DEMO_CATEGORIES.map((c) => ({
        kind: 'category',
        code: c.code,
        name: c.name,
        sortOrder: c.sortOrder,
      })),
      ...DEMO_PROJECTS.map((x) => ({ kind: 'project', ...x })),
      ...DEMO_COST_CENTRES.map((x) => ({ kind: 'cost_centre', ...x })),
    ];
    for (const d of dims) {
      const inserted = await db
        .insert(expenseDimensions)
        .values({
          id: demoId(`dimension:${d.kind}:${d.code}`),
          orgId,
          kind: d.kind,
          code: d.code,
          name: d.name,
          effectiveFrom: DEMO_EFFECTIVE_FROM,
          sortOrder: d.sortOrder,
        })
        .onConflictDoNothing()
        .returning({ id: expenseDimensions.id });
      if (d.kind === 'category') categories += inserted.length;
    }
    for (const [key, ledger] of Object.entries(DEMO_LEDGERS)) {
      await db
        .insert(expenseLedgerMappings)
        .values({
          id: demoId(`mapping:${key}`),
          orgId,
          mappingKey: key,
          ledger,
          effectiveFrom: DEMO_EFFECTIVE_FROM,
        })
        .onConflictDoNothing();
    }
  }
  await ensureExpensePacks(db, orgId, { withDemoValues: options.demoData !== false });
  return { permissions, categories };
}
