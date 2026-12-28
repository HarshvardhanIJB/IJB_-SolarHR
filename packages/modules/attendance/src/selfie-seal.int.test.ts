import { describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { documentTypes, referenceLedger } from '@solarhr/db';
import { systemActor, withScope } from '@solarhr/core';
import { databaseTestGate, createSeededTestDatabase } from '@solarhr/core/testing';
import { upsertDocumentType } from '@solarhr/core/documents';
import { SELFIE_CONSENT_PURPOSE, SELFIE_DOCUMENT_TYPE, SELFIE_SEALED } from './constants';
import { seedAttendanceForTest } from './testing';

/*
 * A company set up before punch selfies were sealed gets the change once, from the next release's
 * reference data; a read permission it chose itself is left alone.
 */

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('the selfie type of a company set up before (database)', () => {
  it.each([
    ['attendance.selfie.view', SELFIE_SEALED],
    ['documents.sensitive.read', 'documents.sensitive.read'],
  ])(
    'with read permission %s ends with %s',
    async (before, after) => {
      const t = await createSeededTestDatabase();
      try {
        await withScope(t.client.db, systemActor(t.orgId), async (s) => {
          await upsertDocumentType(s, {
            key: SELFIE_DOCUMENT_TYPE,
            name: 'Punch selfie',
            allowedMediaTypes: ['image/jpeg', 'image/png'],
            maxSizeBytes: 2 * 1024 * 1024,
            sensitive: true,
            readPermission: before,
            consentRequired: true,
            consentPurpose: SELFIE_CONSENT_PURPOSE,
            consentTextVersion: 'v1',
          });
        });
        await seedAttendanceForTest(t);
        const [type] = await t.client.db
          .select()
          .from(documentTypes)
          .where(
            and(eq(documentTypes.orgId, t.orgId), eq(documentTypes.key, SELFIE_DOCUMENT_TYPE)),
          );
        // Nothing else about the type changes.
        expect(type).toMatchObject({
          readPermission: after,
          sensitive: true,
          consentRequired: true,
          consentTextVersion: 'v1',
          maxSizeBytes: 2 * 1024 * 1024,
        });
        const keys = await t.client.db
          .select({ key: referenceLedger.key })
          .from(referenceLedger)
          .where(eq(referenceLedger.orgId, t.orgId));
        expect(keys.map((row) => row.key)).toContain('attendance:change:0001-seal-punch-selfies');
      } finally {
        await t.drop();
      }
    },
    240_000,
  );
});
