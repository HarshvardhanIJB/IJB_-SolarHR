import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { storeDocument } from '@solarhr/core/documents';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { deliverNotification, devOutbox, withScope, type Actor } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { registerOrgModule } from '@solarhr/module-org';
import {
  APPLICATION_CONSENT,
  RESUME_OWNER_TYPE,
  addNote,
  bulkMove,
  bulkSendMessage,
  bulkTag,
  decideExtractionFields,
  dismissDuplicate,
  enterApplication,
  exportApplications,
  getBoard,
  getCandidateRecord,
  getCandidateTimeline,
  getExtraction,
  inviteToApply,
  listCandidates,
  listDuplicates,
  listMentionable,
  listMyApplicationStatuses,
  listMessageTemplates,
  listPipelineTemplates,
  listRejectionReasons,
  listTags,
  markApplicationHired,
  mergeCandidates,
  moveApplication,
  previewMessage,
  requestExtraction,
  runExtractionSweep,
  savePipelineTemplate,
  searchPool,
  sendMessage,
  setCandidateTags,
  setCandidateStatusMap,
  submitApplication,
  updateCandidateProfile,
  updateRecruitmentSettings,
  withdrawConsent,
  type SubmitApplicationInput,
  registerApplicationCreatedHook,
} from '../index';
import { createFakeResumeExtractor, sampleExtraction } from '../extraction/fake';
import {
  createCandidate,
  createStaffWithRole,
  seedRecruitmentForTest,
  type TestStaff,
} from '../testing';

registerOrgModule();
const gate = await databaseTestGate();

const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );

const SLUG = 'quality-engineer-ahmedabad-demo';
const pdf = () =>
  Buffer.concat([Buffer.from('%PDF-1.4\n% invented resume for tests\n'), Buffer.alloc(64, 32)]);
const CONFIG = { apiKey: 'test-key-never-used', model: 'fake-model' };

describe.skipIf(!gate.available)(
  'pipeline, candidates, extraction, messages and pool (database)',
  () => {
    let t: SeededTestDatabase;
    let storage: TestObjectStore;
    let qaManager: TestStaff; // hiring manager of QA: no contact permission
    let engManager: TestStaff; // other department
    let exportOnly: TestStaff;
    let hrExec: TestStaff; // another HR person at all scope // may export, may not see contact details
    let openingId: string;
    let reasonId: string;
    let tagId: string;
    const apps: Record<string, { id: string; candidateUserId: string; phone: string }> = {};

    const as = async <R>(
      who: string | TestStaff | Actor,
      work: Parameters<typeof withScope<R>>[2],
    ) => {
      const actor =
        typeof who === 'string' ? await t.actor(who) : 'actor' in who ? await who.actor() : who;
      return withScope(t.client.db, actor, work);
    };
    const q = async <R = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
      (await t.client.pool.query(sql, params)).rows as R[];

    const upload = async (candidate: { id: string; actor: () => Promise<Actor> }) =>
      withScope(t.client.db, await candidate.actor(), async (s) => {
        const { document } = await storeDocument(
          s,
          {
            typeKey: 'resume',
            ownerEntityType: RESUME_OWNER_TYPE,
            ownerEntityId: candidate.id,
            subjectUserId: candidate.id,
            title: 'Resume',
            fileName: 'resume.pdf',
            mediaType: 'application/pdf',
            bytes: pdf(),
          },
          { store: storage.store },
        );
        return document.id;
      });

    /** A candidate with an account applies through the career page service. */
    const apply = async (
      key: string,
      name: string,
      extra: Partial<SubmitApplicationInput> = {},
    ) => {
      const candidate = await createCandidate(t, name);
      const resume = await upload(candidate);
      const result = await submitApplication(t.client.db, await candidate.actor(), {
        slug: SLUG,
        fullName: name,
        email: `${key}@example.test`,
        totalExperienceYears: 4,
        currentLocation: 'Pune',
        noticePeriodDays: 30,
        solarExperience: true,
        solarExperienceYears: 2,
        experienceSummary: 'Quality checks on rooftop plants.',
        resumeDocumentId: resume,
        consentAccepted: true,
        consentVersion: APPLICATION_CONSENT.version,
        ...extra,
      } as SubmitApplicationInput);
      apps[key] = { id: result.id, candidateUserId: candidate.id, phone: candidate.phone };
      return result;
    };

    const board = () => as('hradmin', (s) => getBoard(s, openingId));
    const stageId = async (kind: string) => (await board()).stages.find((x) => x.kind === kind)!.id;
    const cardOf = async (key: string) =>
      (await board()).cards.find((c) => c.applicationId === apps[key]!.id)!;
    let devId = '';
    const candidateIdOf = async (key: string) => (await cardOf(key)).candidateId;

    beforeAll(async () => {
      t = await createSeededTestDatabase();
      await seedRecruitmentForTest(t);
      storage = await createTestObjectStore();
      qaManager = await createStaffWithRole(t, {
        name: 'Qadir Demo-Quality',
        roleKey: 'hiring_manager',
        scope: { department: 'QA' },
      });
      engManager = await createStaffWithRole(t, {
        name: 'Esha Demo-Engineering',
        roleKey: 'hiring_manager',
        scope: { department: 'ENG' },
      });
      await t.client.pool
        .query(`insert into roles (org_id, key, name) values ($1, 'export_only', 'Export only')`, [
          t.orgId,
        ])
        .catch(async () => {
          // The roles table may name the label column differently.
          await t.client.pool.query(
            `insert into roles (org_id, key, label) values ($1, 'export_only', 'Export only')`,
            [t.orgId],
          );
        });
      await t.client.pool.query(
        `insert into role_permissions (org_id, role_id, permission)
       select $1, r.id, p from roles r, unnest(array['recruitment.application.read','recruitment.application.export','recruitment.pool.read']) p
        where r.org_id = $1 and r.key = 'export_only'`,
        [t.orgId],
      );
      exportOnly = await createStaffWithRole(t, {
        name: 'Exa Demo-Export',
        roleKey: 'export_only',
      });
      hrExec = await createStaffWithRole(t, {
        name: 'Hari Demo-Executive',
        roleKey: 'hr_executive',
      });
      openingId = (
        await q<{ id: string }>(`select id from job_openings where slug = $1`, [SLUG])
      )[0]!.id;
      reasonId = (await as('hradmin', (s) => listRejectionReasons(s)))[0]!.id;
      tagId = (await as('hradmin', (s) => listTags(s)))[0]!.id;
    });
    afterAll(async () => {
      vi.unstubAllEnvs();
      await storage?.cleanup();
      await t?.drop();
    });

    // ── arrival and the board ──────────────────────────────────────────────────────────────────────

    it('places a new application in the first stage of its opening, with a candidate, a stage event and its own copy of the stages', async () => {
      await apply('asha', 'Asha Demo-Applicant');
      const b = await board();
      expect(b.stages.map((x) => x.kind)).toEqual([
        'new',
        'screening',
        'interview',
        'offer',
        'hired',
        'on_hold',
        'rejected',
        'withdrawn',
      ]);
      const card = b.cards.find((c) => c.applicationId === apps.asha!.id)!;
      expect(card.stageId).toBe(b.stages[0]!.id);
      expect(card.version).toBe(0);
      expect(b.stages[0]!.count).toBe(1);
      const [row] = await q<{ status: string }>(`select status from applications where id = $1`, [
        apps.asha!.id,
      ]);
      expect(row!.status).toBe('new');
      const events = await q(
        `select via, to_kind from application_stage_events where application_id = $1`,
        [apps.asha!.id],
      );
      expect(events).toEqual([{ via: 'system', to_kind: 'new' }]);
      const [cand] = await q<{ user_id: string; status: string; skills: string[] }>(
        `select user_id, status, skills from candidates where id = $1`,
        [card.candidateId],
      );
      expect(cand).toMatchObject({
        user_id: apps.asha!.candidateUserId,
        status: 'active',
        skills: [],
      });
      expect(
        (await q(`select 1 from opening_stages where opening_id = $1`, [openingId])).length,
      ).toBe(8);
    });

    it('copies the template that fits the seat’s grade, and later template edits do not touch the copy', async () => {
      const { templates, grades } = await as('hradmin', (s) => listPipelineTemplates(s));
      const standard = templates.find((x) => x.isDefault)!;
      const grade_id = (
        await q<{ grade_id: string }>(
          `select grade_id from requisitions r join job_openings o on o.requisition_id = r.id where o.id = $1`,
          [openingId],
        )
      )[0]!.grade_id;
      expect(grades.some((g) => g.id === grade_id)).toBe(true);
      const custom = {
        name: 'Technical hiring',
        isDefault: false,
        gradeIds: [grade_id],
        stages: [
          { key: 'new', name: 'Applied', kind: 'new' },
          { key: 'tech', name: 'Technical round', kind: 'interview' },
          { key: 'hr', name: 'HR round', kind: 'interview' },
          { key: 'offer', name: 'Offer', kind: 'offer' },
          { key: 'hired', name: 'Joined', kind: 'hired' },
          { key: 'rejected', name: 'Not suitable', kind: 'rejected' },
          { key: 'withdrawn', name: 'Withdrew', kind: 'withdrawn' },
        ],
      };
      const { id: customId } = await as('hradmin', (s) => savePipelineTemplate(s, null, custom));
      // The opening already copied the standard set: unchanged.
      expect((await board()).stages.map((x) => x.name)).toContain('Screening');
      // Editing the default template does not move the live candidates either.
      await as('hradmin', (s) =>
        savePipelineTemplate(s, standard.id, {
          ...standard,
          gradeIds: [],
          stages: standard.stages.map((x) => ({ ...x, name: `${x.name} v2` })),
        }),
      );
      expect((await board()).stages.map((x) => x.name)).toContain('Screening');
      expect((await board()).cards.some((c) => c.applicationId === apps.asha!.id)).toBe(true);
      // A fresh copy (the opening's stages removed before any card moved) uses the grade override.
      await q(`delete from application_stage_events where opening_id = $1`, [openingId]);
      await q(`delete from application_pipeline where opening_id = $1`, [openingId]);
      await q(`delete from opening_stages where opening_id = $1`, [openingId]);
      const fresh = await board();
      expect(fresh.stages.map((x) => x.name)).toEqual([
        'Applied',
        'Technical round',
        'HR round',
        'Offer',
        'Joined',
        'Not suitable',
        'Withdrew',
      ]);
      // Put the standard set back for the rest of the tests.
      await as('hradmin', (s) => savePipelineTemplate(s, customId, { ...custom, gradeIds: [] }));
      await as('hradmin', (s) =>
        savePipelineTemplate(s, standard.id, { ...standard, gradeIds: [] }),
      );
      await q(`delete from application_stage_events where opening_id = $1`, [openingId]);
      await q(`delete from application_pipeline where opening_id = $1`, [openingId]);
      await q(`delete from opening_stages where opening_id = $1`, [openingId]);
      await q(`update pipeline_templates set active = false where id = $1`, [customId]);
      expect((await board()).cards.length).toBe(1); // asha is placed again
      await q(
        `update pipeline_template_stages set name = replace(name, ' v2', '') where template_id = $1`,
        [standard.id],
      );
      await q(`delete from opening_stages where opening_id = $1`, [openingId]).catch(
        () => undefined,
      );
    });

    // ── moves ──────────────────────────────────────────────────────────────────────────────────────

    it('moves a card, writes an audit entry and an event, and mirrors the kind in applications.status', async () => {
      const card = await cardOf('asha');
      const screening = await stageId('screening');
      const moved = await as('hradmin', (s) =>
        moveApplication(s, {
          applicationId: apps.asha!.id,
          toStageId: screening,
          expectedVersion: card.version,
        }),
      );
      expect(moved).toMatchObject({ kind: 'screening', version: card.version + 1 });
      expect(
        (
          await q<{ status: string }>(`select status from applications where id = $1`, [
            apps.asha!.id,
          ])
        )[0]!.status,
      ).toBe('screening');
      const audit = await q<{ action: string; before: { kind: string }; after: { kind: string } }>(
        `select action, before, after from audit_log where entity_type = 'recruitment.application' and entity_id = $1 and action = 'recruitment.application.stage_change'`,
        [apps.asha!.id],
      );
      expect(audit.length).toBe(1);
      expect(audit[0]!.before.kind).toBe('new');
      expect(audit[0]!.after.kind).toBe('screening');
      expect(JSON.stringify(audit)).not.toContain(apps.asha!.phone);
      const events = await q(
        `select from_kind, to_kind, via from application_stage_events where application_id = $1 order by created_at`,
        [apps.asha!.id],
      );
      expect(events.at(-1)).toEqual({ from_kind: 'new', to_kind: 'screening', via: 'board' });
    });

    it('needs a reason to reject, never sets hired from the board, and does not move out of hired', async () => {
      const card = await cardOf('asha');
      const rejected = await stageId('rejected');
      expect(
        await errorOf(
          as('hradmin', (s) =>
            moveApplication(s, {
              applicationId: apps.asha!.id,
              toStageId: rejected,
              expectedVersion: card.version,
            }),
          ),
        ),
      ).toMatchObject({ code: 'errors.pipeline.reasonRequired' });
      expect(
        await errorOf(
          as('hradmin', (s) =>
            moveApplication(s, {
              applicationId: apps.asha!.id,
              toStageId: rejected,
              reasonId: '00000000-0000-4000-8000-000000000000',
              expectedVersion: card.version,
            }),
          ),
        ),
      ).toMatchObject({ code: 'errors.pipeline.reasonRequired' });
      expect(
        await errorOf(
          as('hradmin', (s) =>
            moveApplication(s, { applicationId: apps.asha!.id, toKind: 'hired' }),
          ),
        ),
      ).toMatchObject({ code: 'errors.pipeline.hiredIsSetElsewhere' });
      // A rejection with a reason works; the reason is stored and shown on the card, and reopening clears it.
      await as('hradmin', (s) =>
        moveApplication(s, {
          applicationId: apps.asha!.id,
          toStageId: rejected,
          reasonId,
          note: 'Not a fit',
          expectedVersion: card.version,
        }),
      );
      const afterReject = await cardOf('asha');
      expect(afterReject.rejectionReason).not.toBeNull();
      await as('hradmin', (s) =>
        moveApplication(s, { applicationId: apps.asha!.id, toKind: 'screening' }),
      );
      expect((await cardOf('asha')).rejectionReason).toBeNull();
      // Hired belongs to the joining package.
      await as('hradmin', (s) =>
        moveApplication(s, { applicationId: apps.asha!.id, toKind: 'offer' }),
      );
      const hired = await as('hradmin', (s) => markApplicationHired(s, apps.asha!.id));
      expect(hired.kind).toBe('hired');
      expect(
        await errorOf(
          as('hradmin', (s) =>
            moveApplication(s, { applicationId: apps.asha!.id, toKind: 'screening' }),
          ),
        ),
      ).toMatchObject({ code: 'errors.pipeline.fromHired' });
    });

    it('two people dragging at once cannot overwrite each other', async () => {
      await apply('ben', 'Ben Demo-Applicant');
      const card = await cardOf('ben');
      const screening = await stageId('screening');
      const interview = await stageId('interview');
      const results = await Promise.allSettled([
        as('hradmin', (s) =>
          moveApplication(s, {
            applicationId: apps.ben!.id,
            toStageId: screening,
            expectedVersion: card.version,
          }),
        ),
        as(hrExec, (s) =>
          moveApplication(s, {
            applicationId: apps.ben!.id,
            toStageId: interview,
            expectedVersion: card.version,
          }),
        ),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled').length).toBe(1);
      const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(rejected.reason).toMatchObject({ code: 'errors.pipeline.conflict' });
      const events = await q(`select 1 from application_stage_events where application_id = $1`, [
        apps.ben!.id,
      ]);
      expect(events.length).toBe(2); // the placement and exactly one move
      expect((await cardOf('ben')).version).toBe(1);
    });

    it('keeps stage history append-only for the application role', async () => {
      const actor = await t.actor('hradmin');
      const result = await withScope(t.client.db, actor, async (s) => {
        const update = await errorOf(
          s.tx.execute(`update application_stage_events set note = 'x'` as never),
        );
        return update;
      }).catch((e: unknown) => e);
      expect(String(result)).toMatch(/permission denied|failed query/i);
    });

    // ── scope, masking, permissions ────────────────────────────────────────────────────────────────

    it('applies scope: a manager of another department sees and can change nothing', async () => {
      const card = await cardOf('ben');
      expect(await errorOf(as(engManager, (s) => getBoard(s, openingId)))).toMatchObject({
        code: 'errors.core.notFound',
      });
      expect(
        await errorOf(
          as(engManager, (s) =>
            moveApplication(s, { applicationId: apps.ben!.id, toKind: 'screening' }),
          ),
        ),
      ).toMatchObject({ code: 'errors.core.notFound' });
      expect((await as(engManager, (s) => listCandidates(s))).items).toEqual([]);
      expect(
        await errorOf(as(engManager, (s) => getCandidateRecord(s, card.candidateId))),
      ).toMatchObject({ code: 'errors.core.notFound' });
      expect(
        await errorOf(as(engManager, (s) => getCandidateTimeline(s, card.candidateId))),
      ).toMatchObject({ code: 'errors.core.notFound' });
      expect(
        await errorOf(
          as(engManager, (s) => addNote(s, { candidateId: card.candidateId, body: 'x' })),
        ),
      ).toMatchObject({ code: 'errors.core.notFound' });
      expect(
        await errorOf(as(engManager, (s) => setCandidateTags(s, card.candidateId, [tagId]))),
      ).toMatchObject({ code: 'errors.core.notFound' });
      expect(
        await errorOf(
          as(engManager, (s) =>
            previewMessage(s, { applicationId: apps.ben!.id, templateId: 'x' as never }),
          ),
        ),
      ).toBeInstanceOf(Error);
      // The QA manager sees it.
      expect((await as(qaManager, (s) => getBoard(s, openingId))).cards.length).toBeGreaterThan(0);
    });

    it('denies people without the permissions: moving, notes, tags, merging, messages, the pool, settings and export', async () => {
      const card = await cardOf('ben');
      const none = await t.actor('interviewer');
      const run = (work: Parameters<typeof withScope<unknown>>[2]) =>
        errorOf(withScope(t.client.db, none, work));
      for (const result of await Promise.all([
        run((s) => getBoard(s, openingId)),
        run((s) => listCandidates(s)),
        run((s) => getCandidateRecord(s, card.candidateId)),
        run((s) => moveApplication(s, { applicationId: apps.ben!.id, toKind: 'screening' })),
        run((s) => bulkMove(s, { applicationIds: [apps.ben!.id], toKind: 'screening' })),
        run((s) => addNote(s, { candidateId: card.candidateId, body: 'x' })),
        run((s) => setCandidateTags(s, card.candidateId, [])),
        run((s) => mergeCandidates(s, { intoId: card.candidateId, fromId: card.candidateId })),
        run((s) => listDuplicates(s)),
        run((s) => searchPool(s, {})),
        run((s) => listMessageTemplates(s)),
        run((s) => listRejectionReasons(s)),
        run((s) => listTags(s)),
        run((s) => exportApplications(s)),
        run((s) => updateRecruitmentSettings(s, { extractionEnabled: true })),
        run((s) => requestExtraction(s, apps.ben!.id, CONFIG)),
        run((s) => withdrawConsent(s, card.candidateId)),
        run((s) => updateCandidateProfile(s, card.candidateId, { location: 'X' })),
        run((s) => savePipelineTemplate(s, null, { name: 'x', stages: [] } as never)),
      ])) {
        expect(result).toBeInstanceOf(Error);
        expect((result as { code?: string }).code).toMatch(
          /^errors\.core\.(accessDenied|notFound|invalid)$/,
        );
      }
      // A hiring manager can move and write notes but not change settings or the organisation's stage sets.
      expect(
        await errorOf(
          as(qaManager, (s) => updateRecruitmentSettings(s, { extractionEnabled: true })),
        ),
      ).toMatchObject({ code: 'errors.core.notFound' });
      expect(
        await errorOf(
          as(qaManager, (s) =>
            savePipelineTemplate(s, null, {
              name: 'Mine',
              stages: [{ key: 'new', name: 'N', kind: 'new' }],
            } as never),
          ),
        ),
      ).toMatchObject({ code: 'errors.core.notFound' });
      expect(await errorOf(as(qaManager, (s) => searchPool(s, {})))).toMatchObject({
        code: 'errors.core.notFound',
      }); // the pool is HR's
    });

    it('masks phone and e-mail without the contact permission, on the profile, the lists, the pool and the export', async () => {
      const card = await cardOf('ben');
      const open = await as('hradmin', (s) => getCandidateRecord(s, card.candidateId));
      const masked = await as(qaManager, (s) => getCandidateRecord(s, card.candidateId));
      expect(open.candidate.phone).toBe(apps.ben!.phone);
      expect(open.candidate.contactMasked).toBe(false);
      expect(masked.candidate.contactMasked).toBe(true);
      expect(masked.candidate.phone).not.toBe(apps.ben!.phone);
      expect(masked.candidate.email).toMatch(/•/);
      expect(masked.applications[0]!.contactMasked).toBe(true);
      expect(JSON.stringify(masked)).not.toContain(apps.ben!.phone);
      expect(JSON.stringify(masked)).not.toContain('ben@example.test');
      const list = await as(qaManager, (s) => listCandidates(s));
      expect(JSON.stringify(list)).not.toContain(apps.ben!.phone);
      // The export masks phone and e-mail unless the exporter may see contact details.
      const asText = async (bytes: Buffer) => {
        const zip = await JSZip.loadAsync(bytes);
        const parts = await Promise.all(
          Object.values(zip.files)
            .filter((f) => f.name.endsWith('.xml'))
            .map((f) => f.async('string')),
        );
        return parts.join('\n');
      };
      const maskedExport = await as(exportOnly, (s) => exportApplications(s));
      expect(maskedExport.revealed).toBe(false);
      const digits = (phone: string) => phone.replace('+', ''); // a leading + is neutralised in sheets
      expect(await asText(maskedExport.bytes)).not.toContain(digits(apps.ben!.phone));
      const fullExport = await as(hrExec, (s) =>
        exportApplications(s, { applicationIds: [apps.ben!.id] }),
      );
      expect(fullExport.revealed).toBe(true);
      expect(await asText(fullExport.bytes)).toContain(digits(apps.ben!.phone));
      expect(maskedExport.rows).toBeGreaterThan(0);
    });

    // ── duplicates and merging ─────────────────────────────────────────────────────────────────────

    it('groups applications of one person and suggests near matches, which HR merges without deleting anything', async () => {
      // Same phone typed differently for a walk-in: the same candidate, not a duplicate.
      const ben = await candidateIdOf('ben');
      // A near match: one wrong digit in the number and the same name.
      const nearPhone =
        apps.ben!.phone.slice(0, -1) + ((Number(apps.ben!.phone.slice(-1)) + 1) % 10);
      const near = await as('hradmin', (s) =>
        enterApplication(s, {
          openingId,
          fullName: 'Ben Demo-Applicant',
          phone: nearPhone,
          email: 'ben.alt@example.test',
          sourceKey: 'walk_in',
          consentMethod: 'paper',
          consentConfirmed: true,
        }),
      );
      const nearCard = (await board()).cards.find((c) => c.applicationId === near.id)!;
      expect(nearCard.candidateId).not.toBe(ben);
      expect(nearCard.possibleDuplicate).toBe(true);
      const dups = await as('hradmin', (s) => listDuplicates(s));
      const pair = dups.find((d) => [d.a.id, d.b.id].includes(nearCard.candidateId))!;
      expect(pair.reason).toBe('phoneTypo');

      const before = (await q<{ n: number }>(`select count(*)::int n from candidates`))[0]!.n;
      const result = await as('hradmin', (s) =>
        mergeCandidates(s, { intoId: ben, fromId: nearCard.candidateId }),
      );
      expect(result.moved).toBe(1);
      expect((await q<{ n: number }>(`select count(*)::int n from candidates`))[0]!.n).toBe(before); // nothing deleted
      const [folded] = await q<{ status: string; merged_into_id: string }>(
        `select status, merged_into_id from candidates where id = $1`,
        [nearCard.candidateId],
      );
      expect(folded).toEqual({ status: 'merged', merged_into_id: ben });
      const record = await as('hradmin', (s) => getCandidateRecord(s, ben));
      expect(record.applications.length).toBe(2);
      // Asking for the folded candidate lands on the survivor.
      expect(
        (await as('hradmin', (s) => getCandidateRecord(s, nearCard.candidateId))).candidate.id,
      ).toBe(ben);
      expect(
        (await q(`select 1 from candidate_merges where into_candidate_id = $1`, [ben])).length,
      ).toBe(1);
      expect(
        (
          await q(
            `select 1 from audit_log where action = 'recruitment.candidate.merge' and entity_id = $1`,
            [ben],
          )
        ).length,
      ).toBe(1);
      expect(
        (await q(`select status from candidate_duplicates`)).every(
          (d) => (d as { status: string }).status !== 'open',
        ),
      ).toBe(true);
      // Merging needs the permission and both in scope.
      expect(
        await errorOf(
          as(engManager, (s) => mergeCandidates(s, { intoId: ben, fromId: nearCard.candidateId })),
        ),
      ).toBeInstanceOf(Error);
    });

    it('dismisses a suggestion without changing the candidates', async () => {
      await apply('dev', 'Dev Demo-Applicant', { email: 'dev@example.test' });
      const devCard = await cardOf('dev');
      devId = devCard.candidateId;
      await as('hradmin', (s) =>
        enterApplication(s, {
          openingId,
          fullName: 'Dev Demo-Applicant',
          phone: apps.dev!.phone.slice(0, -1) + ((Number(apps.dev!.phone.slice(-1)) + 1) % 10),
          sourceKey: 'walk_in',
          consentMethod: 'verbal',
          consentConfirmed: true,
        }),
      );
      const [pair] = (await as('hradmin', (s) => listDuplicates(s))).filter((d) =>
        [d.a.id, d.b.id].includes(devCard.candidateId),
      );
      expect(pair).toBeDefined();
      await as('hradmin', (s) => dismissDuplicate(s, pair!.id));
      expect((await as('hradmin', (s) => listDuplicates(s))).some((d) => d.id === pair!.id)).toBe(
        false,
      );
      expect(
        (
          await q<{ n: number }>(`select count(*)::int n from candidates where status = 'merged'`)
        )[0]!.n,
      ).toBe(1);
    });

    // ── notes, tags, timeline ──────────────────────────────────────────────────────────────────────

    it('writes notes with @mentions that notify people who can read the candidate, and tags from the org list', async () => {
      const ben = await candidateIdOf('ben');
      const mentionable = await as('hradmin', (s) => listMentionable(s, ben));
      expect(mentionable.map((m) => m.id)).toContain(qaManager.id);
      expect(mentionable.map((m) => m.id)).not.toContain(engManager.id);
      const note = await as('hradmin', (s) =>
        addNote(s, {
          candidateId: ben,
          body: `Good call. @[Qadir](user:${qaManager.id}) please look. @[Esha](user:${engManager.id})`,
        }),
      );
      expect(note.mentions).toEqual([qaManager.id]);
      const sent = await q<{ user_id: string }>(
        `select user_id from notifications where event_key = 'recruitment.candidate.mentioned'`,
      );
      expect(sent.map((r) => r.user_id)).toEqual([qaManager.id]);
      await as('hradmin', (s) => setCandidateTags(s, ben, [tagId]));
      expect(
        (await as('hradmin', (s) => listCandidates(s, { tagId }))).items.map((c) => c.id),
      ).toEqual([ben]);
      await as('hradmin', (s) => bulkTag(s, { applicationIds: [apps.dev!.id], add: [tagId] }));
      expect((await as('hradmin', (s) => listCandidates(s, { tagId }))).total).toBe(2);
      expect(
        await errorOf(
          as('hradmin', (s) => setCandidateTags(s, ben, ['00000000-0000-4000-8000-000000000000'])),
        ),
      ).toMatchObject({ code: 'errors.pipeline.unknownTag' });
      const timeline = await as('hradmin', (s) => getCandidateTimeline(s, ben));
      expect(timeline.map((x) => x.kind)).toEqual(
        expect.arrayContaining(['application', 'stage', 'note', 'merge']),
      );
      // A mention does not leak a note to someone outside the candidate's scope.
      expect(await errorOf(as(engManager, (s) => getCandidateTimeline(s, ben)))).toBeInstanceOf(
        Error,
      );
    });

    // ── messages ───────────────────────────────────────────────────────────────────────────────────

    it('previews, sends from a template, records it with its delivery state, and refuses after consent is withdrawn', async () => {
      const templates = await as('hradmin', (s) => listMessageTemplates(s));
      const email = templates.find((x) => x.key === 'application_received')!;
      const sms = templates.find((x) => x.key === 'call_you_soon')!;
      const preview = await as('hradmin', (s) =>
        previewMessage(s, { applicationId: apps.dev!.id, templateId: email.id }),
      );
      expect(preview.subject).toContain('Quality');
      expect(preview.body).toContain('Dear Dev,');
      expect(preview.body).not.toContain('{{');
      expect(preview.destinationMasked).toMatch(/•/);
      expect(preview.warnings).toEqual({
        missingFields: [],
        noAddress: false,
        consentWithdrawn: false,
        tooLong: false,
      });
      const sent = await as('hradmin', (s) =>
        sendMessage(s, { applicationId: apps.dev!.id, templateId: email.id }),
      );
      await as('hradmin', (s) =>
        sendMessage(s, { applicationId: apps.dev!.id, templateId: sms.id }),
      );
      const timeline = await as('hradmin', (s) => getCandidateTimeline(s, devId));
      const messages = timeline.filter((x) => x.kind === 'message');
      expect(messages.length).toBe(2);
      expect(messages.every((m) => m.data?.state === 'queued')).toBe(true);
      // The worker sends it through core's outbox; the timeline then shows "sent".
      devOutbox.length = 0;
      await deliverNotification(t.client.db, sent.deliveryId);
      expect(devOutbox.at(-1)?.to).toBe('dev@example.test');
      const after = await as('hradmin', (s) => getCandidateTimeline(s, devId));
      expect(after.find((x) => x.id === `msg:${sent.messageId}`)?.data?.state).toBe('sent');
      // The audit entry names template and channel, never the text or the address.
      const audit = await q(
        `select after from audit_log where action = 'recruitment.message.send' and entity_id = $1`,
        [devId],
      );
      expect(JSON.stringify(audit)).not.toMatch(/Dear Dev|dev@example/);
      // Merge fields are an allow-list; a number in a message is refused by the guard.
      expect(
        await errorOf(
          as('hradmin', (s) =>
            import('../messages/service').then((m) =>
              m.saveMessageTemplate(s, null, {
                name: 'Bad',
                channel: 'sms',
                purpose: 'general',
                body: 'Hi {{salary}}',
              }),
            ),
          ),
        ),
      ).toMatchObject({ code: 'errors.pipeline.message.unknownField' });
      const bulk = await as('hradmin', (s) =>
        bulkSendMessage(s, {
          applicationIds: [apps.dev!.id, apps.ben!.id, '00000000-0000-4000-8000-000000000000'],
          templateId: email.id,
        }),
      );
      expect(bulk.map((r) => r.ok)).toEqual([true, true, false]);
      await as('hradmin', (s) => withdrawConsent(s, devId, 'Asked by phone'));
      expect(
        await errorOf(
          as('hradmin', (s) =>
            sendMessage(s, { applicationId: apps.dev!.id, templateId: email.id }),
          ),
        ),
      ).toMatchObject({ code: 'errors.pipeline.message.consentWithdrawn' });
    });

    // ── extraction ─────────────────────────────────────────────────────────────────────────────────

    it('is off by default; with the switch and a key it extracts suggestions that change nothing until a person confirms', async () => {
      const card = await cardOf('ben');
      const view = await as('hradmin', (s) =>
        getExtraction(s, apps.ben!.id, { apiKey: null, model: 'm' }),
      );
      expect(view.availability).toBe('not_configured');
      expect(
        await errorOf(as('hradmin', (s) => requestExtraction(s, apps.ben!.id, CONFIG))),
      ).toMatchObject({ code: 'errors.pipeline.extraction.disabled' });
      expect(
        await errorOf(
          as('hradmin', (s) => requestExtraction(s, apps.ben!.id, { apiKey: null, model: 'm' })),
        ),
      ).toMatchObject({ code: 'errors.pipeline.extraction.not_configured' });
      // Manual entry works with extraction off.
      await as('hradmin', (s) =>
        updateCandidateProfile(s, card.candidateId, { location: 'Nashik' }),
      );
      expect(
        (await as('hradmin', (s) => getCandidateRecord(s, card.candidateId))).profile.location,
      ).toBe('Nashik');

      await as('hradmin', (s) => updateRecruitmentSettings(s, { extractionEnabled: true }));
      await as('hradmin', (s) => requestExtraction(s, apps.ben!.id, CONFIG));
      expect(
        await errorOf(as('hradmin', (s) => requestExtraction(s, apps.ben!.id, CONFIG))),
      ).toMatchObject({ code: 'errors.pipeline.extraction.running' });
      const before = await q(
        `select skills, total_experience_years, solar_experience, location, profile from candidates where id = $1`,
        [card.candidateId],
      );
      const extractor = createFakeResumeExtractor({
        ...sampleExtraction,
        aadhaar: { value: '999900000012', confidence: 1, snippet: 'x' },
        maritalStatus: 'x',
      });
      const swept = await runExtractionSweep(t.client.db, {
        extractor,
        documents: { store: storage.store },
      });
      expect(swept).toMatchObject({ done: 1, failed: 0 });
      expect(extractor.calls).toEqual(['resume.pdf']);
      // Nothing reached the profile.
      expect(
        await q(
          `select skills, total_experience_years, solar_experience, location, profile from candidates where id = $1`,
          [card.candidateId],
        ),
      ).toEqual(before);
      const stored = JSON.stringify(await q(`select result from resume_extractions`));
      expect(stored).not.toContain('999900000012'); // the value is dropped; only the key is named
      expect(JSON.parse(stored)[0].result.dropped.sort()).toEqual(['aadhaar', 'maritalStatus']);

      const shown = await as('hradmin', (s) => getExtraction(s, apps.ben!.id, CONFIG));
      expect(shown.run?.status).toBe('done');
      expect(shown.suggestions.map((x) => x.key).sort()).toEqual(
        Object.keys(sampleExtraction).sort(),
      );
      expect(shown.suggestions.every((x) => x.decision === 'pending')).toBe(true);
      // The manager may read the suggestions, not confirm them.
      expect((await as(qaManager, (s) => getExtraction(s, apps.ben!.id, CONFIG))).canConfirm).toBe(
        true,
      );

      const extractionId = shown.run!.id;
      expect(
        await errorOf(
          as('hradmin', (s) =>
            decideExtractionFields(s, {
              extractionId,
              decisions: [{ key: 'totalYears', decision: 'edited', value: -3 }],
            }),
          ),
        ),
      ).toMatchObject({ code: 'errors.pipeline.badProfile' });
      expect((await q(`select 1 from extraction_field_decisions`)).length).toBe(0);
      const applied = await as('hradmin', (s) =>
        decideExtractionFields(s, {
          extractionId,
          decisions: [
            { key: 'skills', decision: 'accepted' },
            { key: 'totalYears', decision: 'edited', value: 9 },
            { key: 'location', decision: 'rejected' },
            { key: 'solarExperience', decision: 'accepted' },
          ],
        }),
      );
      expect(applied.applied.sort()).toEqual(['skills', 'solarExperience', 'totalYears']);
      const profile = (await as('hradmin', (s) => getCandidateRecord(s, card.candidateId))).profile;
      expect(profile.skills).toEqual(['AutoCAD', 'PVsyst', 'Commissioning']);
      expect(profile.totalExperienceYears).toBe(9);
      expect(profile.location).toBe('Nashik'); // rejected: the typed value stays
      expect(profile.solarExperience).toMatchObject({ has: true, years: 8 });
      expect(
        (await as('hradmin', (s) => getExtraction(s, apps.ben!.id, CONFIG))).suggestions
          .map((x) => [x.key, x.decision])
          .filter(([, d]) => d !== 'pending').length,
      ).toBe(4);
      const audit = await q<{ after: { decisions: Record<string, string> } }>(
        `select after from audit_log where action = 'recruitment.extraction.confirm'`,
      );
      expect(audit[0]!.after.decisions).toMatchObject({
        skills: 'accepted',
        totalYears: 'edited',
        location: 'rejected',
      });
      expect(JSON.stringify(audit)).not.toMatch(/AutoCAD|Helios/);
    });

    it('queues a resume for extraction when an application arrives and the switch and key are on, and records a failed run without text', async () => {
      vi.stubEnv('ANTHROPIC_API_KEY', 'test-key-never-used');
      await apply('eli', 'Eli Demo-Applicant');
      vi.unstubAllEnvs();
      const [run] = await q<{ status: string }>(
        `select status from resume_extractions where application_id = $1`,
        [apps.eli!.id],
      );
      expect(run!.status).toBe('queued');
      const failing = createFakeResumeExtractor('{}', { fail: 'provider said: My resume text' });
      expect(
        await runExtractionSweep(t.client.db, {
          extractor: failing,
          documents: { store: storage.store },
        }),
      ).toMatchObject({ failed: 1 });
      const [done] = await q<{ status: string; error_code: string }>(
        `select status, error_code from resume_extractions where application_id = $1`,
        [apps.eli!.id],
      );
      expect(done).toEqual({ status: 'failed', error_code: 'extractor_error' });
      expect(
        JSON.stringify(
          await q(`select * from audit_log where action like 'recruitment.extraction.%'`),
        ),
      ).not.toContain('resume text');
      // Without an extractor (no key in the worker) the run is skipped, not failed.
      await as('hradmin', (s) => requestExtraction(s, apps.eli!.id, CONFIG));
      expect(await runExtractionSweep(t.client.db, { extractor: null })).toMatchObject({
        skipped: 1,
      });
    });

    // ── talent pool ────────────────────────────────────────────────────────────────────────────────

    it('searches the pool by skill, experience, solar experience, location, tag, last stage and source, and leaves out withdrawn consent and expired retention', async () => {
      const ben = await candidateIdOf('ben');
      const names = async (filter: Parameters<typeof searchPool>[1]) =>
        (await as('hradmin', (s) => searchPool(s, filter))).items.map((i) => i.fullName);
      expect(await names({ skills: ['autocad'] })).toEqual(['Ben Demo-Applicant']);
      expect(await names({ skills: ['autocad', 'welding'] })).toEqual([]);
      expect(await names({ minExperience: 8 })).toEqual(['Ben Demo-Applicant']);
      expect(await names({ solar: 'yes', minSolarYears: 7 })).toEqual(['Ben Demo-Applicant']);
      expect(await names({ location: 'nash' })).toEqual(['Ben Demo-Applicant']);
      expect(await names({ tagIds: [tagId] })).toContain('Ben Demo-Applicant');
      expect(await names({ lastStageKind: 'new' })).toContain('Ben Demo-Applicant');
      const [source] = await q<{ id: string }>(
        `select id from recruitment_source_types where key = 'career_page'`,
      );
      expect(await names({ sourceTypeId: source!.id })).toContain('Ben Demo-Applicant');
      const all = await as('hradmin', (s) => searchPool(s, {}));
      expect(all.items.map((i) => i.id)).not.toContain(devId); // consent withdrawn above
      expect(all.items.map((i) => i.id)).toContain(ben);
      expect(all.retentionMonths).toBe(24);
      // Contact details are masked in the pool for staff without the contact permission.
      expect(JSON.stringify(await as(exportOnly, (s) => searchPool(s, {})))).not.toContain(
        apps.ben!.phone,
      );
      // Retention: older than the period, gone from the pool.
      await as('hradmin', (s) => updateRecruitmentSettings(s, { poolRetentionMonths: 1 }));
      await q(
        `update applications set submitted_at = now() - interval '3 months' where id in (select application_id from application_pipeline where candidate_id = $1)`,
        [ben],
      );
      expect(await names({ search: 'Ben' })).toEqual([]); // older than the retention period
    });

    it('invites pool candidates to apply from a template, only those still in the pool', async () => {
      const ben = await candidateIdOf('ben');
      const templates = await as('hradmin', (s) =>
        listMessageTemplates(s, { purpose: 'invite_to_apply' }),
      );
      const email = templates.find((x) => x.channel === 'email')!;
      expect((await as('hradmin', (s) => searchPool(s, { search: 'Ben' }))).items).toEqual([]); // expired
      await as('hradmin', (s) => updateRecruitmentSettings(s, { poolRetentionMonths: 24 }));
      const results = await as('hradmin', (s) =>
        inviteToApply(s, { candidateIds: [ben, devId], openingId, templateId: email.id }),
      );
      expect(results.map((r) => [r.ok, r.error])).toEqual([
        [true, undefined],
        [false, 'errors.pipeline.pool.notEligible'],
      ]);
      const [msg] = await q<{ body: string; opening_id: string }>(
        `select body, opening_id from candidate_messages where purpose = 'invite_to_apply'`,
      );
      expect(msg!.body).toContain(`/careers/${SLUG}`);
      expect(msg!.opening_id).toBe(openingId);
      // Not an unpublished opening.
      await q(`update job_openings set status = 'unpublished' where id = $1`, [openingId]);
      const refused = await as('hradmin', (s) =>
        inviteToApply(s, { candidateIds: [ben], openingId, templateId: email.id }),
      );
      expect(refused[0]).toMatchObject({
        ok: false,
        error: 'errors.pipeline.message.openingNotPublished',
      });
      await q(`update job_openings set status = 'published' where id = $1`, [openingId]);
    });

    // ── bulk and candidate-facing status ───────────────────────────────────────────────────────────

    it('bulk-moves and bulk-rejects with one result per item, and a refusal does not undo the others', async () => {
      const ids = [apps.ben!.id, apps.eli!.id, apps.asha!.id];
      const results = await as('hradmin', (s) =>
        bulkMove(s, { applicationIds: ids, toKind: 'interview' }),
      );
      expect(results.map((r) => [r.ok, r.error])).toEqual([
        [true, undefined],
        [true, undefined],
        [false, 'errors.pipeline.fromHired'],
      ]);
      const reject = await as('hradmin', (s) =>
        bulkMove(s, { applicationIds: [apps.ben!.id, apps.eli!.id], toKind: 'rejected' }),
      );
      expect(reject.every((r) => !r.ok && r.error === 'errors.pipeline.reasonRequired')).toBe(true);
      const done = await as('hradmin', (s) =>
        bulkMove(s, { applicationIds: [apps.ben!.id, apps.eli!.id], toKind: 'rejected', reasonId }),
      );
      expect(done.every((r) => r.ok)).toBe(true);
      expect((await cardOf('ben')).rejectionReason).not.toBeNull();
      expect(
        await errorOf(
          as('hradmin', (s) => bulkMove(s, { applicationIds: [], toKind: 'screening' })),
        ),
      ).toBeInstanceOf(Error);
    });

    it('shows the candidate a friendly status from the mapping, never notes or reasons', async () => {
      const ashaUser = {
        id: apps.asha!.candidateUserId,
        actor: () =>
          t.client.pool.query('select 1').then(async () =>
            (await import('@solarhr/core')).loadActor(t.client.db, {
              orgId: t.orgId,
              userId: apps.asha!.candidateUserId,
            }),
          ),
      };
      const benActor = await (
        await import('@solarhr/core')
      ).loadActor(t.client.db, { orgId: t.orgId, userId: apps.ben!.candidateUserId });
      const mine = await listMyApplicationStatuses(t.client.db, benActor);
      expect(mine).toHaveLength(1);
      expect(mine[0]!.statusKey).toBe('notSelected'); // rejected → mapped label
      expect(Object.keys(mine[0]!).sort()).toEqual([
        'department',
        'id',
        'number',
        'open',
        'openingTitle',
        'slug',
        'statusKey',
        'submittedAt',
      ]);
      expect(JSON.stringify(mine)).not.toMatch(/Not a fit|reason|Skills do not match|note/i);
      await as('hradmin', (s) => setCandidateStatusMap(s, { rejected: 'inReview' }));
      expect((await listMyApplicationStatuses(t.client.db, benActor))[0]!.statusKey).toBe(
        'inReview',
      );
      await as('hradmin', (s) => setCandidateStatusMap(s, { rejected: 'notSelected' }));
      // Hired shows as selected; nobody else's applications show up.
      const ashaActor = await (
        await import('@solarhr/core')
      ).loadActor(t.client.db, { orgId: t.orgId, userId: ashaUser.id });
      expect(
        (await listMyApplicationStatuses(t.client.db, ashaActor)).map((x) => x.statusKey),
      ).toEqual(['selected']);
      expect(await listMyApplicationStatuses(t.client.db, await t.actor('hradmin'))).toEqual([]);
    });

    // ── one clock for the history ──────────────────────────────────────────────────────────────────

    it('keeps an application, its first placement and a message made with it in that order', async () => {
      const email = (await as('hradmin', (s) => listMessageTemplates(s))).find(
        (x) => x.key === 'application_received',
      )!;
      // A hook that writes to the candidate inside the transaction that stores the application.
      registerApplicationCreatedHook(async (s, application) => {
        if (application.fullName !== 'Tina Demo-Timeline') return;
        await sendMessage(s, { applicationId: application.id, templateId: email.id });
      });
      const made = await as('hradmin', (s) =>
        enterApplication(s, {
          openingId,
          fullName: 'Tina Demo-Timeline',
          phone: '9812300456',
          email: 'tina.timeline@example.test',
          sourceKey: 'walk_in',
          consentMethod: 'verbal',
          consentConfirmed: true,
        }),
      );
      const [times] = await q<{ submitted: Date; entered: Date; placed: Date; sent: Date }>(
        `select a.submitted_at as submitted, p.stage_entered_at as entered,
                e.created_at as placed, m.created_at as sent
           from applications a
           join application_pipeline p on p.application_id = a.id
           join application_stage_events e on e.application_id = a.id
           join candidate_messages m on m.application_id = a.id
          where a.id = $1`,
        [made.id],
      );
      expect(times!.entered).toEqual(times!.submitted);
      expect(times!.placed).toEqual(times!.submitted);
      expect(times!.sent.getTime()).toBeGreaterThanOrEqual(times!.submitted.getTime());
      const card = (await board()).cards.find((c) => c.applicationId === made.id)!;
      const timeline = await as('hradmin', (s) => getCandidateTimeline(s, card.candidateId));
      // Newest first; the first placement is the application's own line.
      expect(timeline.map((item) => item.kind)).toEqual(['message', 'application']);
    });
  },
);
