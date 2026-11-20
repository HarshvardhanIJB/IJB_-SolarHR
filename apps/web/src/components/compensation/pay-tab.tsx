'use client';

import { PayPanel } from './pay-panel';

/** The "Pay" tab of the employee record: renders the pay panel of the person's employment. */
export function PayTab({ employmentId, personName }: { employmentId: string; personName: string }) {
  return <PayPanel employmentId={employmentId} personName={personName} />;
}
