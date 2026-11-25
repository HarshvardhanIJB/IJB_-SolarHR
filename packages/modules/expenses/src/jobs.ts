import type { Database } from '@solarhr/db';
import { and, eq } from '@solarhr/db/orm';
import { expenseVouchers } from '@solarhr/db';
import type { DocumentDeps } from '@solarhr/core/documents';
import type { PdfRenderer } from '@solarhr/core/templates';
import { renderQueuedVouchers } from './voucher';

export const VOUCHER_QUEUE = 'expenses.voucher-render';

/** The worker's sweep: makes every queued voucher of every organisation that has one waiting. */
export async function runVoucherSweep(
  db: Database,
  deps: DocumentDeps & { renderer: PdfRenderer },
): Promise<{ rendered: number; failed: number }> {
  const orgs = await db
    .selectDistinct({ orgId: expenseVouchers.orgId })
    .from(expenseVouchers)
    .where(and(eq(expenseVouchers.state, 'queued')));
  let rendered = 0;
  let failed = 0;
  for (const { orgId } of orgs) {
    const r = await renderQueuedVouchers(db, orgId, deps);
    rendered += r.rendered;
    failed += r.failed;
  }
  return { rendered, failed };
}
