import { describe, expect, it } from 'vitest';
import {
  guardRelease,
  isReleaseConstraint,
  isReleaseOnceConstraint,
  isRunPersonConstraint,
  paidReleases,
  paysRelease,
  RELEASE_INCLUDED_CONSTRAINT,
  RELEASE_ONCE_INDEX,
  RUN_PERSON_UNIQUE,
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

  it('counts the same rows one at a time', () => {
    expect(paysRelease({ state: 'included', releasesRowId: 'a' })).toBe(true);
    expect(paysRelease({ state: 'held', releasesRowId: 'a' })).toBe(false);
    expect(paysRelease({ state: 'included', releasesRowId: null })).toBe(false);
  });
});

/* Payroll release races, items 1 and 2: the unique keys met by a race become refusals by name. */
describe('unique keys met by a race', () => {
  const unique = (constraint: string) =>
    new Error('Failed query', {
      cause: Object.assign(new Error('duplicate key value violates unique constraint'), {
        code: '23505',
        constraint,
      }),
    });

  it('knows each key by its name, and only with the unique SQLSTATE', () => {
    expect(isReleaseOnceConstraint(unique(RELEASE_ONCE_INDEX))).toBe(true);
    expect(isRunPersonConstraint(unique(RUN_PERSON_UNIQUE))).toBe(true);
    expect(isReleaseOnceConstraint(unique(RUN_PERSON_UNIQUE))).toBe(false);
    expect(isRunPersonConstraint(unique('payroll_runs_one_regular_uq'))).toBe(false);
    expect(
      isRunPersonConstraint(
        Object.assign(new Error('x'), { code: '23514', constraint: RUN_PERSON_UNIQUE }),
      ),
    ).toBe(false);
  });

  it('says to reload and try again, never shows the database error', async () => {
    await expect(
      guardRelease(() => Promise.reject(unique(RELEASE_ONCE_INDEX))),
    ).rejects.toMatchObject({ code: 'errors.payrollRun.holdAlreadyChosen' });
    await expect(
      guardRelease(() => Promise.reject(unique(RUN_PERSON_UNIQUE))),
    ).rejects.toMatchObject({ code: 'errors.payrollRun.peopleChanged' });
    const other = unique('payroll_runs_one_regular_uq');
    await expect(guardRelease(() => Promise.reject(other))).rejects.toBe(other);
  });
});
