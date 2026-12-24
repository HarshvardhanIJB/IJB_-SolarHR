import { and, eq, inArray } from '@solarhr/db/orm';
import {
  departments,
  timesheetFillers,
  timesheetProjects,
  timesheetProjectTasks,
  type Database,
} from '@solarhr/db';
import { createReferenceContext } from '@solarhr/core';
import { DEMO_FILLER_DEPARTMENTS, DEMO_PROJECT_DETAILS } from './demo-data';
import { applyTimesheetsReference } from './reference';
import { registerTimesheetsModule } from './register';

/*
 * Demo data for the invented organisation: the reference data (./reference.ts), then the
 * departments that fill timesheets and the details and tasks of the demo projects the expense seed
 * made. Idempotent.
 */

export async function seedTimesheets(
  db: Database,
  orgId: string,
  options: { demoData?: boolean } = {},
): Promise<{ permissions: number; fillers: number }> {
  registerTimesheetsModule();
  const { ctx } = await createReferenceContext(db, orgId, 'timesheets', { mode: 'demo' });
  const permissions = await applyTimesheetsReference(ctx);

  let fillers = 0;
  if (options.demoData !== false) {
    const rows = await db
      .select({ id: departments.id })
      .from(departments)
      .where(
        and(eq(departments.orgId, orgId), inArray(departments.code, [...DEMO_FILLER_DEPARTMENTS])),
      );
    if (rows.length > 0) {
      const inserted = await db
        .insert(timesheetFillers)
        .values(rows.map((d) => ({ orgId, kind: 'department', targetId: d.id })))
        .onConflictDoNothing()
        .returning({ id: timesheetFillers.id });
      fillers = inserted.length;
    }
    for (const project of DEMO_PROJECT_DETAILS) {
      await db
        .insert(timesheetProjects)
        .values({
          orgId,
          projectCode: project.code,
          clientName: project.clientName,
          siteName: project.siteName,
        })
        .onConflictDoNothing();
      await db
        .insert(timesheetProjectTasks)
        .values(project.tasks.map((name) => ({ orgId, projectCode: project.code, name })))
        .onConflictDoNothing();
    }
  }
  return { permissions, fillers };
}
