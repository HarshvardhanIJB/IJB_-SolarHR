/*
 * Who may read other people's scorecards. The rule is blind-until-submitted: someone who still
 * owes a scorecard on an application sees nobody else's feedback on it, whatever else they may
 * read. Pure, so the rule is tested on its own and the service only supplies the facts.
 */

export interface ViewerFacts {
  /** Holds `recruitment.scorecard.read` for this application (HR, hiring manager). */
  canReadAll: boolean;
  /** Interviews of the application on whose panel the viewer sits. */
  seats: ReadonlySet<string>;
  /** Of those, the ones for which the viewer has not yet submitted their scorecard. */
  pending: ReadonlySet<string>;
}

export function canSeeOthers(viewer: ViewerFacts, interviewId: string): boolean {
  if (viewer.pending.size > 0) return false;
  if (viewer.canReadAll) return true;
  return viewer.seats.has(interviewId);
}

/** Whether the viewer may open the feedback of this application at all. */
export const canOpenFeedback = (viewer: ViewerFacts): boolean =>
  viewer.canReadAll || viewer.seats.size > 0;
