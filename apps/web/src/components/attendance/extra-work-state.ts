/** What to say of a request for extra work. "Approved" is said only of one the work can rest on. */
export function extraWorkState(request: {
  status: string;
  waitingFor: 'manager' | 'hr' | null;
  counts: boolean;
}): 'approvedNotCounting' | 'waitingHr' | 'status' {
  if (request.status === 'approved' && !request.counts) return 'approvedNotCounting';
  if (request.waitingFor === 'hr') return 'waitingHr';
  return 'status';
}
