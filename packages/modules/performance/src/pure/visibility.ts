/*
 * Who sees what of a review. The one table the server applies to every read of a review; each cell
 * has a test (`visibility.test.ts`) and the database tests prove the services use it.
 *
 * Relations of a viewer to the person reviewed (a viewer may hold several):
 *   subject  the person themself
 *   line     their manager on the cut-off date, or anyone above them in the reporting line now
 *            (a new manager reads what the old one wrote)
 *   hr       holds the review or calibration read permission with the person in its scope
 *   peer     an approved peer (sees only what they wrote themself)
 */
export type Relation = 'subject' | 'line' | 'hr' | 'peer';

export interface ReviewFacts {
  /** HR released the cycle's results (the review's release time is set). */
  released: boolean;
  /** The template says the person is told which peer wrote what. */
  peersNamed: boolean;
}

export interface Visible {
  selfInput: boolean;
  managerInput: boolean;
  managerRating: boolean;
  finalRating: boolean;
  calibration: boolean;
  peerInputs: boolean;
  peerNames: boolean;
  /** Whether the viewer may read the review at all. */
  any: boolean;
}

const NOTHING: Visible = {
  selfInput: false,
  managerInput: false,
  managerRating: false,
  finalRating: false,
  calibration: false,
  peerInputs: false,
  peerNames: false,
  any: false,
};

/**
 * Whether the person may read the peers' answers once the cycle is released. A named template is
 * always open. An anonymous one is open only when at least `min` peers answered: with fewer, an
 * answer would point at one colleague. Zero answers show nothing either way (and say nothing of it).
 */
export function peerAnswersOpenToPerson(answered: number, min: number, named: boolean): boolean {
  return named ? answered > 0 : answered >= min;
}

export function visibleTo(relations: readonly Relation[], facts: ReviewFacts): Visible {
  const out: Visible = { ...NOTHING };
  for (const relation of relations) {
    switch (relation) {
      case 'subject':
        out.any = true;
        out.selfInput = true;
        if (facts.released) {
          out.managerInput = true;
          // One rating is the person's result: the final one. The manager's own, before calibration, is not shown.
          out.finalRating = true;
          out.peerInputs = true;
          if (facts.peersNamed) out.peerNames = true;
        }
        break;
      case 'line':
      case 'hr':
        out.any = true;
        out.selfInput = true;
        out.managerInput = true;
        out.managerRating = true;
        out.finalRating = true;
        out.calibration = true;
        out.peerInputs = true;
        out.peerNames = true;
        break;
      case 'peer':
        // A peer is let into the form for the person, never into the review.
        break;
    }
  }
  return out;
}
