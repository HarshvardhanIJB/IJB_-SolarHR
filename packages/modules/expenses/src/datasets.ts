import { registerDataset, type DataRow } from '@solarhr/module-reports/datasets';
import { listClaims } from './claims';
import { expensePermissions as p } from './permissions';

/*
 * Expense claims as a report builder dataset (WP-61a): the module's own list under the viewer's
 * claim scope. Drafts are not claims yet and are not listed.
 */

const words = (value: string) => {
  const spaced = value.replace(/_/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

registerDataset({
  id: 'claims',
  title: 'Expense claims',
  note: 'One row for each claim sent in. Amounts not yet reached are empty.',
  group: 'pay',
  anyOf: [p['expenses.claim.read']],
  fields: [
    { key: 'serial', label: 'Claim number', type: 'text' },
    { key: 'name', label: 'Claimed by', type: 'text' },
    { key: 'kind', label: 'Kind', type: 'choice', initial: false },
    { key: 'purpose', label: 'Purpose', type: 'text' },
    { key: 'status', label: 'Status', type: 'choice' },
    { key: 'sent', label: 'Sent on', type: 'date' },
    { key: 'claimed', label: 'Claimed', type: 'money' },
    { key: 'verified', label: 'Verified', type: 'money', initial: false },
    { key: 'approved', label: 'Approved', type: 'money' },
    { key: 'paid', label: 'Paid', type: 'money' },
    { key: 'bills', label: 'Bills', type: 'integer', initial: false },
    { key: 'overLimit', label: 'Bills over limit', type: 'integer', initial: false },
  ],
  load: async ({ s, limit }) => {
    const found = await listClaims(s, { limit: limit + 1 });
    const rows: DataRow[] = found.slice(0, limit).map((c) => ({
      serial: c.serial,
      name: c.personName,
      kind: words(c.kind),
      purpose: c.purpose,
      status: words(c.status),
      sent: c.submittedOn,
      claimed: c.claimedPaise,
      verified: c.verifiedPaise,
      approved: c.approvedPaise,
      paid: c.paidPaise,
      bills: c.billCount,
      overLimit: c.overLimit,
    }));
    return { rows, truncated: found.length > limit };
  },
});
