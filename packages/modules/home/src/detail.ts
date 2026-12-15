import { getRequestDetail, type ScopedSession } from '@solarhr/core';
import { dateIn, orgDay } from './context';
import { requestFacts, type FactsAnswer } from './facts';

/*
 * One request for the inbox's sheet: what the engine knows (steps, trail, what the viewer may do)
 * with every instant turned into the organisation's date, and the facts the module can give the
 * approver. The request's own facts (which can hold amounts) never leave: only what is listed here.
 */

export interface RequestDetailView {
  request: {
    id: string;
    entityType: string;
    entityId: string;
    title: string;
    status: string;
    makerName: string | null;
    submittedOn: string;
  };
  steps: {
    id: string;
    round: number;
    status: string;
    name: string;
    completedOn: string | null;
  }[];
  assignments: { requestStepId: string; approverName: string | null }[];
  trail: {
    seq: string;
    action: string;
    actorName: string | null;
    onBehalfOfName: string | null;
    comment: string | null;
    occurredOn: string;
    /** Staff closed the request by hand (`withdrawRequestAsSystem`). */
    closedByHr: boolean;
  }[];
  can: { decide: boolean; onBehalfOf: string[]; withdraw: boolean; resubmit: boolean };
  /** Nobody but people a separate-user rule rules out (maker, subject, …) could take the waiting step. */
  noOtherApprover: boolean;
  facts: FactsAnswer;
}

export async function requestDetailView(
  s: ScopedSession,
  id: string,
  options: { now?: Date } = {},
): Promise<RequestDetailView> {
  const day = await orgDay(s, options.now);
  const detail = await getRequestDetail(s, id, day.now);
  const on = (at: Date | string) => dateIn(day.timeZone, new Date(at));
  const { request } = detail;
  return {
    request: {
      id: request.id,
      entityType: request.entityType,
      entityId: request.entityId,
      title: request.title,
      status: request.status,
      makerName: request.makerName,
      submittedOn: on(request.submittedAt),
    },
    steps: detail.steps.map((step) => ({
      id: step.id,
      round: step.round,
      status: step.status,
      name: step.name,
      completedOn: step.completedAt ? on(step.completedAt) : null,
    })),
    assignments: detail.assignments.map((a) => ({
      requestStepId: a.requestStepId,
      approverName: a.approverName,
    })),
    trail: detail.trail.map((item) => ({
      seq: item.seq,
      action: item.action,
      actorName: item.actorName,
      onBehalfOfName: item.onBehalfOfName,
      comment: item.comment,
      occurredOn: on(item.occurredAt),
      closedByHr: (item.metadata as { closedBy?: string } | null)?.closedBy === 'hr',
    })),
    can: detail.can,
    noOtherApprover: detail.noOtherApprover,
    facts: await requestFacts(s, request, { today: day.today, timeZone: day.timeZone }),
  };
}
