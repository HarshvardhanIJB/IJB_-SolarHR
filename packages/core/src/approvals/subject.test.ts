import { describe, expect, it } from 'vitest';
import type { ScopedSession } from '../access/scope';
import { ValidationError } from '../errors';
import { submitForApproval } from './engine';
import { defineApprovalEntity } from './registry';

/*
 * An entity that declares its requests are about a person cannot create one without saying who:
 * the engine refuses before touching the database, so a module that forgets the subject fails its
 * own tests the first time it submits.
 */

defineApprovalEntity({ entityType: 'test.subject_person', subject: 'person' });
defineApprovalEntity({ entityType: 'test.subject_optional', subject: 'optional' });

/** No database: the refusal comes before any query, so any other access would throw. */
const session = new Proxy({} as ScopedSession, {
  get: () => {
    throw new Error('the database was touched');
  },
});

async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => error,
  );
}

describe('the subject declaration', () => {
  it('refuses a request about a person that names no subject', async () => {
    for (const facts of [undefined, {}, { subjectId: '' }, { subjectId: 7 }]) {
      const error = await errorOf(
        submitForApproval(session, {
          entityType: 'test.subject_person',
          entityId: '00000000-0000-4000-8000-000000000001',
          makerId: '00000000-0000-4000-8000-000000000002',
          title: 'Leave',
          ...(facts ? { facts: facts as never } : {}),
        }),
      );
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).code).toBe('errors.approvals.subjectRequired');
    }
  });

  it('lets an optional-subject request through to the database without one', async () => {
    const error = await errorOf(
      submitForApproval(session, {
        entityType: 'test.subject_optional',
        entityId: '00000000-0000-4000-8000-000000000001',
        makerId: '00000000-0000-4000-8000-000000000002',
        title: 'Change position',
        facts: {},
      }),
    );
    expect((error as Error).message).toBe('the database was touched');
  });
});
