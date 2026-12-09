/** What of an approval's detail says who is waiting to decide it. */
export interface WaitingDetail {
  request: { status: string; round: number };
  steps: { id: string; round: number; status: string }[];
  assignments: { requestStepId: string; status: string }[];
}

/**
 * Whether a waiting request has nobody to decide it. The engine's own `noOtherApprover` is set only
 * when the subject rule emptied the step; someone asking about their own record is already left out
 * as the maker, so for them the step is simply unassigned.
 */
export function nobodyAssigned({ request, steps, assignments }: WaitingDetail): boolean {
  const step = steps.find((x) => x.round === request.round && x.status === 'active');
  return (
    request.status === 'pending' &&
    !!step &&
    !assignments.some((a) => a.requestStepId === step.id && a.status === 'pending')
  );
}
