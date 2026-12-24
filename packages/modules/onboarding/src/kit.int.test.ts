import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createChromiumPdfRenderer, type ChromiumPdfRenderer } from '@solarhr/core/pdf';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { requestDownload, storeDocument } from '@solarhr/core/documents';
import { signDocument } from '@solarhr/core/esign';
import {
  approveRequest,
  businessDate,
  getFieldCipher,
  systemActor,
  withScope,
  type Actor,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { managerOf, registerOrgModule } from '@solarhr/module-org';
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
  addDays,
  cancelCase,
  completeCaseKitScan,
  completeMyKitScan,
  demoKitFile,
  getCaseKit,
  getCaseSignedForm,
  getMyKit,
  getMyKitFile,
  getMyKitPart,
  getMySection,
  getMySignedForm,
  importKit,
  listMyKitParts,
  prepareCaseSignature,
  prepareMyPartSignature,
  prepareMySignature,
  previewMyKit,
  printCaseKit,
  printMyKit,
  registerKitSource,
  requestCaseKitScan,
  requestMyKitScan,
  runFormSweep,
  saveCaseKitAnswers,
  saveMyKitAnswers,
  saveMySection,
  setCaseWitness,
  signCaseKit,
  signMyKit,
  submitMyItem,
  verifyCaseForm,
  type KitView,
} from './index';
import { REFERENCE_COPY } from './kit/render';
import { seedOnboardingForTest } from './testing';
import { account, IFSC, pan, tinyPdf, uan, aadhaar } from './test-support';

/*
 * The company's own joining kit, filled by an invented site joiner and an invented experienced
 * office joiner, printed and read back as text.
 */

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

/** Text of a PDF without its spacing: how the renderer splits words is not the point. */
async function pdfPages(bytes: Uint8Array): Promise<string[]> {
  const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, verbosity: 0 });
  const pdf = await task.promise;
  const pages: string[] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const content = await (await pdf.getPage(n)).getTextContent();
    pages.push(
      content.items
        .map((item) => ('str' in item ? item.str : ''))
        .join('')
        .replace(/\s+/g, ''),
    );
  }
  await task.destroy();
  return pages;
}

const squash = (value: string) => value.replace(/\s+/g, '');

/** Each label is found after the one before it. */
function expectInOrder(text: string, parts: readonly string[]) {
  let from = 0;
  for (const part of parts) {
    const at = text.indexOf(squash(part), from);
    expect(at, `${part} after position ${from}`).toBeGreaterThanOrEqual(0);
    from = at + squash(part).length;
  }
}

const SLUG = 'quality-engineer-ahmedabad-demo';
const TODAY = businessDate('Asia/Kolkata');
const JOIN = addDays(TODAY, 30);
const VALID = addDays(TODAY, 14);
const INSIDE = 70_000_000n.toString();
const code = (n: number) => `SUN-F${String(n).padStart(2, '0')}`;
const ALL = Array.from({ length: 14 }, (_, i) => code(i + 1));
const F01 = code(1);
const F03 = code(3);
const F04 = code(4);
const F08 = code(8);
const F09 = code(9);
const F10 = code(10);
const F11 = code(11);
const F14 = code(14);
/** An office joiner outside ESI gets neither the insurance form nor the site safety one. */
const APPLIES = {
  site: ALL.filter((c) => c !== F09),
  office: ALL.filter((c) => c !== F09 && c !== F14),
};

type Who = 'site' | 'office';

describe.skipIf(!gate.available)("a company's own joining kit (database)", () => {
  let t: SeededTestDatabase;
  let storage: TestObjectStore;
  let renderer: ChromiumPdfRenderer;
  let maker: TestStaff;
  let approver: TestStaff;
  let hr: TestStaff;
  let hr2: TestStaff;
  let plain: TestStaff;
  const places: Record<Who, string> = { site: '', office: '' };
  const seeds: Record<Who, number> = { site: 41, office: 52 };
  const names: Record<Who, string> = {
    site: 'Sona Demo-Sitework',
    office: 'Omi Demo-Deskwork',
  };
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
  const apply = async (key: string, name: string) => {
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
    } as SubmitApplicationInput);
    apps[key] = { id: result.id, candidate };
    return result.id;
  };

  const readyApp = async (key: string, name: string) => {
    const id = await apply(key, name);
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
  const acceptedOffer = async (key: string, locationId: string) => {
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
    await acceptOffer(
      t.client.db,
      await cand(key),
      { offerId, method: 'typed', typedName: 'Demo Candidate', consentAccepted: true },
      deps(),
    );
    apps[key]!.offerId = offerId;
    return offerId;
  };

  const caseIdOf = async (key: string): Promise<string> =>
    (
      await q<{ id: string }>(`select id from onboarding_cases where application_id = $1`, [
        apps[key]!.id,
      ])
    )[0]!.id;

  const sweep = async () => {
    const swept = await runFormSweep(t.client.db, { renderer, ...deps() });
    expect(swept.failed).toBe(0);
  };

  const bytesOfDocument = async (documentId: string) => {
    const [version] = await q<{ storage_key: string }>(
      `select v.storage_key from documents d join document_versions v on v.id = d.current_version_id where d.id = $1`,
      [documentId],
    );
    return (await storage.store.get(version!.storage_key))!;
  };
  const pagesOfRender = async (renderId: string) => {
    const [row] = await q<{ document_id: string }>(
      `select document_id from onboarding_kit_renders where id = $1`,
      [renderId],
    );
    return pdfPages(await bytesOfDocument(row!.document_id));
  };
  const printed = async (who: Who, code: string | null) => {
    const { renderId } = await printMyKit(t.client.db, await cand(who), code, deps());
    await sweep();
    expect((await getMyKitFile(t.client.db, await cand(who), renderId, deps())).state).toBe(
      'ready',
    );
    return pagesOfRender(renderId);
  };

  const myKit = async (who: Who) => {
    const view = await getMyKit(t.client.db, await cand(who));
    expect(view.configured).toBe(true);
    return view as KitView;
  };
  const formOf = (view: KitView, code: string) => view.forms.find((f) => f.code === code)!;

  /** What the joiner gives through the product's own steps, once. */
  const fillRecord = async (who: Who) => {
    const actor = await cand(who);
    const n = seeds[who];
    const name = names[who];
    const save = (key: string, data: unknown) => saveMySection(t.client.db, actor, key, data);
    await save('personal', {
      dateOfBirth: '1994-08-23',
      gender: who === 'site' ? 'female' : 'male',
      maritalStatus: 'married',
      dateOfMarriage: '2022-11-05',
      nationality: 'Indian',
      bloodGroup: 'B+',
      personalEmail: `${who}@example.test`,
      firstJob: who === 'site',
    });
    await save('address', {
      current: { line1: `${n} Invented Road`, city: 'Pune', stateCode: 'MH', pincode: '411001' },
      sameAsCurrent: true,
    });
    await save('emergency', {
      rows: [{ fullName: `Kin ${n} Demo`, relation: 'mother', phone: '9000041111', priority: 1 }],
    });
    await save('family', {
      rows: [
        { relation: 'father', fullName: `Father ${n} Demo`, dateOfBirth: '1962-02-02' },
        { relation: 'mother', fullName: `Mother ${n} Demo`, dateOfBirth: '1965-03-03' },
        { relation: 'spouse', fullName: `Spouse ${n} Demo`, dateOfBirth: '1995-04-04' },
      ],
    });
    await save('education', {
      rows: [
        {
          level: 'graduate',
          qualification: 'B.E. Electrical',
          institution: 'Invented Institute',
          yearOfPassing: 2016,
        },
      ],
    });
    if (who === 'office') {
      await save('experience', {
        rows: [
          {
            employer: 'Earlier Works Demo',
            designation: 'Technician',
            fromDate: '2016-07-01',
            toDate: '2026-06-30',
            reasonForLeaving: 'Moving city',
          },
        ],
      });
    }
    await save('references', {
      rows: [
        { fullName: 'Ref One Demo', relationship: 'Former manager', phone: '9000022222' },
        { fullName: 'Ref Two Demo', relationship: 'Colleague', phone: '9000033333' },
      ],
    });
    await save('declarations', { health: { hasItems: false }, legal: { hasItems: false } });
    await save('consents', { accept: ['background_verification', 'data_protection'] });
    await save('identity', {
      aadhaar: aadhaar(n),
      pan: pan(n),
      uan: uan(n),
      aadhaarConsent: true,
    });
    await save('bank', {
      accountHolderName: name,
      bankName: 'Invented Bank',
      ifsc: IFSC,
      accountType: 'savings',
      accountNumber: account(n),
    });
    const family = (
      (await getMySection(t.client.db, actor, 'family')).data as {
        rows: { id: string; relation: string }[];
      }
    ).rows;
    await save('gratuity_nomination', {
      nominees: [{ familyId: family.find((f) => f.relation === 'spouse')!.id, shareBp: 10_000 }],
    });
    await save('pf_declaration', {
      relativeName: `Father ${n} Demo`,
      relativeRelation: 'father',
      previousMember: false,
      internationalWorker: false,
    });
    await save('pf_nomination', {
      nominees: [{ familyId: family.find((f) => f.relation === 'mother')!.id, shareBp: 10_000 }],
      pension: [{ fullName: `Spouse ${n} Demo`, relation: 'spouse', dateOfBirth: '1995-04-04' }],
    });
    await save('tax', {
      regime: 'old',
      heads: { savings: '15000000' },
      ...(who === 'office'
        ? {
            hasPreviousEmployer: true,
            previous: {
              employerName: 'Earlier Works Demo',
              income: '30000000',
              taxDeducted: '100',
            },
          }
        : { hasPreviousEmployer: false }),
    });
    for (const key of [
      'tax',
      'personal',
      'address',
      'emergency',
      'family',
      'education',
      ...(who === 'office' ? ['experience'] : []),
      'references',
      'declarations',
      'consents',
      'identity',
      'bank',
    ]) {
      await submitMyItem(t.client.db, actor, key);
    }
  };

  /** The company's own questions, asked once each, answered by the joiner and by HR. */
  const answerKit = async (who: Who) => {
    const view = await myKit(who);
    const values = answersTo(view.questions, {
      'own.religion': 'Not stated here',
      'own.hasNoFamily': 'no',
      'own.parentsNotDependent': 'father',
    });
    await saveMyKitAnswers(t.client.db, await cand(who), values);
    await as(hr, async (s) => {
      const caseId = await caseIdOf(who);
      const desk = (await getCaseKit(s, caseId)) as KitView;
      await saveCaseKitAnswers(
        s,
        caseId,
        answersTo(desk.questions, {
          'own.employmentCategory': who === 'site' ? 'engineer' : 'office',
          'own.hrContact': 'Hari Demo-Desk',
          'own.siteName': who === 'site' ? 'Invented Ridge Plant' : '',
        }),
      );
    });
  };

  /** An answer of the right kind to every question not given one here. */
  function answersTo(questions: KitView['questions'], given: Record<string, string>) {
    const values: Record<string, string> = {};
    for (const question of questions) {
      const fill = (row: string): string =>
        ({
          money: '42000000',
          date: '2026-07-01',
          yesno: 'yes',
          choice: question.options[0]?.value ?? '',
          number: '7',
          phone: '9000077777',
          text: `${question.ref.slice(4)} ${row}`.trim().slice(0, 40),
          multiline: 'Invented note',
        })[question.type];
      if (question.rows) {
        for (const row of question.rows) values[`${question.ref}#${row.key}`] = fill(row.key);
      } else values[question.ref] = given[question.ref] ?? fill('');
    }
    return values;
  }

  const typed = {
    method: 'typed' as const,
    typedName: 'Demo Signer',
    consentAccepted: true as const,
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedRecruitmentForTest(t);
    await seedCompensationForTest(t);
    await seedOffersForTest(t);
    await seedOnboardingForTest(t);
    storage = await createTestObjectStore();
    const locations = await q<{ id: string }>(
      `select id from locations where org_id = $1 and active order by code limit 2`,
      [t.orgId],
    );
    places.office = locations[0]!.id;
    places.site = locations[1]!.id;
    await q(`update locations set kind = 'project_site' where id = $1`, [places.site]);
    await q(`update locations set kind = 'head_office' where id = $1`, [places.office]);
    renderer = createChromiumPdfRenderer();
    maker = await createStaffWithRole(t, { name: 'Hana Demo-Maker', roleKey: 'hr_executive' });
    approver = await createStaffWithRole(t, { name: 'Anil Demo-Approver', roleKey: 'hr_admin' });
    hr = await createStaffWithRole(t, { name: 'Hari Demo-Desk', roleKey: 'hr_executive' });
    hr2 = await createStaffWithRole(t, { name: 'Hema Demo-Admin', roleKey: 'hr_admin' });
    plain = await createStaffWithRole(t, { name: 'Pia Demo-Staff', roleKey: 'employee' });
    for (const who of ['site', 'office'] as const) {
      await readyApp(who, names[who]);
      await acceptedOffer(who, places[who]);
    }
    await fillRecord('site');
    await fillRecord('office');
  }, 240_000);
  afterAll(async () => {
    await renderer?.close();
    await storage?.cleanup?.();
    await t?.drop();
  });

  it('shows nothing new to a company that has defined no kit', async () => {
    expect(await getMyKit(t.client.db, await cand('site'))).toEqual({ configured: false });
    expect(await as(hr, async (s) => getCaseKit(s, await caseIdOf('site')))).toEqual({
      configured: false,
    });
  });

  it('asks each question once and says what is missing, to the joiner and to HR', async () => {
    expect(await codeOf(as(hr, (s) => importKit(s, demoKitFile())))).toBeDefined();
    await as(approver, (s) => importKit(s, demoKitFile()));
    const before = await myKit('office');
    expect(before.forms.map((f) => f.code)).toEqual(ALL);
    expect(before.forms.filter((f) => f.applies !== 'not').map((f) => f.code)).toEqual(
      APPLIES.office,
    );
    expect(formOf(before, F09).status).toBe('not_applicable');
    expect(formOf(before, F14).status).toBe('not_applicable');
    expect(formOf(before, F03).status).toBe('to_fill');
    expect(formOf(await myKit('site'), F14).applies).toBe('applies');
    expect(formOf(before, F08).missing.map((m) => m.key)).toContain('own.religion');
    await answerKit('office');
    await answerKit('site');
    const after = await myKit('office');
    // The checklist still waits for the files; every other form that applies is ready to sign.
    const ready = APPLIES.office.filter((c) => c !== F01);
    expect(
      after.forms.filter((f) => ready.includes(f.code)).map((f) => [f.code, f.status]),
    ).toEqual(ready.map((c) => [c, 'to_sign']));
    expect(formOf(after, F01).status).toBe('to_fill');
    expect(formOf(after, F01).missing.map((m) => m.kind)).toContain('document');
    const rows = Object.fromEntries(formOf(after, F01).checklist.map((r) => [r.key, r]));
    expect(rows.relieving!.applies).toBe(true);
    expect(rows.fitness!.applies).toBe(false);
    const desk = (await as(hr, async (s) => getCaseKit(s, await caseIdOf('office')))) as KitView;
    expect(desk.forms.map((f) => f.status)).toEqual(after.forms.map((f) => f.status));
  });

  it('asks only the company’s own questions, once each, and keeps no second copy of the record', async () => {
    const view = await myKit('office');
    const asked = view.questions.map((question) => question.ref);
    // Nothing the standard steps hold is asked again, by any form.
    expect(asked.every((ref) => ref.startsWith('own.'))).toBe(true);
    expect(new Set(asked).size).toBe(asked.length);
    // The last pay is asked once for the one earlier employer.
    expect(view.questions.find((x) => x.ref === 'own.lastPay')!.rows).toHaveLength(1);
    const actor = await cand('office');
    for (const ref of ['person.fullName', 'identity.pan', 'own.hrContact']) {
      expect(await codeOf(saveMyKitAnswers(t.client.db, actor, { [ref]: 'Again' }))).toBe(
        'errors.onboarding.kit.notYourQuestion',
      );
    }
    // What is stored for the case holds the company's own keys and nothing else.
    const stored = await q<{ values_enc: string }>(
      `select values_enc from onboarding_kit_answers where case_id = $1`,
      [await caseIdOf('office')],
    );
    for (const row of stored) {
      const values = JSON.parse(
        await getFieldCipher().decrypt(row.values_enc, {
          orgId: t.orgId,
          purpose: 'onboarding_kit_answers.values',
        }),
      ) as Record<string, string>;
      expect(Object.keys(values).every((key) => key.startsWith('own.'))).toBe(true);
    }
    // A company question named like a built-in answer is refused.
    const file = demoKitFile();
    file.kit.answers.push({ key: 'dateOfBirth', label: 'Born on', type: 'date', by: 'joiner' });
    expect(await codeOf(as(approver, (s) => importKit(s, file)))).toBe(
      'errors.onboarding.kit.copiesBuiltin',
    );
  });

  /** The declared amounts as they print: the earlier employer's pay and one head. */
  const AMOUNTS = ['3,00,000.00', '1,50,000.00'];

  it('prints a sealed value in full only once a second person has approved it', async () => {
    const n = seeds.office;
    const masked = (await printed('office', F03)).join('');
    expect(masked).not.toContain(pan(n));
    expect(masked).toContain(squash(`•••• ${pan(n).slice(-4)}`));
    expect((await printed('office', F04)).join('')).not.toContain(account(n));
    const requests = await q<{ id: string }>(
      `select id from approval_requests where entity_type = 'onboarding.kit_reveal' and status = 'pending'`,
    );
    expect(requests.length).toBeGreaterThan(0);
    // The person who saved the forms cannot approve what they asked for.
    expect(await codeOf(as(approver, (s) => approveRequest(s, requests[0]!.id)))).toBeDefined();
    for (const request of requests) await as(hr2, (s) => approveRequest(s, request.id));
    const sheet = (await printed('office', F03)).join('');
    expect(sheet).toContain(pan(n));
    expect(sheet).toContain(aadhaar(n));
    expect((await printed('office', F04)).join('')).toContain(account(n));
    const declaration = (await printed('office', F10)).join('');
    for (const amount of AMOUNTS) expect(declaration).toContain(amount);
  });

  it('keeps identity numbers masked on every screen', async () => {
    const actor = await cand('office');
    const { html } = await previewMyKit(t.client.db, actor, null, deps());
    const n = seeds.office;
    for (const secret of [pan(n), aadhaar(n), uan(n), account(n), ...AMOUNTS]) {
      expect(html).not.toContain(secret);
      expect(JSON.stringify(await myKit('office'))).not.toContain(secret);
    }
    expect(html).toContain(`•••• ${pan(n).slice(-4)}`);
    // A screen that hides an approved value says it is not the signed copy.
    expect(html).toContain(REFERENCE_COPY);
  });

  it('prints each form with its code, its fields in order and the right boxes ticked', async () => {
    for (const who of ['site', 'office'] as const) {
      const n = seeds[who];
      const sheet = (await printed(who, F03)).join('');
      expectInOrder(sheet, [
        F03,
        'Your details sheet',
        'Name in full',
        names[who],
        'Father',
        `Father ${n} Demo`,
        'Mother',
        `Mother ${n} Demo`,
        'Spouse',
        `Spouse ${n} Demo`,
        'Born on',
        '23/08/1994',
        'Gender',
        'Marital state',
        'PAN',
        pan(n),
        'Aadhaar',
        aadhaar(n),
        'Where you live now',
        `${n} Invented Road`,
        'Whom to call',
        `Kin ${n} Demo`,
        'Family',
        'Studies',
        'B.E. Electrical',
        'Earlier work',
        'Health and legal',
        'Signed by the joiner',
        'Checked by HR',
        'answers fingerprint',
      ]);
      expect(sheet).toContain(who === 'site' ? 'XWoman' : 'XMan');
      expect(sheet).not.toContain(who === 'site' ? 'XMan' : 'XWoman');
      expect(sheet).toContain('XMarried');
      expect(sheet).not.toContain('XSingle');

      const nomination = (await printed(who, F08)).join('');
      expectInOrder(nomination, [
        F08,
        'Gratuity',
        'I,',
        who === 'site' ? 'Ms' : 'Mr',
        names[who],
        'Nominees',
        `Spouse ${n} Demo`,
        'About the employee',
        'Religion',
        'Not stated here',
        'Witnesses',
        'First witness',
        'Second witness',
        'Recorded for the employer',
      ]);
      // Given once, printed on both forms.
      expect(nomination).toContain(squash(names[who]));
      expect(nomination).toContain(who === 'site' ? 'XWoman' : 'XMan');
    }
    const office = (await printed('office', F03)).join('');
    expect(office).toContain(squash('Earlier Works Demo'));
    expect(office).toContain('4,20,000.00');
  }, 180_000);

  it('strikes out what was not chosen', async () => {
    const { html } = await previewMyKit(t.client.db, await cand('site'), F08, deps());
    expect(html).toContain('<s>I have no family as the law describes it.</s>');
    expect(html).not.toContain('<s>The people named are members of my family.</s>');
    expect(html).toContain('<span>father</span> / <s>mother</s> / <s>parents</s>');
  });

  it('prints the whole kit as one document, cover first, with page numbers running through', async () => {
    for (const who of ['site', 'office'] as const) {
      const pages = await printed(who, null);
      expect(pages.length).toBeGreaterThanOrEqual(3);
      pages.forEach((page, i) => {
        expect(page).toContain(`Page${i + 1}of${pages.length}`);
        expect(page).toContain(squash('Demonstration kit. Confidential.'));
      });
      expectInOrder(pages[0]!, [
        'Your joining forms',
        'New colleague',
        names[who],
        'Category',
        'Posted to',
        'Enclosed forms',
        F03,
        F08,
      ]);
      expect(pages[0]).toContain(who === 'site' ? 'XFieldengineer' : 'XOfficestaff');
      expect(pages[0]).toContain(who === 'site' ? 'XAsite' : 'XAnoffice');
      if (who === 'site') expect(pages[0]).toContain(squash('Invented Ridge Plant'));
      // Every form that applies is in the kit, in order, and no other.
      const rest = pages.slice(1).join('');
      expectInOrder(rest, APPLIES[who]);
      for (const absent of ALL.filter((c) => !APPLIES[who].includes(c))) {
        expect(rest).not.toContain(absent);
      }
      // A name given once is on every form that asks it.
      for (const form of APPLIES[who].filter((c) => c !== F01)) {
        const one = (await printed(who, form)).join('');
        expect(one, form).toContain(squash(names[who]));
      }
    }
  }, 180_000);

  it('prints what the assets module says was handed over, in the job as on the screen', async () => {
    // Stands in for the reads the web app and the worker pass in from the assets module.
    registerKitSource('joining.assets', async () => ({
      rows: {
        assets: [
          {
            key: 'invented',
            fields: {
              category: 'Laptop',
              item: 'Invented notebook',
              serial: 'TAG-0042',
              condition: 'new',
              issuedOn: '01/12/2026',
              returned: 'No',
              returnedOn: null,
            },
          },
        ],
      },
    }));
    const { html } = await previewMyKit(t.client.db, await cand('office'), code(13), deps());
    expect(html).toContain('Invented notebook');
    expect((await printed('office', code(13))).join('')).toContain('TAG-0042');
  });

  /** The document behind a render, and the key of the type it is filed under. */
  const fileOfRender = async (where: string, params: unknown[]) => {
    const [row] = await q<{ document_id: string; key: string }>(
      `select r.document_id, y.key from onboarding_kit_renders r
         join documents d on d.id = r.document_id
         join document_types y on y.id = d.document_type_id
        where ${where}`,
      params,
    );
    return { documentId: row!.document_id, type: row!.key };
  };

  /** A login whose one role reads cases and opens documents, with these rights besides. */
  const reader = async (key: string, permissions: string[]) => {
    await q(`insert into roles (org_id, key, name) values ($1, $2, $2)`, [t.orgId, key]);
    await q(
      `insert into role_permissions (org_id, role_id, permission)
       select $1, id, p from roles, unnest($3::text[]) as p where key = $2 and org_id = $1`,
      [t.orgId, key, ['onboarding.case.read', 'onboarding.document.read', ...permissions]],
    );
    return createStaffWithRole(t, { name: `Demo ${key}`, roleKey: key });
  };

  it('opens a signed copy with sealed values to the joiner, and to staff only with each right', async () => {
    const actor = await cand('office');
    const caseId = await caseIdOf('office');
    for (const form of [F03, F04, F10]) {
      await prepareMySignature(t.client.db, actor, form, 'joiner', deps());
      await sweep();
      const ready = formOf(await myKit('office'), form).slots.find((s) => s.id === 'joiner')!;
      await signMyKit(t.client.db, actor, ready.renderId!, typed, deps());
      // The joiner always opens their own.
      expect((await getMySignedForm(t.client.db, actor, form, deps())).state).toBe('ready');
    }
    const identity = [
      'people.identifier.read',
      'sensitive.aadhaar.reveal',
      'sensitive.pan.reveal',
      'sensitive.uan.reveal',
      'sensitive.esic.reveal',
    ];
    const bare = await reader('kit_bare', []);
    const ids = await reader('kit_ids', identity);
    const bank = await reader('kit_bank', [
      ...identity,
      'people.bank.read',
      'sensitive.bank_account.reveal',
    ]);
    const pay = await reader('kit_pay', [...identity, 'sensitive.salary.reveal']);
    const open = (who: TestStaff, form: string) =>
      as(who, (s) => getCaseSignedForm(s, caseId, form, deps()));
    const refused = 'errors.core.accessDenied';
    // Identity numbers.
    expect(await codeOf(open(bare, F03))).toBe(refused);
    expect((await open(ids, F03)).state).toBe('ready');
    // The bank account.
    expect(await codeOf(open(ids, F04))).toBe(refused);
    expect(await codeOf(open(pay, F04))).toBe(refused);
    expect((await open(bank, F04)).state).toBe('ready');
    // The declared amounts.
    expect(await codeOf(open(ids, F10))).toBe(refused);
    expect(await codeOf(open(bank, F10))).toBe(refused);
    expect((await open(pay, F10)).state).toBe('ready');

    // Without the right they see where it stands and who signed, and that it is not theirs to open.
    const seen = (await as(ids, (s) => getCaseKit(s, caseId))) as KitView;
    expect(formOf(seen, F04).copyClosed).toBe(true);
    expect(formOf(seen, F04).slots.find((s) => s.id === 'joiner')!.signedBy).not.toBeNull();
    expect(formOf(seen, F03).copyClosed).toBe(false);
    // And a print of theirs hides the value, carries no signature and says so.
    const hidden = await as(ids, (s) => printCaseKit(s, caseId, F04, deps()));
    await sweep();
    const page = (await pagesOfRender(hidden.renderId)).join('');
    expect(page).not.toContain(account(seeds.office));
    expect(page).not.toContain('Signedonline');
    expect(page).toContain(squash(REFERENCE_COPY));

    // The platform's own document route: a reader with every document and reveal right, so that
    // nothing but the file's type can stand in the way.
    const everything = await reader('kit_documents', [
      ...identity,
      'people.bank.read',
      'sensitive.bank_account.reveal',
      'sensitive.salary.reveal',
      'documents.document.read',
      'documents.sensitive.read',
    ]);
    const download = (documentId: string) =>
      codeOf(as(everything, (s) => requestDownload(s, documentId, {}, deps())));
    // Identity numbers (the sheet), the bank account (the bank form), the amounts (the declaration).
    for (const form of [F03, F04, F10]) {
      const file = await fileOfRender(
        `r.case_id = $1 and r.form_code = $2 and r.sign_state = 'signed'`,
        [caseId, form],
      );
      expect(file.type, form).toBe('onboarding_identity_form');
      expect(await download(file.documentId), form).toBe(refused);
    }
    // A page with nothing in full is an ordinary form file, and the same reader may open that.
    const ordinary = await as(bare, (s) => printCaseKit(s, caseId, F03, deps()));
    await sweep();
    const plainFile = await fileOfRender(`r.id = $1`, [ordinary.renderId]);
    expect(plainFile.type).toBe('onboarding_form');
    expect(await download(plainFile.documentId)).toBeUndefined();
    expect(
      await codeOf(getMySignedForm(t.client.db, await cand('site'), F04, deps())),
    ).toBeDefined();
  }, 180_000);

  it('takes signatures online: the joiner, a colleague as witness and HR, each their own part', async () => {
    const actor = await cand('site');
    const caseId = await caseIdOf('site');
    const signMine = async (form: string) => {
      await prepareMySignature(t.client.db, actor, form, 'joiner', deps());
      await sweep();
      const ready = formOf(await myKit('site'), form).slots.find((s) => s.id === 'joiner')!;
      expect(ready.state).toBe('ready');
      return ready.renderId!;
    };
    await signMyKit(t.client.db, actor, await signMine(F11), typed, deps());
    expect(formOf(await myKit('site'), F11).status).toBe('waiting');
    expect((await getMySignedForm(t.client.db, actor, F11, deps())).state).toBe('ready');

    // A witness is asked, and sees the form's name and their own box, nothing of the joiner's answers.
    await as(hr, (s) => setCaseWitness(s, caseId, F11, 'witness', maker.id));
    const parts = await as(maker, (s) => listMyKitParts(s));
    expect(parts.map((p) => [p.code, p.party, p.waiting])).toContainEqual([F11, 'witness', true]);
    const part = await as(maker, (s) => getMyKitPart(s, caseId, F11, 'witness'));
    expect(part.html).not.toContain('Invented Road');
    expect(part.html).not.toContain(pan(seeds.site).slice(-4));
    expect(part.slots.map((x) => x.id)).toEqual(['witness']);
    const { renderId } = await as(maker, (s) =>
      prepareMyPartSignature(s, caseId, F11, 'witness', 'witness', deps()),
    );
    await sweep();
    // Nobody else can sign the page made for this witness.
    expect(
      await codeOf(as(hr, (s) => signCaseKit(s, caseId, renderId, typed, deps()))),
    ).toBeDefined();
    await as(maker, (s) => signCaseKit(s, caseId, renderId, typed, deps()));
    expect(formOf(await myKit('site'), F11).status).toBe('complete');
    await as(hr2, (s) => verifyCaseForm(s, caseId, F11, true));
    expect(formOf(await myKit('site'), F11).status).toBe('verified');

    // HR's own box, on the background check.
    await signMyKit(t.client.db, actor, await signMine(code(5)), typed, deps());
    const hrPage = await as(hr, (s) => prepareCaseSignature(s, caseId, code(5), 'hr', deps()));
    await sweep();
    await as(hr, (s) => signCaseKit(s, caseId, hrPage.renderId, typed, deps()));
    expect(formOf(await myKit('site'), code(5)).status).toBe('complete');
    const printedSigned = (await printed('site', code(5))).join('');
    expect(printedSigned).toContain(squash('Signed online by Hari Demo-Desk'));
    expect(printedSigned).toContain('RefESG-');
    expect(await codeOf(as(plain, (s) => getCaseKit(s, caseId)))).toBeDefined();
    expect(await codeOf(as(plain, (s) => getMyKitPart(s, caseId, F11, 'witness')))).toBeDefined();

    // An answer on the page changes: the form opens again, the screen says what, the tick falls.
    await saveMySection(t.client.db, actor, 'address', {
      current: { line1: '99 Changed Road', city: 'Pune', stateCode: 'MH', pincode: '411001' },
      sameAsCurrent: true,
    });
    const reopened = formOf(await myKit('site'), F11);
    expect(reopened.status).toBe('to_sign');
    expect(reopened.verified).toBe(false);
    const box = reopened.slots.find((s) => s.id === 'joiner')!;
    expect(box.state).toBe('stale');
    expect(box.changed).toContain('Current address');
    expect(box.signedOn).not.toBeNull();
    await saveMySection(t.client.db, actor, 'address', {
      current: { line1: '41 Invented Road', city: 'Pune', stateCode: 'MH', pincode: '411001' },
      sameAsCurrent: true,
    });
    expect(formOf(await myKit('site'), F11).status).toBe('verified');
  }, 180_000);

  it('counts a signature made on the signing page, and asks again once a request has run out', async () => {
    const actor = await cand('office');
    await prepareMySignature(t.client.db, actor, F11, 'joiner', deps());
    await sweep();
    const request = async () =>
      (
        await q<{ signing_request_id: string }>(
          `select signing_request_id from onboarding_kit_renders
            where case_id = $1 and form_code = $2 and purpose = 'sign' and not superseded`,
          [await caseIdOf('office'), F11],
        )
      )[0]!.signing_request_id;
    const first = await request();
    await q(`update signing_requests set expires_at = now() - interval '1 day' where id = $1`, [
      first,
    ]);
    expect(formOf(await myKit('office'), F11).slots[0]!.state).toBe('open');
    await prepareMySignature(t.client.db, actor, F11, 'joiner', deps());
    await sweep();
    const second = await request();
    expect(second).not.toBe(first);
    await withScope(t.client.db, actor, (s) =>
      signDocument(s, { requestId: second, ...typed }, deps()),
    );
    expect(formOf(await myKit('office'), F11).slots[0]!.state).toBe('signed');
  });

  const scanOf = async (who: Who, form: string) => {
    const bytes = tinyPdf();
    const ticket = await requestMyKitScan(
      t.client.db,
      await cand(who),
      form,
      { fileName: 'signed.pdf', mediaType: 'application/pdf', sizeBytes: bytes.length },
      deps(),
    );
    await putBytes(ticket.intentId, bytes);
    await completeMyKitScan(t.client.db, await cand(who), form, ticket.intentId, deps());
  };
  const putBytes = async (intentId: string, bytes: Buffer) => {
    const [intent] = await q<{ storage_key: string }>(
      `select storage_key from document_upload_intents where id = $1`,
      [intentId],
    );
    await storage.store.put(intent!.storage_key, bytes, { contentType: 'application/pdf' });
  };

  it('takes a joiner’s scan for their own box and their witnesses’, and HR’s for every box', async () => {
    const actor = await cand('office');
    const caseId = await caseIdOf('office');
    // The gratuity form is signed on paper only, and stands for the statutory declaration.
    expect(await codeOf(prepareMySignature(t.client.db, actor, F08, 'joiner', deps()))).toBe(
      'errors.onboarding.kit.paperOnly',
    );
    await scanOf('office', F08);
    const nomination = formOf(await myKit('office'), F08);
    expect(nomination.slots.map((s) => [s.id, s.state])).toEqual([
      ['joiner', 'paper'],
      ['witnessOne', 'paper'],
      ['witnessTwo', 'paper'],
      ['hr', 'open'],
    ]);
    expect(nomination.status).toBe('waiting');
    expect((await getMySection(t.client.db, actor, 'gratuity_nomination')).status).toBe(
      'submitted',
    );
    const [doc] = await q<{ subject_user_id: string; title: string }>(
      `select d.subject_user_id, d.title from onboarding_kit_renders r
         join documents d on d.id = r.document_id
        where r.case_id = $1 and r.purpose = 'paper' and r.form_code = $2`,
      [caseId, F08],
    );
    expect(doc).toEqual({
      subject_user_id: apps.office!.candidate.id,
      title: `${F08} signed on paper (the joiner’s own copy)`,
    });

    const bytes = tinyPdf();
    const ticket = await as(hr, (s) =>
      requestCaseKitScan(
        s,
        caseId,
        F08,
        { fileName: 'all.pdf', mediaType: 'application/pdf', sizeBytes: bytes.length },
        deps(),
      ),
    );
    await putBytes(ticket.intentId, bytes);
    await as(hr, (s) => completeCaseKitScan(s, caseId, F08, ticket.intentId, deps()));
    expect(formOf(await myKit('office'), F08).status).toBe('complete');
    // Whoever filed a scan cannot be the one who checks it.
    expect(await codeOf(as(hr, (s) => verifyCaseForm(s, caseId, F08, true)))).toBe(
      'errors.onboarding.kit.ownScan',
    );
    await as(hr2, (s) => verifyCaseForm(s, caseId, F08, true));

    // A scan never fills a box that is signed only on the form itself.
    await scanOf('office', F03);
    expect(formOf(await myKit('office'), F03).slots.map((s) => s.state)).toEqual(['paper', 'open']);
    // The scan of a form that prints numbers in full is as closely held as its print; of one that
    // does not, it is an ordinary signed form.
    for (const [form, type] of [
      [F03, 'onboarding_identity_form'],
      [F08, 'onboarding_signed_form'],
    ] as const) {
      const scan = await fileOfRender(
        `r.case_id = $1 and r.form_code = $2 and r.purpose = 'paper' and not r.superseded limit 1`,
        [caseId, form],
      );
      expect(scan.type, form).toBe(type);
    }
    await saveMyKitAnswers(t.client.db, actor, { 'own.contactCity#kin 52 demo': 'Nashik' });
    const sheet = formOf(await myKit('office'), F03);
    expect(sheet.slots[0]!.state).toBe('stale');
    expect(sheet.slots[0]!.changed).toContain('Town of the contact');
  });

  it('lets HR read only the cases in their scope', async () => {
    const caseId = await caseIdOf('site');
    const [other] = await q<{ code: string }>(
      `select d.code from departments d where d.org_id = $1
        and d.id <> (select department_id from onboarding_cases where id = $2) order by d.code limit 1`,
      [t.orgId, caseId],
    );
    const elsewhere = await createStaffWithRole(t, {
      name: 'Dia Demo-Elsewhere',
      roleKey: 'hr_executive',
      scope: { department: other!.code },
    });
    expect(await codeOf(as(elsewhere, (s) => getCaseKit(s, caseId)))).toBe('errors.core.notFound');
    expect(
      await codeOf(as(elsewhere, (s) => saveCaseKitAnswers(s, caseId, { 'own.hrContact': 'x' }))),
    ).toBe('errors.core.notFound');
  });

  it('gives the manager of the seat their own part and nothing of the joiner’s answers', async () => {
    const caseId = await caseIdOf('site');
    const [row] = await q<{ position_id: string }>(
      `select position_id from onboarding_cases where id = $1`,
      [caseId],
    );
    const { manager } = await withScope(t.client.db, systemActor(t.orgId), (s) =>
      managerOf(s, row!.position_id, TODAY),
    );
    const personId = manager!.holder!.personId;
    const boss = await createStaffWithRole(t, { name: 'Mira Demo-Manager', roleKey: 'employee' });
    await q(`update people set user_id = $2 where id = $1`, [personId, boss.id]);

    const parts = await as(boss, (s) => listMyKitParts(s));
    expect(parts.filter((p) => p.caseId === caseId).map((p) => [p.code, p.party])).toEqual([
      [code(2), 'manager'],
    ]);
    const part = await as(boss, (s) => getMyKitPart(s, caseId, code(2), 'manager'));
    expect(part.questions).toEqual([]);
    expect(part.slots.map((x) => x.party)).toEqual(['manager']);
    expect(part.html).toContain(names.site);
    for (const secret of ['Invented Road', 'Father 41', pan(seeds.site).slice(-4)]) {
      expect(part.html).not.toContain(secret);
    }
    expect(await codeOf(as(boss, (s) => getCaseKit(s, caseId)))).toBeDefined();
    // Another form, or another party's box, is not theirs to reach.
    expect(await codeOf(as(boss, (s) => getMyKitPart(s, caseId, F11, 'manager')))).toBe(
      'errors.core.notFound',
    );
    expect(await codeOf(as(boss, (s) => getMyKitPart(s, caseId, code(2), 'hr')))).toBe(
      'errors.core.notFound',
    );
  });

  it('asks nobody to sign for a cancelled case', async () => {
    const caseId = await caseIdOf('site');
    await prepareMySignature(t.client.db, await cand('site'), code(12), 'joiner', deps());
    await sweep();
    await as(hr, (s) => cancelCase(s, caseId, 'The offer was withdrawn.'));
    const open = await q(
      `select 1 from onboarding_kit_renders r join signing_requests q on q.id = r.signing_request_id
        where r.case_id = $1 and q.status = 'pending'`,
      [caseId],
    );
    expect(open).toHaveLength(0);
    expect(await getMyKit(t.client.db, await cand('site'))).toEqual({ configured: false });
    expect((await as(maker, (s) => listMyKitParts(s))).filter((p) => p.caseId === caseId)).toEqual(
      [],
    );
  });
});
