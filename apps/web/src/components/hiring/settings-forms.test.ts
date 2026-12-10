import { defaultCandidateStatus, stageKinds } from '@solarhr/module-recruitment/client';
import { describe, expect, it } from 'vitest';
import {
  candidateStatusForm,
  isFirstStageSet,
  referencesAfterSave,
  referencesOrganisation,
  statusAfterSave,
} from './settings-forms';

/*
 * A settings form prefilled from the server must never show or save defaults in place of the
 * organisation's saved values when those have not loaded (still loading, or the request failed).
 */
describe('hiring settings forms before their values have loaded', () => {
  const saved = { ...defaultCandidateStatus, interview: 'shortlisted' } as const;

  it('candidate status: nothing to show or save until the saved labels are in', () => {
    expect(candidateStatusForm(undefined, {})).toBeNull();
    expect(candidateStatusForm(undefined, { offer: 'offer' })).toBeNull();
  });

  it('candidate status: the saved labels, with what the person changed on top', () => {
    const shown = candidateStatusForm(saved, { offer: 'interview' })!;
    expect(shown.interview).toBe('shortlisted');
    expect(shown.offer).toBe('interview');
    expect(Object.keys(shown).sort()).toEqual([...stageKinds].sort());
  });

  it('stage sets: a new set is the default only when the loaded list holds none', () => {
    expect(isFirstStageSet(undefined)).toBe(false);
    expect(isFirstStageSet({ templates: [] })).toBe(true);
    expect(isFirstStageSet({ templates: [{}] })).toBe(false);
  });

  it('references: no organisation count until the saved one is in', () => {
    expect(referencesOrganisation(undefined, null)).toBeNull();
    expect(referencesOrganisation({ organisation: 2 }, null)).toBe('2');
    expect(referencesOrganisation({ organisation: 2 }, '3')).toBe('3');
  });

  it('candidate status: a second edit made before the refetch keeps the first save', () => {
    const first = candidateStatusForm(saved, { offer: 'interviewing' })!;
    // The page puts what was written into the cache, then clears the edits.
    const cached = statusAfterSave(saved, first);
    const second = candidateStatusForm(cached, { hired: 'offer' })!;
    expect(second).toEqual({ ...first, hired: 'offer' });
    // Without the cache write the second save would revert the first.
    expect(candidateStatusForm(saved, { hired: 'offer' })!.offer).not.toBe('interviewing');
  });

  it('references: the saved count stays after a save until the refetch', () => {
    const before = { organisation: 2, openings: [] as unknown[] };
    const cached = referencesAfterSave(before, { openingId: null, referencesRequired: 4 });
    expect(referencesOrganisation(cached, null)).toBe('4');
    // A per-opening write or a clear leaves the organisation count alone.
    expect(referencesAfterSave(before, { openingId: 'x', referencesRequired: 1 })).toBe(before);
    expect(
      referencesAfterSave(before, { openingId: 'x', referencesRequired: 0, clear: true }),
    ).toBe(before);
  });
});
