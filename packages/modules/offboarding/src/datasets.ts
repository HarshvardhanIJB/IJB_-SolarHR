import { registerDataset, type DataRow } from '@solarhr/module-reports/datasets';
import { offboardingPermissions as p } from './permissions';
import { listExits } from './read';

/*
 * Exits as a report builder dataset (WP-61a): the exit list's own rows, so a reader sees the cases
 * that list shows them and no more. No amount and no written reason is a column.
 */

const words = (value: string) => {
  const spaced = value.replace(/_/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

registerDataset({
  id: 'exits',
  title: 'Exits',
  note: 'One row for each exit case you may see, open and past.',
  group: 'attrition',
  anyOf: [p['offboarding.case.read'], p['offboarding.resignation.review']],
  fields: [
    { key: 'name', label: 'Name', type: 'text' },
    { key: 'title', label: 'Job title', type: 'text' },
    { key: 'department', label: 'Department', type: 'choice' },
    { key: 'reason', label: 'How they are leaving', type: 'choice' },
    { key: 'stage', label: 'Stage', type: 'choice' },
    { key: 'lastDay', label: 'Last day', type: 'date' },
    { key: 'settlement', label: 'Settlement', type: 'choice', initial: false },
  ],
  load: async ({ s }) => {
    const { rows: found } = await listExits(s, { show: 'all' });
    const rows: DataRow[] = found.map((x) => ({
      name: x.personName,
      title: x.title,
      department: x.department,
      reason: x.reason ? words(x.reason) : null,
      stage: words(x.stage),
      lastDay: x.lastDay,
      settlement: x.settlement ? words(x.settlement.status) : null,
    }));
    return { rows };
  },
});
