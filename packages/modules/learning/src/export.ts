import { type ScopedSession } from '@solarhr/core';
import { exportToBuffer, type ImportSpec } from '@solarhr/core/excel';
import { audit, orgToday, requirePermission } from './context';
import { AUDIT } from './constants';
import { tracking, type TrackingInput } from './assignments';
import { learningPermissions as p } from './permissions';

const STATE_WORDS = {
  assigned: 'Assigned',
  due: 'Due soon',
  done: 'Done',
  overdue: 'Overdue',
  cancelled: 'Cancelled',
} as const;

/** The tracking list as a workbook: exactly the rows the screen shows. */
export async function trackingWorkbook(
  s: ScopedSession,
  input: TrackingInput,
): Promise<{ fileName: string; base64: string; rows: number }> {
  requirePermission(s, p['learning.record.read']);
  const view = await tracking(s, input);
  const spec: ImportSpec = {
    key: 'learning.tracking',
    version: 1,
    title: 'Training tracking',
    columns: [
      { key: 'person', header: 'Person', type: 'text', example: 'Asha Demo' },
      { key: 'department', header: 'Department', type: 'text', example: 'Projects' },
      { key: 'training', header: 'Training', type: 'text', example: 'Working at height' },
      { key: 'state', header: 'Status', type: 'text', example: 'Overdue' },
      { key: 'due', header: 'Due on', type: 'date', example: '2027-01-31' },
      { key: 'done', header: 'Completed on', type: 'date', example: '2027-01-15' },
    ],
    permissions: { import: p['learning.record.read'], export: p['learning.record.read'] },
    commit: async () => undefined,
    exportRows: async () =>
      view.rows.map((r) => ({
        person: r.personName,
        department: r.department,
        training: r.trainingName,
        state: STATE_WORDS[r.state],
        due: r.dueOn,
        done: r.completedOn ?? undefined,
      })),
  };
  const { bytes, rows } = await exportToBuffer(spec, { s, now: new Date() }, { reveal: false });
  await audit(s, 'export', AUDIT.assignment, s.actor.orgId, { rows, view: input.view });
  return {
    fileName: `training-${input.view}-${await orgToday(s)}.xlsx`,
    base64: bytes.toString('base64'),
    rows,
  };
}
