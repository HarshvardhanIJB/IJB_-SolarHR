import { createHash } from 'node:crypto';
import { asc, eq } from '@solarhr/db/orm';
import { departments, performanceGoals, type Database } from '@solarhr/db';
import { createReferenceContext } from '@solarhr/core';
import { applyPerformanceReference } from './reference';
import { registerPerformanceModule } from './register';

/*
 * Demo data for the invented organisation (WP-50): performance's reference data (./reference.ts,
 * with the demo's ids), then a few invented company and department goals so the screens are not
 * empty. Idempotent. Nothing here is a real company's plan.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:performance:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

export const DEMO_COMPANY_GOALS = [
  { key: 'rooftop', title: 'Commission 120 MW of rooftop solar', unit: 'count', target: 120n },
  { key: 'safety', title: 'Zero lost-time injuries on our sites', unit: 'count', target: 1n },
  {
    key: 'margin',
    title: 'Raise project gross margin to 24 percent',
    unit: 'percent',
    target: 24n,
  },
] as const;

export async function seedPerformance(
  db: Database,
  orgId: string,
  options: { demoData?: boolean } = {},
): Promise<{ permissions: number; goals: number }> {
  registerPerformanceModule();
  const { ctx } = await createReferenceContext(db, orgId, 'performance', { mode: 'demo' });
  const permissions = await applyPerformanceReference(ctx);

  let goals = 0;
  if (options.demoData !== false) {
    for (const g of DEMO_COMPANY_GOALS) {
      const inserted = await db
        .insert(performanceGoals)
        .values({
          id: demoId(`goal:company:${g.key}`),
          orgId,
          level: 'company',
          title: g.title,
          unit: g.unit,
          startValue: 0n,
          targetValue: g.target,
          currentValue: 0n,
          weight: 30,
          dueDate: '2027-03-31',
        })
        .onConflictDoNothing()
        .returning({ id: performanceGoals.id });
      goals += inserted.length;
    }
    const depts = await db
      .select({ id: departments.id, name: departments.name, code: departments.code })
      .from(departments)
      .where(eq(departments.orgId, orgId))
      .orderBy(asc(departments.code))
      .limit(3);
    for (const d of depts) {
      const inserted = await db
        .insert(performanceGoals)
        .values({
          id: demoId(`goal:department:${d.code}`),
          orgId,
          level: 'department',
          parentGoalId: demoId('goal:company:rooftop'),
          title: `${d.name}: deliver the year's rooftop plan on time`,
          departmentId: d.id,
          unit: 'percent',
          startValue: 0n,
          targetValue: 100n,
          currentValue: 0n,
          weight: 40,
          dueDate: '2027-03-31',
        })
        .onConflictDoNothing()
        .returning({ id: performanceGoals.id });
      goals += inserted.length;
    }
  }
  return { permissions, goals };
}
