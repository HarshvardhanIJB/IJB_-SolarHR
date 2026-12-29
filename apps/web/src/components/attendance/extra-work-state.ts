/** What to say of a request for extra work. "Approved" is said only of one the work can rest on. */
export function extraWorkState(request: {
  status: string;
  waitingFor: 'manager' | 'hr' | null;
  counts: boolean;
  askedBy?: string;
  consentAt?: Date | string | null;
}): 'approvedNotCounting' | 'waitingHr' | 'lapsed' | 'status' {
  // A manager's proposal withdrawn without the worker ever answering: its month closed.
  if (request.status === 'withdrawn' && request.askedBy === 'manager' && !request.consentAt)
    return 'lapsed';
  if (request.status === 'approved' && !request.counts) return 'approvedNotCounting';
  if (request.waitingFor === 'hr') return 'waitingHr';
  return 'status';
}
