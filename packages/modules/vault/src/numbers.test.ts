import { describe, expect, it } from 'vitest';
import { holdsNumbers } from './numbers';

describe('which files a masked export may carry', () => {
  it('lets through only kinds known to hold no number in full', () => {
    expect(holdsNumbers('hr_letter', false, false)).toBe(false);
    expect(holdsNumbers('identity_proof', false, false)).toBe(true);
    // Whatever an employee attaches: a medical paper, a copy of an identity card.
    expect(holdsNumbers('leave_supporting_document', false, false)).toBe(true);
    expect(holdsNumbers('something_new', false, false)).toBe(true);
  });

  it('treats a printed kit page as masked and a scan of one as filled by hand', () => {
    expect(holdsNumbers('onboarding_form', true, false)).toBe(false);
    expect(holdsNumbers('onboarding_signed_form', true, true)).toBe(true);
    expect(holdsNumbers('onboarding_identity_form', true, false)).toBe(true);
  });
});
