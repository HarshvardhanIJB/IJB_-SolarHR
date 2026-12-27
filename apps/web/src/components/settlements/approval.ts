/*
 * What approving a settlement sends, and the words that say it. Days found absent since the exit
 * was approved are recovered by approving (the other button waives them), so wherever the page
 * approves from, a button or a dialog, it takes both from here.
 */

export function approvalOf(view: {
  id: string;
  noticeExtra: { days: number; decision: string | null };
}) {
  const recover = view.noticeExtra.days > 0 && view.noticeExtra.decision !== 'waive';
  return recover
    ? {
        recover,
        input: { id: view.id, recoverNoticeDays: view.noticeExtra.days },
        label: 'approveRecover' as const,
        values: { days: view.noticeExtra.days },
      }
    : { recover, input: { id: view.id }, label: 'approve' as const, values: { days: 0 } };
}
