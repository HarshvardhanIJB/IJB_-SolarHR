import { createHash } from 'node:crypto';
import { statutoryLayouts, statutoryRegisterTemplates, type Database } from '@solarhr/db';
import { createReferenceContext } from '@solarhr/core';
import { DEMO_LAYOUTS, DEMO_REGISTERS } from './demo-layouts';
import { applyStatutoryReference } from './reference';
import { registerStatutoryModule } from './register-module';

/*
 * Demo data for the invented organisation (WP-36): statutory's reference data (./reference.ts,
 * with the demo's ids), then the demo layouts and register formats. The layouts and formats are
 * UNVERIFIED structure built from what is commonly published: a company replaces them, as new
 * versions, once a consultant has confirmed them. Idempotent.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:statutory:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

export async function seedStatutory(
  db: Database,
  orgId: string,
): Promise<{ permissions: number; layouts: number; registers: number }> {
  registerStatutoryModule();
  const { ctx } = await createReferenceContext(db, orgId, 'statutory', { mode: 'demo' });
  const permissions = await applyStatutoryReference(ctx);
  let layouts = 0;
  for (const layout of DEMO_LAYOUTS) {
    const inserted = await db
      .insert(statutoryLayouts)
      .values({
        id: demoId(`layout:${layout.key}:1`),
        orgId,
        key: layout.key,
        kind: layout.definition.kind,
        name: layout.name,
        stateCode: null,
        version: 1,
        definition: layout.definition as unknown as Record<string, unknown>,
        effectiveFrom: '2024-04-01',
        verified: false,
      })
      .onConflictDoNothing()
      .returning({ id: statutoryLayouts.id });
    layouts += inserted.length;
  }
  let registers = 0;
  for (const register of DEMO_REGISTERS) {
    const inserted = await db
      .insert(statutoryRegisterTemplates)
      .values({
        id: demoId(`register:${register.key}:1`),
        orgId,
        key: register.key,
        kind: register.template.kind,
        name: register.name,
        stateCode: null,
        version: 1,
        definition: register.template as unknown as Record<string, unknown>,
        effectiveFrom: '2024-04-01',
        verified: false,
      })
      .onConflictDoNothing()
      .returning({ id: statutoryRegisterTemplates.id });
    registers += inserted.length;
  }
  return { permissions, layouts, registers };
}
