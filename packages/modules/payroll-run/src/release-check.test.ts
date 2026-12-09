import { describe, expect, it } from 'vitest';
import {
  guardRelease,
  isReleaseConstraint,
  paidReleases,
  RELEASE_INCLUDED_CONSTRAINT,
} from './release-check';

/* WP-37 review 8: a release is paid only on an included row; the constraint never reaches a user raw. */
describe('release on an included row', () => {
  const constraintError = Object.assign(new Error('new row violates check constraint'), {
    code: '23514',
    constraint: RELEASE_INCLUDED_CONSTRAINT,
  });

  it('knows its own constraint, also wrapped by the query builder', () => {
    expect(isReleaseConstraint(constraintError)).toBe(true);
    expect(isReleaseConstraint(new Error('Failed query', { cause: constraintError }))).toBe(true);
    expect(
      isReleaseConstraint(Object.assign(new Error('x'), { code: '23514', constraint: 'other_ck' })),
    ).toBe(false);
    expect(isReleaseConstraint(null)).toBe(false);
  });

  it('turns it into a refusal with a message and lets every other error through', async () => {
    await expect(
      guardRelease(() => Promise.reject(new Error('Failed query', { cause: constraintError }))),
    ).rejects.toMatchObject({ code: 'errors.payrollRun.releaseChanged' });
    const other = new Error('boom');
    await expect(guardRelease(() => Promise.reject(other))).rejects.toBe(other);
    await expect(guardRelease(() => Promise.resolve(3))).resolves.toBe(3);
  });

  it('counts a release only on a row the run pays', () => {
    expect(
      paidReleases([
        { state: 'included', releasesRowId: 'a' },
        { state: 'excluded', releasesRowId: 'b' },
        { state: 'held', releasesRowId: 'c' },
        { state: 'included', releasesRowId: null },
      ]),
    ).toEqual(['a']);
  });
});
