import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from '@solarhr/db/orm';
import { backupDocumentObjects, backupRuns, caseAttachments } from '@solarhr/db';
import {
  getFieldCipher,
  systemActor,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import { createSeededTestDatabase, databaseTestGate } from '@solarhr/core/testing';
import { setObjectStore } from '@solarhr/core/storage';
import {
  backupConfigFrom,
  backupStatus,
  runBackup,
  runRestoreTest,
  sha256,
} from '@solarhr/module-backup';
import { backupContextFor, pgToolsAvailable } from '@solarhr/module-backup/testing';
import { addAttachment, attachmentLink, raiseMatter } from './confidential';
import { ATTACHMENT_PREFIX } from './constants';
import { addLogin, seatMember, seedHelpdeskForTest } from './testing';

/*
 * A confidential attachment is an object in the bucket outside the document store. A backup lists it
 * through the helpdesk's registered source, copies it to the second bucket, and a restore test passes
 * with its row in the dump. And nothing the backup keeps or shows points at the matter, a party or
 * the file's name.
 */

const gate = await databaseTestGate();
const tools = gate.available ? await pgToolsAvailable() : false;

describe.skipIf(!gate.available || !tools)(
  'confidential attachments in a backup (database)',
  () => {
    let t: Awaited<ReturnType<typeof createSeededTestDatabase>>;
    let asha: Actor;
    let chair: Actor;
    let admin: Actor;
    const FILE = 'quarterly-roster-complaint.txt';
    const BYTES = Buffer.from('The words of a file kept inside a matter.');
    const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
      withScope(t.client.db, actor, work);
    let ctx: Awaited<ReturnType<typeof backupContextFor>>;
    let key = '';
    let matterId = '';
    let attachmentId = '';

    beforeAll(async () => {
      t = await createSeededTestDatabase();
      await seedHelpdeskForTest(t);
      ctx = await backupContextFor(t);
      // The files of matters go where the backup looks for them.
      setObjectStore(ctx.primaryStore);
      admin = await t.actor('admin');
      const hr = await t.actor('hradmin');
      asha = await addLogin(t, { name: 'Asha Demo-Backup', roleKey: 'employee' });
      chair = await addLogin(t, { name: 'Chair Demo-Backup', roleKey: 'employee' });
      await seatMember(t, {
        kind: 'grievance',
        userId: chair.userId!,
        role: 'presiding',
        proposedBy: admin.userId!,
        decidedBy: hr.userId!,
      });
      const raised = await as(asha, (s) =>
        raiseMatter(s, {
          kind: 'grievance',
          words: 'A matter that will carry a file.',
          respondents: [],
          named: [],
          aboutManager: false,
        }),
      );
      matterId = raised.id;
      attachmentId = await as(asha, (s) =>
        addAttachment(s, { matterId, fileName: FILE, bytes: BYTES }),
      );
      const [row] = await t.client.db
        .select({ key: caseAttachments.storageKey })
        .from(caseAttachments)
        .where(eq(caseAttachments.id, attachmentId));
      key = row!.key;
    }, 300_000);

    afterAll(async () => {
      setObjectStore(undefined);
      await t?.drop();
    });

    it('is listed, copied to the second bucket and checked, and the restore test passes with its row in the dump', async () => {
      expect(key.startsWith(ATTACHMENT_PREFIX)).toBe(true);
      const made = await runBackup(ctx);
      expect(made.status, made.error ?? '').toBe('ok');

      const [tracked] = await t.client.db
        .select()
        .from(backupDocumentObjects)
        .where(eq(backupDocumentObjects.storageKey, key));
      expect(tracked).toMatchObject({
        sizeBytes: BYTES.length,
        sha256: sha256(BYTES),
        problem: null,
        purgedAt: null,
      });
      expect(tracked?.copiedAt).not.toBeNull();
      expect((await ctx.secondStore.get(key))?.equals(BYTES)).toBe(true);

      const [run] = await t.client.db
        .select()
        .from(backupRuns)
        .where(eq(backupRuns.id, made.runId));
      const manifest = run!.manifest as {
        tables: Record<string, number>;
        documents: { objects: number; missing: number; copiedToSecond: number };
      };
      expect(manifest.tables['case_attachments']).toBe(1);
      expect(manifest.documents.objects).toBeGreaterThanOrEqual(1);
      expect(manifest.documents.missing).toBe(0);
      expect(manifest.documents.copiedToSecond).toBe(manifest.documents.objects);

      const tested = await runRestoreTest({ ...ctx, cipher: getFieldCipher() });
      expect(tested.error, JSON.stringify(tested.checks)).toBeNull();
      expect(tested.status).toBe('ok');
    });

    it('brings the file back from the second bucket when the first one is lost', async () => {
      await ctx.primaryStore.delete(key);
      expect(await ctx.primaryStore.head(key)).toBeNull();
      // The backup notices the loss (and says so by count only) ...
      const lost = await runBackup(ctx);
      expect(lost.status, lost.error ?? '').toBe('ok');
      const [tracked] = await t.client.db
        .select()
        .from(backupDocumentObjects)
        .where(eq(backupDocumentObjects.storageKey, key));
      expect(tracked?.problem).not.toBeNull();
      // ... and the second bucket still holds the bytes, which put back, are read through the matter again.
      const copy = await ctx.secondStore.get(key);
      expect(copy?.equals(BYTES)).toBe(true);
      await ctx.primaryStore.put(key, copy!, { contentType: 'text/plain' });
      const link = await as(chair, (s) => attachmentLink(s, attachmentId));
      expect(link.fileName).toBe(FILE);
      expect((await ctx.primaryStore.get(key))?.equals(BYTES)).toBe(true);
    });

    it('opens no way to read it: the list answers the backup alone, and what the backup shows is counts', async () => {
      const list = (actor: Actor) =>
        as(actor, (s) => s.tx.execute(sql`select * from conf_backup_objects()`)).then(
          (r) => r.rows.length,
        );
      // Nobody signed in gets the list: not the administrator, not the committee, not the complainant.
      expect(await list(admin)).toBe(0);
      expect(await list(chair)).toBe(0);
      expect(await list(asha)).toBe(0);
      // The backup's own system session, for its own organisation only.
      expect(await list(systemActor(t.orgId))).toBe(1);
      expect(await list(systemActor('00000000-0000-4000-8000-0000000000aa'))).toBe(0);

      // What the administrator's backup screen shows: counts and a total size, nothing named.
      const config = backupConfigFrom({
        DEMO_MODE: false,
        BACKUP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      } as never);
      const status = await as(admin, (s) => backupStatus(s, config, new Date()));
      const shown = JSON.stringify(status);
      for (const secret of [key, ATTACHMENT_PREFIX, FILE, matterId, attachmentId]) {
        expect(shown).not.toContain(secret);
      }
      expect(status.documents.objects).toBeGreaterThanOrEqual(1);

      // The manifest next to each dump holds table row counts and totals, never a key or a name.
      const runs = await t.client.db.select({ manifest: backupRuns.manifest }).from(backupRuns);
      for (const run of runs) {
        const text = JSON.stringify(run.manifest);
        for (const secret of [key, ATTACHMENT_PREFIX, FILE, matterId]) {
          expect(text).not.toContain(secret);
        }
      }
    });
  },
);
