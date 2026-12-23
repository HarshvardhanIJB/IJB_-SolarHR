import { createHash } from 'node:crypto';
import { payrollBankLayouts, type Database } from '@solarhr/db';
import { createReferenceContext } from '@solarhr/core';
import { DEMO_LAYOUTS } from './demo-layouts';
import { applyPayrollOutputsReference } from './reference';
import { registerPayrollOutputsModule } from './register-module';

/*
 * Demo data for the invented organisation (WP-34): payroll outputs' reference data
 * (./reference.ts, with the demo's ids and the demo's smallest cost-report group of 3), then two
 * invented demo bank layouts (added with `demoData: false` too, as before). Idempotent. Every
 * value is INVENTED demo data; a company enters its own.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:payroll-outputs:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

export async function seedPayrollOutputs(
  db: Database,
  orgId: string,
  options: { demoData?: boolean } = {},
): Promise<{ permissions: number; layouts: number }> {
  registerPayrollOutputsModule();
  const { ctx } = await createReferenceContext(db, orgId, 'payroll-outputs', { mode: 'demo' });
  // `demoData: false` has always given the real-site cost-report group (1), with the demo's ids.
  const permissions = await applyPayrollOutputsReference({
    ...ctx,
    demo: options.demoData !== false,
  });
  let layouts = 0;
  for (const layout of DEMO_LAYOUTS) {
    const inserted = await db
      .insert(payrollBankLayouts)
      .values({
        id: demoId(`layout:${layout.key}`),
        orgId,
        key: layout.key,
        name: layout.name,
        definition: layout.definition as unknown as Record<string, unknown>,
      })
      .onConflictDoNothing()
      .returning({ id: payrollBankLayouts.id });
    layouts += inserted.length;
  }
  return { permissions, layouts };
}
