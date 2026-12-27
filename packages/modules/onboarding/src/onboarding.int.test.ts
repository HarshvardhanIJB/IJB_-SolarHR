import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createChromiumPdfRenderer, type ChromiumPdfRenderer } from '@solarhr/core/pdf';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { storeDocument } from '@solarhr/core/documents';
import { approveRequest, businessDate, withScope, type Actor } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { registerOrgModule } from '@solarhr/module-org';
import { listDirectory, searchPeople, peopleNames } from '@solarhr/module-people';
import { seedCompensationForTest } from '@solarhr/module-compensation/testing';
import {
  APPLICATION_CONSENT,
  RESUME_OWNER_TYPE,
  moveApplication,
  submitApplication,
  type SubmitApplicationInput,
} from '@solarhr/module-recruitment';
import {
  createCandidate,
  createStaffWithRole,
  seedRecruitmentForTest,
  type TestStaff,
  openingOnOwnSeat,
} from '@solarhr/module-recruitment/testing';
import {
  acceptOffer,
  runLetterSweep,
  saveProposal,
  sendOffer,
  submitProposal,
} from '@solarhr/module-offers';
import { seedOffersForTest } from '@solarhr/module-offers/testing';
import {
  assistedCompleteUpload,
  assistedRecordPaperForm,
  assistedRequestUpload,
  assistedSave,
  assistedSubmit,
  refreshChecklist,
  cancelCase,
  completeMyUpload,
  decideItem,
  getCaseView,
  getItemDetail,
  getMyDocumentItem,
  getMyFormLink,
  getMyAgreement,
  getMyTaxAmounts,
  insuranceElection,
  joiningDeclarationYears,
  joiningTaxDeclaration,
  markMyToFollow,
  markOriginalSeen,
  prepareMyForm,
  previewMyForm,
  registerOnboardingVerifiedHook,
  reopen,
  revealSealed,
  runFollowSweep,
  runFormSweep,
  saveChecklistItem,
  signMyForm,
  startCase,
  getMyCase,
  getMySection,
  listCases,
  onboardingStatusFor,
  requestMyUpload,
  saveMySection,
  submitMyItem,
  addDays,
  type OnboardingVerified,
} from './index';
import { seedOnboardingForTest } from './testing';
import { account, IFSC, pan, tinyPdf, tinyPng, uan, aadhaar } from './test-support';

registerOrgModule();
const gate = await databaseTestGate();

const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );
const codeOf = async (promise: Promise<unknown>) => {
  const error = await errorOf(promise);
  return error instanceof Error ? ((error as { code?: string }).code ?? error.message) : undefined;
};

const SLUG = 'quality-engineer-ahmedabad-demo';
const TODAY = businessDate('Asia/Kolkata');
const JOIN = addDays(TODAY, 30);
const VALID = addDays(TODAY, 14);
const INSIDE = 70_000_000n.toString();

describe.skipIf(!gate.available)('onboarding (database)', () => {
  let t: SeededTestDatabase;
  let storage: TestObjectStore;
  let renderer: ChromiumPdfRenderer;
  let maker: TestStaff;
  let approver: TestStaff;
  let hr: TestStaff;
  let hr2: TestStaff;
  let locationId: string;
  const apps: Record<
    string,
    { id: string; candidate: Awaited<ReturnType<typeof createCandidate>>; offerId?: string }
  > = {};
  const deps = () => ({ store: storage.store });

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
  const cand = (key: string) => apps[key]!.candidate.actor();

  const apply = async (key: string, name: string, slug?: string) => {
    const candidate = await createCandidate(t, name);
    const resume = await withScope(t.client.db, await candidate.actor(), async (s) => {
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
          bytes: tinyPdf(),
        },
        { store: storage.store },
      );
      return document.id;
    });
    const result = await submitApplication(t.client.db, await candidate.actor(), {
      // Each candidate has a seat of their own: an offer with one holds it against the others.
      slug: slug ?? (await openingOnOwnSeat(t.client.pool, t.orgId, SLUG, key)),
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
    } as SubmitApplicationInput);
    apps[key] = { id: result.id, candidate };
    return result.id;
  };

  const readyApp = async (key: string, name: string, slug?: string) => {
    const id = await apply(key, name, slug);
    await q(
      `insert into hiring_decisions (org_id, application_id, candidate_id, department_id, legal_entity_id,
                                     decision, rationale, status, proposed_by, decided_at)
       select a.org_id, a.id, p.candidate_id, a.department_id, a.legal_entity_id,
              'hire', 'Invented rationale for tests.', 'approved', $2, now()
         from applications a join application_pipeline p on p.application_id = a.id
        where a.id = $1`,
      [id, t.userId('hradmin')],
    );
    await as('hradmin', (s) =>
      moveApplication(s, { applicationId: id, toKind: 'offer' }, { via: 'service' }),
    );
    return id;
  };

  const approveFully = async (requestId: string) => {
    for (let i = 0; i < 6; i++) {
      const rows = await q<{ status: string }>(
        `select status from approval_requests where id = $1`,
        [requestId],
      );
      if (rows[0]!.status === 'approved') return;
      try {
        await as(approver, (s) => approveRequest(s, requestId));
      } catch {
        // the next round
      }
    }
  };

  /** An accepted offer for one application, through the module's own services. The case opens by the hook. */
  const acceptedOffer = async (key: string, options: { esi?: boolean } = {}) => {
    const appId = apps[key]!.id;
    await as(maker, (s) =>
      saveProposal(s, appId, {
        annualPay: INSIDE,
        joiningDate: JOIN,
        validUntil: VALID,
        locationId,
      }),
    );
    const { approvalRequestId, offerId } = await as(maker, (s) => submitProposal(s, appId));
    await approveFully(approvalRequestId);
    const swept = await runLetterSweep(t.client.db, { renderer, ...deps() });
    expect(swept.failed).toBe(0);
    await as(maker, (s) => sendOffer(s, offerId, deps()));
    if (options.esi) {
      // The offered pay of this joiner falls under ESI: the stored breakdown carries the engine's ESI line.
      const { getFieldCipher } = await import('@solarhr/core');
      const { BREAKDOWN_PURPOSE } = await import('@solarhr/module-offers');
      const [row] = await q<{ id: string; enc: string }>(
        `select v.id, v.breakdown_enc as enc from offer_versions v where v.offer_id = $1`,
        [offerId],
      );
      const cipher = getFieldCipher();
      const stored = JSON.parse(
        await cipher.decrypt(row!.enc, { orgId: t.orgId, purpose: BREAKDOWN_PURPOSE }),
      );
      stored.lines.push({
        code: 'esi.employee',
        label: 'payroll.line.esi.employee',
        section: 'statutory',
        effect: 'deduction',
        amount: '15000',
      });
      const enc = await cipher.encrypt(JSON.stringify(stored), {
        orgId: t.orgId,
        purpose: BREAKDOWN_PURPOSE,
      });
      await q(`alter table offer_versions disable trigger offer_versions_guard`);
      await q(`update offer_versions set breakdown_enc = $2 where id = $1`, [row!.id, enc]);
      await q(`alter table offer_versions enable trigger offer_versions_guard`);
    }
    await acceptOffer(
      t.client.db,
      await cand(key),
      { offerId, method: 'typed', typedName: 'Demo Candidate', consentAccepted: true },
      deps(),
    );
    apps[key]!.offerId = offerId;
    return offerId;
  };

  const caseIdOf = async (key: string): Promise<string | null> => {
    const rows = await q<{ id: string }>(
      `select id from onboarding_cases where application_id = $1`,
      [apps[key]!.id],
    );
    return rows[0]?.id ?? null;
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedRecruitmentForTest(t);
    await seedCompensationForTest(t);
    await seedOffersForTest(t);
    await seedOnboardingForTest(t);
    // The financial year starts the month after joining, so the joiner always joins part-way through one.
    await q(`update onboarding_settings set fy_start_month = $1`, [
      (Number(JOIN.slice(5, 7)) % 12) + 1,
    ]);
    storage = await createTestObjectStore();
    locationId = (
      await q<{ id: string }>(
        `select id from locations where org_id = $1 and active order by code limit 1`,
        [t.orgId],
      )
    )[0]!.id;
    renderer = createChromiumPdfRenderer();
    maker = await createStaffWithRole(t, { name: 'Hana Demo-Maker', roleKey: 'hr_executive' });
    approver = await createStaffWithRole(t, { name: 'Anil Demo-Approver', roleKey: 'hr_admin' });
    hr = await createStaffWithRole(t, { name: 'Hari Demo-Desk', roleKey: 'hr_executive' });
    hr2 = await createStaffWithRole(t, { name: 'Hema Demo-Admin', roleKey: 'hr_admin' });
    await Promise.all(
      ['main', 'other', 'esi'].map((k, i) => readyApp(k, `Joiner${i} Demo-Onboard`)),
    );
    await acceptedOffer('main');
    await acceptedOffer('other');
    await acceptedOffer('esi', { esi: true });
  });
  afterAll(async () => {
    await renderer?.close();
    await storage?.cleanup?.();
    await t?.drop();
  });

  it('opens a case when the offer is accepted, with the facts of the offer and a person with no employment', async () => {
    const id = await caseIdOf('main');
    expect(id).not.toBeNull();
    const [row] = await q<Record<string, unknown>>(
      `select *, joining_date::text as jd, due_date::text as dd from onboarding_cases where id = $1`,
      [id],
    );
    expect(row!.status).toBe('open');
    expect(row!.jd).toBe(JOIN);
    expect(row!.dd).toBe(addDays(JOIN, -3));
    const facts = row!.facts as Record<string, unknown>;
    expect(facts.gradeCode).toBe('L6');
    expect(facts.esiApplies).toBe(false);
    expect(facts.joinsMidYear).toBe(true);
    const employments = await q(`select 1 from employments where person_id = $1`, [row!.person_id]);
    expect(employments).toHaveLength(0);
    const [person] = await q<{ user_id: string | null; full_name: string }>(
      `select user_id, full_name from people where id = $1`,
      [row!.person_id],
    );
    expect(person!.user_id).toBeNull();
    // The sections that apply are there; those that wait for an answer are not yet.
    const keys = (
      await q<{ key: string }>(`select key from onboarding_items where case_id = $1`, [id])
    ).map((r) => r.key);
    expect(keys).toContain('personal');
    expect(keys).toContain('doc:pan_card');
    expect(keys).not.toContain('experience');
    expect(keys).not.toContain('esi_declaration');
    expect(keys).not.toContain('doc:relieving_letter');
  });

  it('asks for the ESI declaration only when ESI applies to the offered pay', async () => {
    const withEsi = await caseIdOf('esi');
    const keys = (
      await q<{ key: string }>(`select key from onboarding_items where case_id = $1`, [withEsi])
    ).map((r) => r.key);
    expect(keys).toContain('esi_declaration');
    expect(keys).toContain('doc:insurance_card');
    const view = await getMyCase(t.client.db, await cand('esi'));
    expect(view!.steps.find((s) => s.key === 'statutory')!.items.map((i) => i.key)).toContain(
      'esi_declaration',
    );
    const plain = await getMyCase(t.client.db, await cand('main'));
    expect(plain!.steps.find((s) => s.key === 'statutory')!.items.map((i) => i.key)).not.toContain(
      'esi_declaration',
    );
  });

  it('keeps a person with no employment out of the directory, the search and the palette list', async () => {
    const [row] = await q<{ person_id: string }>(
      `select person_id from onboarding_cases where application_id = $1`,
      [apps.main!.id],
    );
    const personId = row!.person_id;
    for (const who of ['hradmin', 'admin']) {
      const directory = await as(who, (s) => listDirectory(s, {}));
      expect(directory.some((p) => p.personId === personId)).toBe(false);
      expect(
        (await as(who, (s) => searchPeople(s, 'Joiner0', 20))).some((p) => p.personId === personId),
      ).toBe(false);
      expect((await as(who, (s) => peopleNames(s))).some((p) => p.personId === personId)).toBe(
        false,
      );
    }
    // Other people without a position are still listed: only a record made before joining is held back.
    const [pre] = await q(`select 1 from person_pre_joining where person_id = $1`, [personId]);
    expect(pre).toBeDefined();
  });

  it('lets HR see the queue, soonest joining first', async () => {
    const { cases } = await as(hr, (s) => listCases(s, {}));
    const mine = cases.filter((c) =>
      ['Joiner0 Demo-Onboard', 'Joiner1 Demo-Onboard', 'Joiner2 Demo-Onboard'].includes(
        c.candidateName,
      ),
    );
    expect(mine).toHaveLength(3);
    expect(mine[0]!.waitingOn).toBe('candidate');
    expect(mine[0]!.daysToJoining).toBe(30);
    expect(mine[0]!.counts.not_started).toBeGreaterThan(5);
    // Nothing is with HR yet: the "HR" tab holds none of them, the "candidate" tab all of them.
    const ids = new Set(mine.map((c) => c.caseId));
    const inTab = async (waitingOn: 'hr' | 'candidate') =>
      (await as(hr, (s) => listCases(s, { waitingOn }))).cases
        .filter((c) => ids.has(c.caseId))
        .map((c) => c.caseId);
    expect(await inTab('hr')).toEqual([]);
    expect(await inTab('candidate')).toHaveLength(3);
  });

  it('saves the personal step, and the first-job answer decides which documents apply', async () => {
    const actor = await cand('main');
    await saveMySection(t.client.db, actor, 'personal', {
      dateOfBirth: '1995-04-12',
      gender: 'female',
      maritalStatus: 'married',
      dateOfMarriage: '2021-02-14',
      nationality: 'Indian',
      personalEmail: 'main@example.test',
      firstJob: false,
    });
    const view = await getMyCase(t.client.db, actor);
    const keys = view!.steps.flatMap((s) => s.items.map((i) => i.key));
    expect(keys).toContain('experience');
    expect(keys).toContain('doc:relieving_letter');
    expect(keys).toContain('doc:previous_income_statement');
    const section = await getMySection(t.client.db, actor, 'personal');
    expect(section.status).toBe('in_progress');
    expect(section.problems).toEqual([]);
    const sent = await submitMyItem(t.client.db, actor, 'personal');
    expect(sent.status).toBe('submitted');
    // One step is with HR while the candidate has many more to do: the case is in both tabs, and the
    // "Waiting on" column keeps its single answer (the candidate).
    const mainId = (await caseIdOf('main'))!;
    const tab = async (waitingOn: 'hr' | 'candidate') =>
      (await as(hr, (s) => listCases(s, { waitingOn }))).cases.find((c) => c.caseId === mainId);
    expect((await tab('hr'))?.counts.submitted).toBe(1);
    expect((await tab('candidate'))?.waitingOn).toBe('candidate');
    // Marital status "married" asks for the date of marriage.
    await saveMySection(t.client.db, actor, 'personal', {
      dateOfBirth: '1995-04-12',
      gender: 'female',
      maritalStatus: 'married',
      dateOfMarriage: null,
      nationality: 'Indian',
      firstJob: false,
    });
    expect((await getMySection(t.client.db, actor, 'personal')).problems).toEqual([
      'dateOfMarriage',
    ]);
    expect(await codeOf(submitMyItem(t.client.db, actor, 'personal'))).toBe(
      'errors.onboarding.incomplete',
    );
  });

  const identityDraft = (seed: number, consent = true) => ({
    aadhaar: aadhaar(seed),
    pan: pan(seed),
    uan: uan(seed),
    aadhaarConsent: consent,
  });

  it('holds identity numbers as a sealed draft, shows them masked, and refuses Aadhaar without its consent', async () => {
    const actor = await cand('main');
    expect(
      await codeOf(
        saveMySection(t.client.db, actor, 'identity', { aadhaar: aadhaar(11), pan: pan(11) }),
      ),
    ).toBe('errors.onboarding.aadhaarConsent');
    expect(
      await codeOf(
        saveMySection(t.client.db, actor, 'identity', { pan: 'NOTAPAN', aadhaarConsent: true }),
      ),
    ).toBe('errors.onboarding.invalid.pan');
    await saveMySection(t.client.db, actor, 'identity', identityDraft(11));
    const view = (await getMySection(t.client.db, actor, 'identity')).data as {
      numbers: Record<string, { masked: string; state: string } | null>;
      aadhaarConsent: boolean;
    };
    expect(view.aadhaarConsent).toBe(true);
    expect(view.numbers.pan!.state).toBe('draft');
    expect(view.numbers.pan!.masked).not.toContain(pan(11));
    expect(view.numbers.pan!.masked.endsWith(pan(11).slice(-4))).toBe(true);
    expect(JSON.stringify(view)).not.toContain(aadhaar(11));
    const caseId = (await caseIdOf('main'))!;
    const [item] = await q<{ draft_enc: string; draft_meta: unknown }>(
      `select draft_enc, draft_meta from onboarding_items where case_id = $1 and key = 'identity'`,
      [caseId],
    );
    expect(item!.draft_enc).not.toContain(pan(11));
    expect(JSON.stringify(item!.draft_meta)).not.toContain(aadhaar(11));
    expect(JSON.stringify(item!.draft_meta)).not.toContain(pan(11));
    // Nothing reaches the people record, or an approver's inbox, before the item is sent.
    const [personRow] = await q<{ person_id: string }>(
      `select person_id from onboarding_cases where id = $1`,
      [caseId],
    );
    expect(
      await q(`select 1 from person_identifiers where person_id = $1`, [personRow!.person_id]),
    ).toHaveLength(0);
    // The consent is recorded with the wording version and the time.
    const [consent] = await q<{ version: string; accepted_at: Date }>(
      `select w.version, c.accepted_at from onboarding_consents c join onboarding_wordings w on w.id = c.wording_id where c.case_id = $1 and c.kind = 'aadhaar'`,
      [caseId],
    );
    expect(consent!.version).toBe('2024-1');
  });

  it('sends identity and bank: the people module seals the numbers and opens its own approvals', async () => {
    const actor = await cand('main');
    await saveMySection(t.client.db, actor, 'bank', {
      accountHolderName: 'Joiner0 Demo-Onboard',
      bankName: 'Demo Bank',
      branch: 'Pune Main',
      ifsc: IFSC,
      micr: '411000001',
      accountType: 'savings',
      accountNumber: account(11),
    });
    expect(
      await codeOf(
        saveMySection(t.client.db, actor, 'bank', {
          accountHolderName: 'X Demo',
          bankName: 'Demo Bank',
          ifsc: 'BADCODE',
          accountNumber: account(12),
        }),
      ),
    ).toBe('errors.people.badIfsc');
    expect((await submitMyItem(t.client.db, actor, 'identity')).status).toBe('submitted');
    expect((await submitMyItem(t.client.db, actor, 'bank')).status).toBe('submitted');
    const caseId = (await caseIdOf('main'))!;
    const personId = (
      await q<{ person_id: string }>(`select person_id from onboarding_cases where id = $1`, [
        caseId,
      ])
    )[0]!.person_id;
    const ids = await q<{ kind: string; status: string; value_enc: string; value_last4: string }>(
      `select kind, status, value_enc, value_last4 from person_identifiers where person_id = $1 order by kind`,
      [personId],
    );
    expect(ids.map((r) => r.kind)).toEqual(['aadhaar', 'pan', 'uan']);
    for (const row of ids) {
      expect(row.status).toBe('pending');
      expect(row.value_enc).not.toContain(pan(11));
      expect(row.value_enc).not.toContain(aadhaar(11));
    }
    const [bank] = await q<{ status: string; micr: string; account_enc: string }>(
      `select status, micr, account_enc from person_bank_accounts where person_id = $1`,
      [personId],
    );
    expect(bank!.status).toBe('pending');
    expect(bank!.micr).toBe('411000001');
    expect(bank!.account_enc).not.toContain(account(11));
    const approvals = await q<{ entity_type: string; maker_id: string; title: string }>(
      `select entity_type, maker_id, title from approval_requests where entity_id in (select id from person_identifiers where person_id = $1 union select id from person_bank_accounts where person_id = $1)`,
      [personId],
    );
    expect(approvals).toHaveLength(4);
    for (const a of approvals) {
      expect(a.maker_id).toBe(apps.main!.candidate.id);
      expect(a.title).not.toContain(pan(11));
    }
    // Nothing sensitive in the audit log or in any notification.
    const audit = JSON.stringify(
      await q(`select metadata, before, after from audit_log where org_id = $1`, [t.orgId]),
    );
    for (const value of [pan(11), aadhaar(11), account(11), uan(11)])
      expect(audit).not.toContain(value);
    const notes = JSON.stringify(
      await q(`select title, body from notifications where org_id = $1`, [t.orgId]),
    );
    for (const value of [pan(11), aadhaar(11), account(11)]) expect(notes).not.toContain(value);
  });

  it('is not reachable by another candidate: they see no case, cannot read or write a section or a document', async () => {
    const other = await cand('other');
    const mine = await getMyCase(t.client.db, other);
    expect(mine!.caseId).not.toBe(await caseIdOf('main'));
    // The sections are always the caller's own: the other candidate reads their own (empty) data.
    const theirPersonal = (await getMySection(t.client.db, other, 'personal')).data as {
      dateOfBirth: string | null;
    };
    expect(theirPersonal.dateOfBirth).toBeNull();
    // A staff account is not a candidate.
    expect(await codeOf(getMyCase(t.client.db, await t.actor('hradmin')))).toBeDefined();
    // A person with no login has no case.
    const nobody = await createCandidate(t, 'Nobody Demo-Onboard');
    expect(await getMyCase(t.client.db, await nobody.actor())).toBeNull();
    expect(
      await codeOf(
        saveMySection(t.client.db, await nobody.actor(), 'personal', { firstJob: true }),
      ),
    ).toBe('errors.core.notFound');
  });

  // ── the rest of the candidate's steps ────────────────────────────────────────────────────────

  const putFile = async (intentId: string, bytes: Buffer, mediaType: string) => {
    const [intent] = await q<{ storage_key: string }>(
      `select storage_key from document_upload_intents where id = $1`,
      [intentId],
    );
    await storage.store.put(intent!.storage_key, bytes, { contentType: mediaType });
  };
  const upload = async (actor: Actor, key: string, mediaType = 'application/pdf') => {
    const bytes = mediaType === 'application/pdf' ? tinyPdf() : tinyPng();
    const ticket = await requestMyUpload(
      t.client.db,
      actor,
      key,
      {
        fileName: `${key.replace(':', '-')}.${mediaType === 'application/pdf' ? 'pdf' : 'png'}`,
        mediaType,
        sizeBytes: bytes.length,
      },
      deps(),
    );
    await putFile(ticket.intentId, bytes, mediaType);
    return completeMyUpload(t.client.db, actor, key, ticket.intentId, deps());
  };
  const save = (actor: Actor, key: string, data: unknown) =>
    saveMySection(t.client.db, actor, key, data);
  const send = (actor: Actor, key: string) => submitMyItem(t.client.db, actor, key);
  const personalData = (extra: Record<string, unknown> = {}) => ({
    dateOfBirth: '1995-04-12',
    gender: 'female',
    maritalStatus: 'married',
    dateOfMarriage: '2021-02-14',
    nationality: 'Indian',
    personalEmail: 'main@example.test',
    firstJob: false,
    ...extra,
  });

  it('files documents into their items, and a mandatory one may be promised for later (a date from a setting)', async () => {
    const actor = await cand('main');
    const caseId = (await caseIdOf('main'))!;
    const type = await getMyDocumentItem(t.client.db, actor, 'doc:pan_card');
    expect(type.type.allowedMediaTypes).toContain('application/pdf');
    // An item that takes images only refuses a PDF, before anything is sent.
    expect(
      await codeOf(
        requestMyUpload(
          t.client.db,
          actor,
          'doc:photograph',
          { fileName: 'p.pdf', mediaType: 'application/pdf', sizeBytes: 100 },
          deps(),
        ),
      ),
    ).toBe('errors.documents.mediaTypeNotSupported');
    // A PNG sent as a PDF is caught when the object is checked.
    const ticket = await requestMyUpload(
      t.client.db,
      actor,
      'doc:pan_card',
      { fileName: 'pan.pdf', mediaType: 'application/pdf', sizeBytes: tinyPng().length },
      deps(),
    );
    await putFile(ticket.intentId, tinyPng(), 'application/pdf');
    expect(
      await codeOf(completeMyUpload(t.client.db, actor, 'doc:pan_card', ticket.intentId, deps())),
    ).toBe('errors.documents.contentMismatch');
    await upload(actor, 'doc:pan_card');
    await upload(actor, 'doc:aadhaar_card');
    await upload(actor, 'doc:photograph', 'image/png');
    await upload(actor, 'doc:bank_proof');
    await upload(actor, 'doc:address_proof');
    await upload(actor, 'doc:relieving_letter');
    await upload(actor, 'doc:previous_income_statement');
    expect((await send(actor, 'doc:pan_card')).status).toBe('submitted');
    // The file belongs to the case, about the candidate, in the case's entity and department.
    const [doc] = await q<{
      owner_entity_type: string;
      owner_entity_id: string;
      subject_user_id: string;
      legal_entity_id: string | null;
    }>(
      `select d.owner_entity_type, d.owner_entity_id, d.subject_user_id, d.legal_entity_id from onboarding_item_documents l join documents d on d.id = l.document_id join onboarding_items i on i.id = l.item_id where i.case_id = $1 and i.key = 'doc:pan_card'`,
      [caseId],
    );
    expect(doc!.owner_entity_type).toBe('onboarding.case');
    expect(doc!.owner_entity_id).toBe(caseId);
    expect(doc!.subject_user_id).toBe(apps.main!.candidate.id);
    // "To follow" is only for items the checklist allows it for.
    expect(await codeOf(markMyToFollow(t.client.db, actor, 'doc:pan_card'))).toBe(
      'errors.onboarding.toFollowNotAllowed',
    );
    const promised = await markMyToFollow(t.client.db, actor, 'doc:highest_qualification');
    expect(promised.dueDate).toBe(addDays(JOIN, 30));
    const [item] = await q<{ status: string; to_follow_due: string }>(
      `select status, to_follow_due::text from onboarding_items where case_id = $1 and key = 'doc:highest_qualification'`,
      [caseId],
    );
    expect(item).toEqual({ status: 'to_follow', to_follow_due: addDays(JOIN, 30) });
    // Another candidate cannot open this candidate's file by its id.
    const [link] = await q<{ document_id: string }>(
      `select l.document_id from onboarding_item_documents l join onboarding_items i on i.id = l.item_id where i.case_id = $1 and i.key = 'doc:pan_card'`,
      [caseId],
    );
    const { getMyDocumentLink } = await import('./index');
    expect(
      await codeOf(
        getMyDocumentLink(
          t.client.db,
          await cand('other'),
          'doc:pan_card',
          link!.document_id,
          deps(),
        ),
      ),
    ).toBeDefined();
    // The platform's own routes refuse it too: identity documents are read by the candidate and permitted staff only.
    const { getDocument, requestDownload } = await import('@solarhr/core/documents');
    expect(
      await codeOf(
        withScope(t.client.db, await cand('other'), (s) => getDocument(s, link!.document_id)),
      ),
    ).toBeDefined();
    expect(
      await codeOf(
        withScope(t.client.db, await cand('other'), (s) =>
          requestDownload(s, link!.document_id, {}, deps()),
        ),
      ),
    ).toBeDefined();
  });

  const fillRecord = async () => {
    const actor = await cand('main');
    await save(actor, 'personal', personalData());
    await save(actor, 'address', {
      current: { line1: '12 Demo Lane', city: 'Pune', stateCode: 'MH', pincode: '411001' },
      sameAsCurrent: true,
    });
    await save(actor, 'emergency', {
      rows: [
        { fullName: 'Ravi Demo-Onboard', relation: 'father', phone: '9000011111', priority: 1 },
      ],
    });
    await save(actor, 'family', {
      rows: [
        {
          relation: 'father',
          fullName: 'Ravi Demo-Onboard',
          dateOfBirth: '1960-01-01',
          isDependent: false,
        },
        {
          relation: 'spouse',
          fullName: 'Asha Demo-Onboard',
          dateOfBirth: '1996-03-09',
          isDependent: true,
        },
        {
          relation: 'child',
          fullName: 'Mini Demo-Onboard',
          dateOfBirth: '2020-05-05',
          isDependent: true,
        },
      ],
    });
    await save(actor, 'education', {
      rows: [
        {
          level: 'graduate',
          qualification: 'B.E. Electrical',
          institution: 'Demo Institute',
          yearOfPassing: 2017,
        },
      ],
    });
    await save(actor, 'experience', {
      rows: [
        {
          employer: 'Earlier Works Demo',
          designation: 'Technician',
          fromDate: '2017-07-01',
          toDate: '2026-06-30',
        },
      ],
    });
    await save(actor, 'references', {
      rows: [
        { fullName: 'Kavya Demo-Ref', relationship: 'Former manager', phone: '9000022222' },
        { fullName: 'Lalit Demo-Ref', relationship: 'Colleague', phone: '9000033333' },
      ],
    });
    await save(actor, 'declarations', { health: { hasItems: false }, legal: { hasItems: false } });
    await save(actor, 'consents', { accept: ['background_verification', 'data_protection'] });
  };

  it('saves every plain section and lists what is missing before a step can be sent', async () => {
    const actor = await cand('main');
    expect((await getMySection(t.client.db, actor, 'references')).problems).toEqual([
      'twoReferences',
    ]);
    await fillRecord();
    for (const key of [
      'personal',
      'address',
      'emergency',
      'family',
      'education',
      'experience',
      'references',
      'declarations',
      'consents',
    ]) {
      expect((await getMySection(t.client.db, actor, key)).problems, key).toEqual([]);
    }
    expect((await send(actor, 'personal')).status).toBe('submitted');
    // A recorded item that HR does not decide is accepted when the candidate sends it.
    expect((await send(actor, 'consents')).status).toBe('accepted');
    for (const key of [
      'address',
      'emergency',
      'family',
      'education',
      'experience',
      'references',
      'declarations',
    ]) {
      expect((await send(actor, key)).status, key).toBe('submitted');
    }
    // What they agreed to can be read again, as it was worded then.
    const agreed = await getMyAgreement(t.client.db, actor, 'background_verification');
    expect(agreed.version).toBe('2024-1');
    expect(agreed.body).toContain('verification agency');
    // A later wording does not change what they agreed to.
    await as(approver, async (s) => {
      const { addWording } = await import('./index');
      await addWording(s, {
        kind: 'background_verification',
        version: '2025-1',
        title: 'New wording',
        body: 'A new and different wording of the consent for tests.',
        effectiveFrom: addDays(TODAY, 1),
      });
    });
    expect((await getMyAgreement(t.client.db, actor, 'background_verification')).version).toBe(
      '2024-1',
    );
  });

  it('picks nominees from the family already entered, adds anyone new to the family list, and refuses shares that do not total 100 % or a minor without a guardian', async () => {
    const actor = await cand('main');
    const caseId = (await caseIdOf('main'))!;
    const family = (
      (await getMySection(t.client.db, actor, 'family')).data as {
        rows: { id: string; relation: string; fullName: string }[];
      }
    ).rows;
    const id = (relation: string) => family.find((f) => f.relation === relation)!.id;
    const pick = (familyId: string, shareBp: number, extra: Record<string, unknown> = {}) => ({
      familyId,
      shareBp,
      ...extra,
    });
    expect(
      await codeOf(
        save(actor, 'gratuity_nomination', {
          nominees: [pick(id('father'), 6000), pick(id('spouse'), 3999)],
        }),
      ),
    ).toBe('errors.onboarding.nomination_total');
    expect(
      await codeOf(save(actor, 'gratuity_nomination', { nominees: [pick(id('child'), 10000)] })),
    ).toBe('errors.onboarding.nomination_minor_without_guardian');
    // A family member that is not in the list, or typed text in place of one, is refused.
    expect(
      await codeOf(
        save(actor, 'gratuity_nomination', {
          nominees: [pick('00000000-0000-4000-8000-000000000009', 10000)],
        }),
      ),
    ).toBe('errors.onboarding.badDependant');
    expect(
      await codeOf(
        save(actor, 'gratuity_nomination', {
          nominees: [{ fullName: 'Typed Again', relation: 'father', shareBp: 10000 }],
        }),
      ),
    ).toBeDefined();
    await save(actor, 'gratuity_nomination', {
      nominees: [
        pick(id('spouse'), 6667),
        pick(id('child'), 3333, { guardianName: 'Asha Demo-Onboard', guardianRelation: 'mother' }),
      ],
    });
    // Someone else is added to the nominations and to the family list in one go.
    const before = family.length;
    await save(actor, 'pf_nomination', {
      nominees: [
        pick(id('father'), 5000),
        {
          newMember: {
            fullName: 'Tara Demo-Sister',
            relation: 'sister',
            dateOfBirth: '1999-09-09',
          },
          shareBp: 5000,
        },
      ],
      pension: [{ fullName: 'Asha Demo-Onboard', relation: 'spouse', dateOfBirth: '1996-03-09' }],
    });
    const after = (
      (await getMySection(t.client.db, actor, 'family')).data as { rows: { fullName: string }[] }
    ).rows;
    expect(after).toHaveLength(before + 1);
    expect(after.some((r) => r.fullName === 'Tara Demo-Sister')).toBe(true);
    // Naming the same person again does not add a second row.
    await save(actor, 'pf_nomination', {
      nominees: [
        pick(id('father'), 5000),
        { newMember: { fullName: 'tara demo-sister', relation: 'sister' }, shareBp: 5000 },
      ],
      pension: [{ fullName: 'Asha Demo-Onboard', relation: 'spouse', dateOfBirth: '1996-03-09' }],
    });
    expect(
      ((await getMySection(t.client.db, actor, 'family')).data as { rows: unknown[] }).rows,
    ).toHaveLength(before + 1);
    const personId = (
      await q<{ person_id: string }>(
        `select person_id from onboarding_cases where application_id = $1`,
        [apps.main!.id],
      )
    )[0]!.person_id;
    const rows = await q<{
      nomination_type: string;
      share_bp: number;
      guardian_name: string | null;
      full_name: string;
    }>(
      `select nomination_type, share_bp, guardian_name, full_name from person_nominees where person_id = $1 and effective_to is null order by nomination_type, share_bp`,
      [personId],
    );
    expect(
      rows.filter((r) => r.nomination_type === 'gratuity').reduce((n, r) => n + r.share_bp, 0),
    ).toBe(10000);
    expect(rows.find((r) => r.share_bp === 3333)).toMatchObject({
      guardian_name: 'Asha Demo-Onboard',
      full_name: 'Mini Demo-Onboard',
    });
    expect(
      await q(
        `select 1 from person_nomination_members where person_id = $1 and kind = 'pension' and effective_to is null`,
        [personId],
      ),
    ).toHaveLength(1);
    // Put the family list back as it was for what follows.
    await save(actor, 'family', {
      rows: (
        (await getMySection(t.client.db, actor, 'family')).data as {
          rows: Record<string, unknown>[];
        }
      ).rows.filter((r) => r.fullName !== 'Tara Demo-Sister'),
    });
    await save(actor, 'pf_nomination', {
      nominees: [pick(id('father'), 5000), pick(id('spouse'), 5000)],
      pension: [{ fullName: 'Asha Demo-Onboard', relation: 'spouse', dateOfBirth: '1996-03-09' }],
    });
    // Changing the family put the step back with the candidate: it is sent again.
    expect((await getMySection(t.client.db, actor, 'family')).status).toBe('in_progress');
    await send(actor, 'family');
    // When HR has accepted the family step, someone new cannot be added from here: the message says what
    // is locked, and nothing is half-saved (the nominees and the family list stay as they were).
    const nomineesNow = () =>
      q(
        `select nomination_type, full_name, share_bp from person_nominees where person_id = $1 and effective_to is null order by nomination_type, full_name`,
        [personId],
      );
    const kept = await nomineesNow();
    await as(hr, (s) => decideItem(s, caseId, 'family', { decision: 'accept' }));
    expect(
      await codeOf(
        save(actor, 'pf_nomination', {
          nominees: [
            pick(id('father'), 5000),
            { newMember: { fullName: 'Uma Demo-Aunt', relation: 'aunt' }, shareBp: 5000 },
          ],
          pension: [],
        }),
      ),
    ).toBe('errors.onboarding.familyLocked');
    expect(
      await codeOf(
        save(actor, 'gratuity_nomination', {
          nominees: [
            { newMember: { fullName: 'Uma Demo-Aunt', relation: 'aunt' }, shareBp: 10000 },
          ],
        }),
      ),
    ).toBe('errors.onboarding.familyLocked');
    expect(await nomineesNow()).toEqual(kept);
    expect(
      ((await getMySection(t.client.db, actor, 'family')).data as { rows: unknown[] }).rows,
    ).toHaveLength(before);
    // Someone who is already on the list is not "new": picking, or naming them again, still works.
    const spouse = family.find((f) => f.relation === 'spouse')!;
    await save(actor, 'pf_nomination', {
      nominees: [
        pick(id('father'), 5000),
        { newMember: { fullName: spouse.fullName, relation: 'spouse' }, shareBp: 5000 },
      ],
      pension: [{ fullName: 'Asha Demo-Onboard', relation: 'spouse', dateOfBirth: '1996-03-09' }],
    });
  });

  it('makes each declaration from the record, previews it, has the candidate sign it, and asks again when the data changes', async () => {
    const actor = await cand('main');
    await save(actor, 'pf_declaration', {
      relativeName: 'Ravi Demo-Onboard',
      relativeRelation: 'father',
      previousMember: true,
      previousAccount: 'MHPUN0000000123',
      previousEstablishment: 'Earlier Works Demo',
      dateOfLeaving: '2026-06-30',
      pensionWithdrawn: false,
      internationalWorker: false,
    });
    // An item with a form cannot be sent without signing it.
    expect((await getMySection(t.client.db, actor, 'pf_declaration')).problems).toEqual([
      'formNotSigned',
    ]);
    const preview = await previewMyForm(t.client.db, actor, 'pf_declaration');
    expect(preview.html).toContain('Provident fund declaration');
    expect(preview.html).toContain('Joiner0 Demo-Onboard');
    expect(preview.html).toContain('MHPUN0000000123');
    const first = await prepareMyForm(t.client.db, actor, 'pf_declaration');
    expect(first.renderState).toBe('queued');
    // Signing waits for the worker to make the PDF.
    expect(
      await codeOf(
        signMyForm(
          t.client.db,
          actor,
          'pf_declaration',
          { method: 'typed', typedName: 'Joiner0 Demo-Onboard', consentAccepted: true },
          deps(),
        ),
      ),
    ).toBe('errors.onboarding.formNotReady');
    expect((await runFormSweep(t.client.db, { renderer, ...deps() })).ready).toBe(1);
    // Asking again with the same data reuses the form.
    const again = await prepareMyForm(t.client.db, actor, 'pf_declaration');
    expect(again.id).toBe(first.id);
    expect(again.renderState).toBe('ready');
    const signed = await signMyForm(
      t.client.db,
      actor,
      'pf_declaration',
      { method: 'typed', typedName: 'Joiner0 Demo-Onboard', consentAccepted: true },
      deps(),
    );
    expect(signed.signedAt).toBeTruthy();
    const [sig] = await q<{ signer_user_id: string }>(
      `select s.signer_user_id from signatures s join onboarding_forms f on f.signing_request_id = s.request_id where f.id = $1`,
      [first.id],
    );
    expect(sig!.signer_user_id).toBe(apps.main!.candidate.id);
    expect((await getMySection(t.client.db, actor, 'pf_declaration')).status).toBe('submitted');
    expect((await getMyFormLink(t.client.db, actor, 'pf_declaration', deps())).url).toBeTruthy();
    // The data changes after signing: the signature no longer covers it, and the form is made again.
    await save(actor, 'address', {
      current: { line1: '14 Demo Lane', city: 'Pune', stateCode: 'MH', pincode: '411001' },
      sameAsCurrent: true,
    });
    const after = (await getMySection(t.client.db, actor, 'pf_declaration')).data as {
      form: { stale: boolean };
    };
    expect(after.form).toBeDefined();
    const status = await getMySection(t.client.db, actor, 'pf_declaration');
    expect(status.status).toBe('in_progress');
    expect(status.problems).toEqual(['formNotSigned']);
    const [oldForm] = await q<{ superseded: boolean }>(
      `select superseded from onboarding_forms where id = $1`,
      [first.id],
    );
    expect(oldForm!.superseded).toBe(true);
    // A form is signed only by the candidate it belongs to.
    expect(await codeOf(prepareMyForm(t.client.db, await cand('other'), 'pf_declaration'))).toBe(
      'errors.onboarding.incomplete',
    );
    // Sign everything again, plus the other two forms.
    for (const kind of ['pf_declaration', 'pf_nomination', 'gratuity_nomination'] as const) {
      await prepareMyForm(t.client.db, actor, kind);
    }
    await runFormSweep(t.client.db, { renderer, ...deps() });
    for (const kind of ['pf_declaration', 'pf_nomination', 'gratuity_nomination'] as const) {
      await signMyForm(
        t.client.db,
        actor,
        kind,
        { method: 'typed', typedName: 'Joiner0 Demo-Onboard', consentAccepted: true },
        deps(),
      );
      expect((await getMySection(t.client.db, actor, kind)).status).toBe('submitted');
    }
    const keys = (await getMyCase(t.client.db, actor))!.steps.flatMap((s) =>
      s.items.map((i) => i.key),
    );
    expect(keys).not.toContain('esi_declaration');
  });

  it('keeps tax amounts sealed, masked for HR, and hands them to the tax package only with a reveal that is logged', async () => {
    const actor = await cand('main');
    expect(await codeOf(save(actor, 'tax', { regime: 'nonsense', heads: {} }))).toBe(
      'errors.onboarding.badRegime',
    );
    const view0 = (await getMySection(t.client.db, actor, 'tax')).data as {
      regimes: string[];
      defaultRegime: string;
    };
    expect(view0.regimes.length).toBeGreaterThan(0);
    const other = view0.regimes.find((r) => r !== view0.defaultRegime) ?? view0.defaultRegime;
    // A head the chosen regime does not allow is refused.
    expect(
      await codeOf(
        save(actor, 'tax', { regime: view0.defaultRegime, heads: { rent: '15000000' } }),
      ),
    ).toBeDefined();
    void other;
    await save(actor, 'tax', {
      regime: 'old',
      heads: { savings: '15000000', rent: '24000000' },
      hasPreviousEmployer: true,
      previous: { employerName: 'Earlier Works Demo', income: '30000000', taxDeducted: '2500000' },
    });
    // A section read carries no amounts; the person's own figures come through a separate call.
    expect(JSON.stringify((await getMySection(t.client.db, actor, 'tax')).data)).not.toContain(
      '15000000',
    );
    const own = (await getMyTaxAmounts(t.client.db, actor)) as unknown as {
      heads: { key: string; paise: string | null }[];
      previous: { income: string } | null;
    };
    expect(own.heads.find((h) => h.key === 'savings')!.paise).toBe('15000000');
    expect(own.previous!.income).toBe('30000000');
    const caseId = (await caseIdOf('main'))!;
    const [row] = await q<{ heads_enc: string; previous_enc: string }>(
      `select heads_enc, previous_enc from onboarding_tax where case_id = $1`,
      [caseId],
    );
    expect(row!.heads_enc).not.toContain('15000000');
    expect(row!.previous_enc).not.toContain('30000000');
    // HR sees that figures exist, not the figures.
    const desk = await as(hr, (s) => getItemDetail(s, caseId, 'tax'));
    const hrView = desk.section!.data as {
      heads: { key: string; paise: string | null; declared: boolean }[];
      amountsVisible: boolean;
    };
    expect(hrView.amountsVisible).toBe(false);
    expect(hrView.heads.find((h) => h.key === 'savings')).toMatchObject({
      paise: null,
      declared: true,
    });
    expect(JSON.stringify(desk)).not.toContain('15000000');
    expect((await send(actor, 'tax')).status).toBe('submitted');
    const personId = (
      await q<{ person_id: string }>(`select person_id from onboarding_cases where id = $1`, [
        caseId,
      ])
    )[0]!.person_id;
    // Reading the amounts needs the salary reveal permission; every read is audited first.
    expect(await codeOf(as(hr, (s) => joiningTaxDeclaration(s, personId)))).toBe(
      'errors.core.accessDenied',
    );
    // Someone who may read cases and reveal pay gets the figures, as bigint paise, and the read is on record first.
    await q(
      `insert into roles (org_id, key, name) values ($1, 'tax_reader', 'Tax reader (test)')`,
      [t.orgId],
    );
    await q(
      `insert into role_permissions (org_id, role_id, permission) select $1, id, p from roles, unnest(array['onboarding.case.read','sensitive.salary.reveal']) as p where key = 'tax_reader' and org_id = $1`,
      [t.orgId],
    );
    const taxReader = await createStaffWithRole(t, {
      name: 'Tara Demo-Tax',
      roleKey: 'tax_reader',
    });
    const declared = await as(taxReader, (s) =>
      joiningTaxDeclaration(s, personId, { reason: 'Setting up tax for the joiner.' }),
    );
    expect(declared!.regime).toBe('old');
    expect(declared!.heads.savings).toBe(15000000n);
    expect(declared!.previousEmployer).toMatchObject({
      incomePaise: 30000000n,
      taxDeductedPaise: 2500000n,
    });
    expect(declared!.joinsMidYear).toBe(true);
    // The declaration is for the tax year of the joining date (the income-tax pack's year then).
    const joined = (
      await q<{ joining_date: string }>(
        `select to_char(joining_date, 'YYYY-MM-DD') as joining_date from onboarding_cases where id = $1`,
        [caseId],
      )
    )[0]!.joining_date;
    expect(declared!.joiningDate).toBe(joined);
    expect(declared!.taxYear).not.toBeNull();
    expect(declared!.taxYear!.start <= joined && joined <= declared!.taxYear!.end).toBe(true);
    expect(declared!.taxYear!.label).toMatch(/^\d{4}-\d{2}$/);
    // The year alone, for the run's checks: no amount, so nothing is revealed or audited.
    const years = await as(taxReader, (s) => joiningDeclarationYears(s, [personId]));
    expect(years.get(personId)).toEqual(declared!.taxYear);
    const reveals = await q<{ metadata: { reason: string } }>(
      `select metadata from audit_log where action = 'reveal' and entity_type = 'onboarding.tax' and actor_user_id = $1`,
      [taxReader.id],
    );
    expect(reveals).toHaveLength(1);
    expect(JSON.stringify(reveals)).not.toContain('15000000');
  });

  it('records the insurance choice from the family already entered, within who the rules allow', async () => {
    const actor = await cand('main');
    const family = (
      (await getMySection(t.client.db, actor, 'insurance')).data as {
        members: { id: string; relation: string; eligible: boolean }[];
      }
    ).members;
    expect(family.find((m) => m.relation === 'father')!.eligible).toBe(true);
    expect(family.find((m) => m.relation === 'spouse')!.eligible).toBe(true);
    const spouse = family.find((m) => m.relation === 'spouse')!.id;
    const child = family.find((m) => m.relation === 'child')!.id;
    await as(approver, async (s) => {
      const { saveInsuranceRule } = await import('./index');
      await saveInsuranceRule(s, {
        relation: 'father',
        label: 'Father',
        maxAgeYears: 50,
        maxCount: 1,
        effectiveFrom: TODAY,
      });
    });
    const father = family.find((m) => m.relation === 'father')!.id;
    expect(
      await codeOf(
        save(actor, 'insurance', {
          coverSelf: true,
          coveredFamilyIds: [father],
          nomineeFamilyId: spouse,
        }),
      ),
    ).toBe('errors.onboarding.coverNotAllowed');
    await save(actor, 'insurance', {
      coverSelf: true,
      coveredFamilyIds: [spouse, child],
      nomineeFamilyId: spouse,
    });
    expect((await send(actor, 'insurance')).status).toBe('submitted');
    const personId = (
      await q<{ person_id: string }>(
        `select person_id from onboarding_cases where application_id = $1`,
        [apps.main!.id],
      )
    )[0]!.person_id;
    const election = await as(hr, (s) => insuranceElection(s, personId));
    expect(election!.covered.map((c) => c.relation).sort()).toEqual(['child', 'spouse']);
    expect(election!.nominee.name).toBe('Asha Demo-Onboard');
    void startCase;
    void cancelCase;
  });

  // ── the desk ────────────────────────────────────────────────────────────────────────────────

  it('shows a case with its items, who entered them and who may decide them', async () => {
    const caseId = (await caseIdOf('main'))!;
    const view = await as(hr, (s) => getCaseView(s, caseId));
    expect(view.summary.candidateName).toBe('Joiner0 Demo-Onboard');
    expect(view.summary.waitingOn).toBe('candidate'); // the to-follow item is fine, but others are not started yet
    const personal = view.items.find((i) => i.key === 'personal')!;
    expect(personal.status).toBe('submitted');
    expect(personal.enteredByName).toBe('Joiner0 Demo-Onboard');
    expect(personal.canDecide).toBe(true);
    expect(view.items.find((i) => i.key === 'consents')!.status).toBe('accepted');
    expect(view.events.some((e) => e.kind === 'submitted')).toBe(true);
    // A caller without the permission sees nothing of it.
    expect(await codeOf(as('employee', (s) => getCaseView(s, caseId)))).toBeDefined();
  });

  it('accepts and sends back with a reason; the candidate fixes only that item and sends it again', async () => {
    const caseId = (await caseIdOf('main'))!;
    const actor = await cand('main');
    expect(
      (await as(hr, (s) => decideItem(s, caseId, 'personal', { decision: 'accept' }))).status,
    ).toBe('accepted');
    // A reason is needed to send something back.
    expect(
      await codeOf(as(hr, (s) => decideItem(s, caseId, 'doc:pan_card', { decision: 'reject' }))),
    ).toBe('errors.onboarding.reasonRequired');
    expect(
      (
        await as(hr, (s) =>
          decideItem(s, caseId, 'doc:pan_card', {
            decision: 'reject',
            reason: 'The photo of the card is blurred.',
          }),
        )
      ).status,
    ).toBe('rejected');
    const returned = await getMySection(t.client.db, actor, 'personal');
    expect(returned.status).toBe('accepted');
    const view = await getMyCase(t.client.db, actor);
    const pan = view!.steps.flatMap((st) => st.items).find((i) => i.key === 'doc:pan_card')!;
    expect(pan.status).toBe('rejected');
    expect(pan.returnReason).toBe('The photo of the card is blurred.');
    expect(view!.nextStep).toBe('documents');
    // An accepted item is locked.
    expect(await codeOf(save(actor, 'personal', personalData({ nationality: 'Other' })))).toBe(
      'errors.onboarding.itemLocked',
    );
    // A rejected item cannot be sent unchanged.
    expect(await codeOf(send(actor, 'doc:pan_card'))).toBe('errors.onboarding.itemNotOpen');
    await upload(actor, 'doc:pan_card');
    expect((await send(actor, 'doc:pan_card')).status).toBe('submitted');
    const files = (await getMyDocumentItem(t.client.db, actor, 'doc:pan_card')).files;
    expect(files).toHaveLength(2); // the first upload and the one that replaced it
    expect(files.filter((f) => f.current)).toHaveLength(1);
    expect(
      (await as(hr, (s) => decideItem(s, caseId, 'doc:pan_card', { decision: 'accept' }))).status,
    ).toBe('accepted');
    const history = await q<{ kind: string; reason: string | null }>(
      `select e.kind, e.reason from onboarding_events e join onboarding_items i on i.id = e.item_id where i.case_id = $1 and i.key = 'doc:pan_card' order by e.created_at`,
      [caseId],
    );
    expect(history.map((h) => h.kind)).toContain('rejected');
    expect(history.find((h) => h.kind === 'rejected')!.reason).toBe(
      'The photo of the card is blurred.',
    );
    // Every decision is in the audit log with the person who made it.
    const audits = await q<{ action: string; actor_id: string }>(
      `select action, actor_user_id as actor_id from audit_log where entity_type = 'onboarding.item' and action in ('onboarding.item.accepted','onboarding.item.rejected')`,
    );
    expect(audits.length).toBeGreaterThanOrEqual(3);
    expect(audits.every((a) => a.actor_id === hr.id)).toBe(true);
  });

  it('asks HR to have seen the original where the checklist asks for it', async () => {
    const caseId = (await caseIdOf('main'))!;
    const actor = await cand('main');
    // The qualification was promised for later; the candidate now uploads it, and HR must see the original.
    await upload(actor, 'doc:highest_qualification');
    expect((await send(actor, 'doc:highest_qualification')).status).toBe('submitted');
    expect(
      await codeOf(
        as(hr, (s) => decideItem(s, caseId, 'doc:highest_qualification', { decision: 'accept' })),
      ),
    ).toBe('errors.onboarding.originalNotSeen');
    await as(hr, (s) => markOriginalSeen(s, caseId, 'doc:highest_qualification'));
    expect(
      (
        await as(hr, (s) =>
          decideItem(s, caseId, 'doc:highest_qualification', { decision: 'accept' }),
        )
      ).status,
    ).toBe('accepted');
    // "Original seen" is only for items that ask for it.
    expect(await codeOf(as(hr, (s) => markOriginalSeen(s, caseId, 'doc:pan_card')))).toBe(
      'errors.onboarding.originalNotAsked',
    );
  });

  it('decides identity numbers and bank accounts through the people approval: an approver who is not the maker', async () => {
    const caseId = (await caseIdOf('main'))!;
    const detail = await as(hr, (s) => getItemDetail(s, caseId, 'identity'));
    expect(detail.approvals.map((a) => a.kind).sort()).toEqual(['aadhaar', 'pan', 'uan']);
    expect(detail.approvals.every((a) => a.state === 'pending' && /^••••/.test(a.masked))).toBe(
      true,
    );
    // The executive is no approver of this workflow: the engine refuses, the item stays as it is.
    expect(
      await codeOf(as(hr, (s) => decideItem(s, caseId, 'identity', { decision: 'accept' }))),
    ).toBe('errors.approvals.notAnApprover');
    expect((await getMySection(t.client.db, await cand('main'), 'identity')).status).toBe(
      'submitted',
    );
    // The full number is shown only on request, with a reason, under the viewer's own reveal permission.
    expect(
      await codeOf(
        as('employee', (s) =>
          revealSealed(s, caseId, {
            recordId: detail.approvals[0]!.recordId,
            reason: 'Comparing with the card.',
          }),
        ),
      ),
    ).toBeDefined();
    expect(
      await codeOf(
        as('hradmin', (s) =>
          revealSealed(s, caseId, { recordId: detail.approvals[0]!.recordId, reason: 'x' }),
        ),
      ),
    ).toBe('errors.onboarding.reasonRequired');
    const panRecord = detail.approvals.find((a) => a.kind === 'pan')!;
    const revealed = await as('hradmin', (s) =>
      revealSealed(s, caseId, { recordId: panRecord.recordId, reason: 'Comparing with the card.' }),
    );
    expect(revealed.value).toBe(pan(11));
    const [log] = await q<{ metadata: Record<string, string> }>(
      `select metadata from audit_log where action = 'reveal' and entity_id = (select person_id::text from onboarding_cases where id = $1)`,
      [caseId],
    );
    expect(log!.metadata.reason).toBe('Comparing with the card.');
    expect(JSON.stringify(log)).not.toContain(pan(11));
    // A second person, who is an approver, decides both items.
    expect(
      (await as(hr2, (s) => decideItem(s, caseId, 'identity', { decision: 'accept' }))).status,
    ).toBe('accepted');
    expect(
      (await as(hr2, (s) => decideItem(s, caseId, 'bank', { decision: 'accept' }))).status,
    ).toBe('accepted');
    const [personRow] = await q<{ person_id: string }>(
      `select person_id from onboarding_cases where id = $1`,
      [caseId],
    );
    const ids = await q<{ status: string }>(
      `select status from person_identifiers where person_id = $1`,
      [personRow!.person_id],
    );
    expect(ids.every((r) => r.status === 'active')).toBe(true);
    expect(
      (
        await q<{ status: string }>(
          `select status from person_bank_accounts where person_id = $1`,
          [personRow!.person_id],
        )
      )[0]!.status,
    ).toBe('active');
  });

  it('sends a rejected sealed item back through the approval, and the candidate enters it again', async () => {
    const caseId = (await caseIdOf('other'))!;
    const actor = await cand('other');
    await save(
      actor,
      'personal',
      personalData({ firstJob: true, maritalStatus: 'single', dateOfMarriage: null }),
    );
    await save(actor, 'identity', { aadhaar: aadhaar(21), pan: pan(21), aadhaarConsent: true });
    await send(actor, 'identity');
    expect(
      (
        await as(hr2, (s) =>
          decideItem(s, caseId, 'identity', {
            decision: 'reject',
            reason: 'The PAN does not match the card.',
          }),
        )
      ).status,
    ).toBe('rejected');
    const personId = (
      await q<{ person_id: string }>(`select person_id from onboarding_cases where id = $1`, [
        caseId,
      ])
    )[0]!.person_id;
    expect(
      (
        await q<{ status: string }>(`select status from person_identifiers where person_id = $1`, [
          personId,
        ])
      ).every((r) => r.status === 'rejected'),
    ).toBe(true);
    const view = (await getMySection(t.client.db, actor, 'identity')).data as {
      numbers: Record<string, unknown>;
    };
    expect(view.numbers.pan).toBeNull();
    await save(actor, 'identity', { aadhaar: aadhaar(21), pan: pan(22), aadhaarConsent: true });
    expect((await send(actor, 'identity')).status).toBe('submitted');
    expect(
      (await as(hr2, (s) => decideItem(s, caseId, 'identity', { decision: 'accept' }))).status,
    ).toBe('accepted');
    const rows = await q<{ status: string; kind: string }>(
      `select status, kind from person_identifiers where person_id = $1 and status = 'active'`,
      [personId],
    );
    expect(rows.map((r) => r.kind).sort()).toEqual(['aadhaar', 'pan']);
  });

  it('refuses an item to the person who entered it: HR filling for the candidate needs a different person to accept', async () => {
    const caseId = (await caseIdOf('other'))!;
    await as(hr, (s) =>
      assistedSave(s, caseId, 'address', {
        current: { line1: '5 Assisted Road', city: 'Pune', stateCode: 'MH', pincode: '411002' },
        sameAsCurrent: true,
      }),
    );
    expect((await as(hr, (s) => assistedSubmit(s, caseId, 'address'))).status).toBe('submitted');
    const [item] = await q<{ entered_by: string; entered_via: string }>(
      `select entered_by, entered_via from onboarding_items where case_id = $1 and key = 'address'`,
      [caseId],
    );
    expect(item).toEqual({ entered_by: hr.id, entered_via: 'hr' });
    const view = await as(hr, (s) => getCaseView(s, caseId));
    expect(view.items.find((i) => i.key === 'address')).toMatchObject({
      mine: true,
      canDecide: false,
      enteredVia: 'hr',
    });
    expect(
      await codeOf(as(hr, (s) => decideItem(s, caseId, 'address', { decision: 'accept' }))),
    ).toBe('errors.onboarding.makerCannotAccept');
    expect(
      (await as(hr2, (s) => decideItem(s, caseId, 'address', { decision: 'accept' }))).status,
    ).toBe('accepted');
    // The audit trail names HR as the one who entered it.
    expect(
      (
        await q(
          `select 1 from audit_log where action = 'onboarding.case.assisted_save' and actor_user_id = $1`,
          [hr.id],
        )
      ).length,
    ).toBeGreaterThan(0);
    // A consent HR records on the candidate's behalf is not accepted by the same person either.
    await as(hr, (s) =>
      assistedSave(s, caseId, 'consents', {
        accept: ['background_verification', 'data_protection'],
      }),
    );
    expect((await as(hr, (s) => assistedSubmit(s, caseId, 'consents'))).status).toBe('submitted');
    expect(
      await codeOf(as(hr, (s) => decideItem(s, caseId, 'consents', { decision: 'accept' }))),
    ).toBe('errors.onboarding.makerCannotAccept');
  });

  it('reopens a step with a reason and the candidate is told; the step returns to them', async () => {
    const caseId = (await caseIdOf('main'))!;
    const actor = await cand('main');
    expect(
      await codeOf(as(hr, (s) => reopen(s, caseId, { scope: 'step', key: 'contact', reason: '' }))),
    ).toBe('errors.onboarding.reasonRequired');
    const result = await as(hr, (s) =>
      reopen(s, caseId, {
        scope: 'step',
        key: 'contact',
        reason: 'Please confirm the new address.',
      }),
    );
    expect(result.reopened.sort()).toEqual(['address', 'emergency']);
    const view = await getMyCase(t.client.db, actor);
    expect(view!.reopenReason).toBe('Please confirm the new address.');
    expect(view!.steps.find((st) => st.key === 'contact')!.status).toBe('needs_attention');
    expect(view!.nextStep).toBe('contact');
    const note = await q<{ title: string; body: string }>(
      `select n.title, n.body from notifications n where n.user_id = $1 and n.event_key = 'onboarding.case.reopened'`,
      [apps.main!.candidate.id],
    );
    expect(note).toHaveLength(1);
    expect(note[0]!.body).not.toContain('Please confirm');
    // The candidate fixes and sends only those.
    await save(actor, 'address', {
      current: { line1: '14 Demo Lane', city: 'Pune', stateCode: 'MH', pincode: '411001' },
      sameAsCurrent: true,
    });
    await save(actor, 'emergency', {
      rows: [
        { fullName: 'Ravi Demo-Onboard', relation: 'father', phone: '9000011111', priority: 1 },
      ],
    });
    await send(actor, 'address');
    await send(actor, 'emergency');
    expect((await getMyCase(t.client.db, actor))!.status).toBe('open');
  });

  it('verifies the case when every applicable item is accepted, fires the hook once and says so for joining', async () => {
    const caseId = (await caseIdOf('main'))!;
    const actor = await cand('main');
    const fired: OnboardingVerified[] = [];
    registerOnboardingVerifiedHook(async (_s, event) => {
      fired.push(event);
    });
    // Send what is still waiting on the candidate (the last documents), then accept everything.
    for (const key of [
      'doc:aadhaar_card',
      'doc:photograph',
      'doc:bank_proof',
      'doc:address_proof',
      'doc:relieving_letter',
      'doc:previous_income_statement',
    ]) {
      await send(actor, key);
    }
    let view = await as(hr, (s) => getCaseView(s, caseId));
    const left = view.items
      .filter((i) => i.mandatory && i.status === 'not_started')
      .map((i) => i.key);
    expect(left).toEqual([]);
    expect(view.summary.status).toBe('in_review');
    expect(
      (await as(hr, (s) => listCases(s, { waitingOn: 'hr' }))).cases.some(
        (c) => c.caseId === caseId,
      ),
    ).toBe(true);
    expect((await as(hr, (s) => onboardingStatusFor(s, apps.main!.id)))!.verified).toBe(false);
    for (let round = 0; round < 3; round++) {
      view = await as(hr, (s) => getCaseView(s, caseId));
      const waiting = view.items.filter((i) => i.status === 'submitted');
      if (waiting.length === 0) break;
      for (const item of waiting) {
        await as(hr2, (s) => decideItem(s, caseId, item.key, { decision: 'accept' })).catch(
          async (error) => {
            // An original must be seen first.
            if ((error as { code?: string }).code === 'errors.onboarding.originalNotSeen') {
              await as(hr2, (s) => markOriginalSeen(s, caseId, item.key));
              await as(hr2, (s) => decideItem(s, caseId, item.key, { decision: 'accept' }));
            } else throw error;
          },
        );
      }
    }
    view = await as(hr, (s) => getCaseView(s, caseId));
    expect(
      view.items.filter(
        (i) =>
          i.status !== 'accepted' &&
          i.status !== 'to_follow' &&
          (i.mandatory || i.status !== 'not_started'),
      ),
    ).toEqual([]);
    expect(view.summary.status).toBe('verified');
    expect(fired).toHaveLength(1);
    expect(fired[0]!.applicationId).toBe(apps.main!.id);
    const status = await as(hr, (s) => onboardingStatusFor(s, apps.main!.id));
    expect(status!.verified).toBe(true);
    expect(status!.personId).toBe(fired[0]!.personId);
    expect(status!.itemsAccepted).toBeGreaterThan(10);
    const verifiedAudit = await q(
      `select 1 from audit_log where action = 'onboarding.case.status' and entity_id = $1 and after->>'status' = 'verified'`,
      [caseId],
    );
    expect(verifiedAudit).toHaveLength(1);
    // A reopened item takes the case out of "verified" again, and verifying twice fires the hook twice (once each time).
    await as(hr, (s) =>
      reopen(s, caseId, {
        scope: 'item',
        key: 'personal',
        reason: 'Date of birth needs a second look.',
      }),
    );
    expect((await as(hr, (s) => onboardingStatusFor(s, apps.main!.id)))!.verified).toBe(false);
    void startCase;
    void cancelCase;
    void runFollowSweep;
    void saveChecklistItem;
    void previewMyForm;
  });

  // ── reminders, the checklist as data, by-hand start, paper forms, scope ──────────────────────

  const at = (date: string, hour = 5) =>
    new Date(`${date}T${String(hour).padStart(2, '0')}:00:00Z`);

  it('reminds the candidate and HR before a promised document is due, once per lead time, however often it runs', async () => {
    const actor = await cand('esi');
    const due = (await markMyToFollow(t.client.db, actor, 'doc:highest_qualification')).dueDate;
    expect(due).toBe(addDays(JOIN, 30));
    const reminders = async () => (await q(`select 1 from onboarding_reminders`)).length;
    const notes = async () =>
      (await q(`select 1 from notifications where event_key like 'onboarding.follow.%'`)).length;
    // Too early: nothing.
    expect((await runFollowSweep(t.client.db, { now: at(addDays(due, -10)) })).reminded).toBe(0);
    // Three days before: the candidate and HR, once.
    const first = await runFollowSweep(t.client.db, { now: at(addDays(due, -3)) });
    expect(first.reminded).toBe(2);
    const sent = await notes();
    expect(sent).toBeGreaterThanOrEqual(2);
    expect((await runFollowSweep(t.client.db, { now: at(addDays(due, -3), 14) })).reminded).toBe(0);
    expect((await runFollowSweep(t.client.db, { now: at(addDays(due, -2)) })).reminded).toBe(0);
    expect(await notes()).toBe(sent);
    // The day before: the next lead, once.
    expect((await runFollowSweep(t.client.db, { now: at(addDays(due, -1)) })).reminded).toBe(2);
    expect((await runFollowSweep(t.client.db, { now: at(addDays(due, -1), 20) })).reminded).toBe(0);
    expect(await reminders()).toBe(4);
    const body = JSON.stringify(
      await q(`select title, body from notifications where event_key like 'onboarding.follow.%'`),
    );
    expect(body).toContain('Certificate of your highest qualification');
    // Once the document is in, nothing more is sent.
    await upload(actor, 'doc:highest_qualification');
    await send(actor, 'doc:highest_qualification');
    expect((await runFollowSweep(t.client.db, { now: at(due) })).reminded).toBe(0);
  });

  it('keeps the checklist as data: a change starts on a date, an open case keeps its items until HR refreshes it', async () => {
    const caseId = (await caseIdOf('esi'))!;
    const item = {
      key: 'e2e_grade_proof',
      label: 'A grade-specific paper',
      hint: 'Only for one grade.',
      category: 'other' as const,
      relatesTo: null,
      mandatory: true,
      documentTypeKey: 'onboarding_other',
      fileKinds: ['pdf' as const],
      originalRequired: false,
      toFollowAllowed: true,
      conditions: [{ fact: 'gradeCode' as const, op: 'eq' as const, value: 'L6' }],
      sortOrder: 5,
    };
    // Starting in the future: not asked yet.
    await as(approver, (s) => saveChecklistItem(s, { ...item, effectiveFrom: addDays(TODAY, 20) }));
    expect(await as(hr, (s) => refreshChecklist(s, caseId))).toEqual({ added: 0 });
    // A condition that does not hold for this case (another grade) adds nothing, a true one adds the item.
    await as(approver, (s) =>
      saveChecklistItem(s, {
        ...item,
        effectiveFrom: addDays(TODAY, 20),
        conditions: [{ fact: 'gradeCode', op: 'eq', value: 'L1' }],
      }),
    );
    await as(approver, (s) =>
      saveChecklistItem(s, {
        ...item,
        key: 'e2e_grade_ok',
        label: 'Another paper',
        effectiveFrom: TODAY,
      }),
    );
    expect(
      await q(`select 1 from onboarding_items where case_id = $1 and key = 'doc:e2e_grade_ok'`, [
        caseId,
      ]),
    ).toHaveLength(0);
    expect(await as(hr, (s) => refreshChecklist(s, caseId))).toEqual({ added: 1 });
    expect(
      await q(`select 1 from onboarding_items where case_id = $1 and key = 'doc:e2e_grade_ok'`, [
        caseId,
      ]),
    ).toHaveLength(1);
    // The case of someone else, opened earlier, has not got it until it is refreshed.
    const otherCase = (await caseIdOf('other'))!;
    expect(
      await q(`select 1 from onboarding_items where case_id = $1 and key = 'doc:e2e_grade_ok'`, [
        otherCase,
      ]),
    ).toHaveLength(0);
    // A change closes the row in force the day before and opens a new one.
    await as(approver, (s) =>
      saveChecklistItem(s, {
        ...item,
        key: 'e2e_grade_ok',
        label: 'Another paper, renamed',
        effectiveFrom: addDays(TODAY, 5),
      }),
    );
    const rows = await q<{ label: string; effective_from: string; effective_to: string | null }>(
      `select label, effective_from::text, effective_to::text from onboarding_checklist_items where key = 'e2e_grade_ok' order by effective_from`,
    );
    expect(rows).toEqual([
      { label: 'Another paper', effective_from: TODAY, effective_to: addDays(TODAY, 4) },
      { label: 'Another paper, renamed', effective_from: addDays(TODAY, 5), effective_to: null },
    ]);
    // The executive may read the checklist but not change it.
    expect(
      await codeOf(as(hr, (s) => saveChecklistItem(s, { ...item, effectiveFrom: TODAY }))),
    ).toBe('errors.core.accessDenied');
  });

  it('starts a case by hand for an accepted offer that has none, reuses the person, and can close it', async () => {
    const appId = apps.other!.id;
    const before = (
      await q<{ person_id: string }>(
        `select person_id from onboarding_cases where application_id = $1`,
        [appId],
      )
    )[0]!.person_id;
    await q(`delete from onboarding_cases where application_id = $1`, [appId]);
    expect(await caseIdOf('other')).toBeNull();
    expect(await codeOf(as('employee', (s) => startCase(s, appId)))).toBeDefined();
    const started = await as(hr, (s) => startCase(s, appId));
    expect(started.created).toBe(true);
    const row = (
      await q<{ person_id: string; opened_by: string }>(
        `select person_id, opened_by from onboarding_cases where application_id = $1`,
        [appId],
      )
    )[0]!;
    expect(row).toEqual({ person_id: before, opened_by: 'hr' });
    expect((await as(hr, (s) => startCase(s, appId))).created).toBe(false);
    // An application whose offer is not accepted has no case to start.
    const draftApp = await readyApp('late', 'Late Demo-Onboard');
    expect(await codeOf(as(hr, (s) => startCase(s, draftApp)))).toBe(
      'errors.onboarding.offerNotAccepted',
    );
    await as(hr, (s) =>
      cancelCase(s, started.caseId, 'The offer was withdrawn by mutual agreement.'),
    );
    expect(
      (
        await q<{ status: string }>(`select status from onboarding_cases where id = $1`, [
          started.caseId,
        ])
      )[0]!.status,
    ).toBe('cancelled');
    // A closed case is not the candidate's any more.
    expect(await getMyCase(t.client.db, await cand('other'))).toBeNull();
  });

  it('files a form signed on paper at HR’s hands, marked as entered by HR and waiting for a different person', async () => {
    const caseId = (await caseIdOf('esi'))!;
    await as(hr, (s) =>
      assistedSave(s, caseId, 'personal', {
        dateOfBirth: '1993-05-05',
        gender: 'male',
        maritalStatus: 'single',
        nationality: 'Indian',
        firstJob: true,
      }),
    );
    await as(hr, (s) =>
      assistedSave(s, caseId, 'gratuity_nomination', {
        nominees: [
          {
            newMember: {
              fullName: 'Ravi Demo-Paper',
              relation: 'father',
              dateOfBirth: '1960-01-01',
            },
            shareBp: 10000,
          },
        ],
      }),
    );
    // Without the scan there is nothing to record.
    expect(
      await codeOf(as(hr, (s) => assistedRecordPaperForm(s, caseId, 'gratuity_nomination'))),
    ).toBe('errors.onboarding.noPaperForm');
    const ticket = await as(hr, (s) =>
      assistedRequestUpload(
        s,
        caseId,
        'gratuity_nomination',
        { fileName: 'form.pdf', mediaType: 'application/pdf', sizeBytes: tinyPdf().length },
        deps(),
      ),
    );
    await putFile(ticket.intentId, tinyPdf(), 'application/pdf');
    await as(hr, (s) =>
      assistedCompleteUpload(s, caseId, 'gratuity_nomination', ticket.intentId, deps()),
    );
    await as(hr, (s) => assistedRecordPaperForm(s, caseId, 'gratuity_nomination'));
    const [form] = await q<{ sign_state: string; paper_recorded_by: string }>(
      `select sign_state, paper_recorded_by from onboarding_forms where case_id = $1 and kind = 'gratuity_nomination' and not superseded`,
      [caseId],
    );
    expect(form).toEqual({ sign_state: 'paper', paper_recorded_by: hr.id });
    const [item] = await q<{ status: string; entered_via: string }>(
      `select status, entered_via from onboarding_items where case_id = $1 and key = 'gratuity_nomination'`,
      [caseId],
    );
    expect(item).toEqual({ status: 'submitted', entered_via: 'hr' });
    expect(
      await codeOf(
        as(hr, (s) => decideItem(s, caseId, 'gratuity_nomination', { decision: 'accept' })),
      ),
    ).toBe('errors.onboarding.makerCannotAccept');
    expect(
      (await as(hr2, (s) => decideItem(s, caseId, 'gratuity_nomination', { decision: 'accept' })))
        .status,
    ).toBe('accepted');
    expect(
      (
        await q(
          `select 1 from audit_log where action = 'onboarding.form.paper' and actor_user_id = $1`,
          [hr.id],
        )
      ).length,
    ).toBe(1);
  });

  it('keeps cases out of the sight of staff whose scope does not cover them', async () => {
    const caseDepartment = (
      await q<{ department_id: string }>(`select department_id from onboarding_cases limit 1`)
    )[0]!.department_id;
    const [other] = await q<{ code: string }>(
      `select code from departments where org_id = $1 and id <> $2 and active order by code limit 1`,
      [t.orgId, caseDepartment],
    );
    const outsider = await createStaffWithRole(t, {
      name: 'Omar Demo-Outside',
      roleKey: 'hr_executive',
      scope: { department: other!.code },
    });
    expect((await as(outsider, (s) => listCases(s, {}))).cases).toEqual([]);
    const caseId = (await caseIdOf('esi'))!;
    expect(await codeOf(as(outsider, (s) => getCaseView(s, caseId)))).toBe('errors.core.notFound');
    expect(
      await codeOf(as(outsider, (s) => decideItem(s, caseId, 'personal', { decision: 'accept' }))),
    ).toBe('errors.core.notFound');
    expect(await as(outsider, (s) => onboardingStatusFor(s, apps.esi!.id))).toBeNull();
    // And the person of a case is outside their people directory too.
    const { listDirectory } = await import('@solarhr/module-people');
    const personId = (
      await q<{ person_id: string }>(`select person_id from onboarding_cases where id = $1`, [
        caseId,
      ])
    )[0]!.person_id;
    expect(
      (await as(outsider, (s) => listDirectory(s, {}))).some((r) => r.personId === personId),
    ).toBe(false);
  });
});
