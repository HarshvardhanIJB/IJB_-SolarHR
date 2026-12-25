/*
 * A request sent back and then resubmitted is pending again in the approval engine, which tells the
 * record's module nothing: its own status still says sent back. Every decision that follows brings
 * the record back to pending first, so approve, reject and send back all work on it.
 */
export async function reopen<R extends { status: string }>(
  row: R,
  setPending: () => Promise<unknown>,
): Promise<R> {
  if (row.status !== 'sent_back') return row;
  await setPending();
  return { ...row, status: 'pending' };
}
