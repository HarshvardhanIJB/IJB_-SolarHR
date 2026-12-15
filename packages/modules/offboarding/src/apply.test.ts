import { describe, expect, it } from 'vitest';
import { ConflictError } from '@solarhr/core';
import { translateRefusal } from './apply';

/* What org and settlements refuse, said as offboarding's own (review of WP-54). */

const said = (error: unknown) => {
  try {
    translateRefusal(error);
  } catch (thrown) {
    return (thrown as { code?: string }).code ?? (thrown as Error).message;
  }
};

describe('a refusal of another module', () => {
  it.each([
    ['errors.org.seatTaken', 'errors.offboarding.seatTaken'],
    ['errors.org.seatHeld', 'errors.offboarding.seatTaken'],
    ['errors.org.positionClosed', 'errors.offboarding.positionClosed'],
    ['errors.org.endChanged', 'errors.offboarding.endChanged'],
    ['errors.org.alreadyEnded', 'errors.offboarding.endedEarlier'],
    ['errors.org.badDate', 'errors.offboarding.beforeSeat'],
    ['errors.settlements.notDraft', 'errors.offboarding.settlementMoved'],
  ])('%s is said as %s', (theirs, ours) => {
    expect(said(new ConflictError(theirs))).toBe(ours);
  });

  it('turns the database’s refusal of an overlapping seat into words', () => {
    expect(said(Object.assign(new Error('insert failed'), { cause: { code: '23P01' } }))).toBe(
      'errors.offboarding.seatTaken',
    );
  });

  it('passes anything else on unchanged', () => {
    expect(said(new Error('the disk is full'))).toBe('the disk is full');
    expect(said(new ConflictError('errors.org.other'))).toBe('errors.org.other');
  });
});
