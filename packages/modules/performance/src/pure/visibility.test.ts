import { describe, expect, it } from 'vitest';
import { peerAnswersOpenToPerson, visibleTo, type Relation } from './visibility';

const before = { released: false, peersNamed: false };
const after = { released: true, peersNamed: false };
const named = { released: true, peersNamed: true };

const v = (relations: Relation[], facts = before) => visibleTo(relations, facts);

describe('what each relation sees of a review', () => {
  it('the person sees their own self review at any time and nothing of the manager before release', () => {
    const seen = v(['subject']);
    expect(seen.any).toBe(true);
    expect(seen.selfInput).toBe(true);
    expect(seen.managerInput).toBe(false);
    expect(seen.managerRating).toBe(false);
    expect(seen.finalRating).toBe(false);
    expect(seen.calibration).toBe(false);
    expect(seen.peerInputs).toBe(false);
    expect(seen.peerNames).toBe(false);
  });

  it('after release the person sees the manager’s words, the final rating and the peers, never calibration', () => {
    const seen = v(['subject'], after);
    expect(seen.managerInput && seen.finalRating && seen.peerInputs).toBe(true);
    // One rating is the person's result: the manager's own, before calibration, is not shown.
    expect(seen.managerRating).toBe(false);
    expect(seen.calibration).toBe(false);
    expect(seen.peerNames).toBe(false);
  });

  it('peers are named to the person only when the template says so, and only after release', () => {
    expect(v(['subject'], named).peerNames).toBe(true);
    expect(v(['subject'], { released: false, peersNamed: true }).peerNames).toBe(false);
  });

  it('the line and HR read everything, before release too', () => {
    for (const relation of ['line', 'hr'] as const) {
      const seen = v([relation]);
      expect(seen).toEqual({
        selfInput: true,
        managerInput: true,
        managerRating: true,
        finalRating: true,
        calibration: true,
        peerInputs: true,
        peerNames: true,
        any: true,
      });
    }
  });

  it('a peer, or nobody, reads nothing of the review', () => {
    for (const relations of [['peer'], []] as Relation[][]) {
      const seen = v(relations, named);
      expect(Object.values(seen).some(Boolean)).toBe(false);
    }
  });

  it('several relations add up (a manager who is also the person’s HR contact)', () => {
    const seen = v(['subject', 'line']);
    expect(seen.calibration).toBe(true);
    expect(seen.managerRating).toBe(true);
  });
});

describe('anonymous peer answers', () => {
  it('open to the person only when enough peers answered', () => {
    expect(peerAnswersOpenToPerson(1, 3, false)).toBe(false);
    expect(peerAnswersOpenToPerson(2, 3, false)).toBe(false);
    expect(peerAnswersOpenToPerson(3, 3, false)).toBe(true);
    expect(peerAnswersOpenToPerson(5, 3, false)).toBe(true);
  });

  it('a named template is open with any answer, and nothing answered shows nothing', () => {
    expect(peerAnswersOpenToPerson(1, 3, true)).toBe(true);
    expect(peerAnswersOpenToPerson(0, 3, true)).toBe(false);
    expect(peerAnswersOpenToPerson(0, 3, false)).toBe(false);
  });
});
