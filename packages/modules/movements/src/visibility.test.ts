import { describe, expect, it } from 'vitest';
import { redacted, type Visible } from './visibility';

const job = {
  positionCode: 'POS-1',
  title: 'Engineer',
  designation: null,
  department: 'Quality',
  grade: 'L5',
  entity: null,
  location: null,
  manager: 'Hidden Demo-Manager',
};
const sees = (names: string[]): Visible => ({
  positions: new Set(),
  people: new Set(),
  names: new Set(names),
});

describe('a manager’s name in a move', () => {
  it('is left out for a viewer who may not read that part of the organisation', () => {
    expect(redacted(job, sees(['Someone Else'])).manager).toBeNull();
    expect(redacted(job, sees(['Someone Else'])).title).toBe('Engineer');
  });

  it('stays for a viewer who may, and for one who reads everything', () => {
    expect(redacted(job, sees(['Hidden Demo-Manager'])).manager).toBe('Hidden Demo-Manager');
    expect(redacted(job, null).manager).toBe('Hidden Demo-Manager');
  });
});
