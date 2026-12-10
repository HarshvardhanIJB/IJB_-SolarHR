import { defaultCandidateStatus, stageKinds } from '@solarhr/module-recruitment/client';
import { describe, expect, it } from 'vitest';
import { candidateStatusForm, isFirstStageSet, referencesOrganisation } from './settings-forms';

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
});
