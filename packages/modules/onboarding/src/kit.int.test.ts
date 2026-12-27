import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createChromiumPdfRenderer, type ChromiumPdfRenderer } from '@solarhr/core/pdf';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { requestDownload, storeDocument } from '@solarhr/core/documents';
import { signDocument } from '@solarhr/core/esign';
import {
  approveRequest,
  sendBackRequest,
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
  openingOnOwnSeat,
} from '@solarhr/module-recruitment/testing';
import {
  acceptOffer,
  BREAKDOWN_PURPOSE,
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
  releaseLostParts,
  shapeKinds,
  prepareMyForm,
  signKitRequest,
  getCaseKitFile,
  measureForm,
  prepareCaseSignature,
  prepareMyPartSignature,
  prepareMySignature,
  previewMyKit,
  previewMyForm,
  previewCaseKit,
  printCaseKit,
  printMyKit,
  readKitConfiguration,
  readSettings,
  registerKitSource,
  registerLeavingPeople,
  assistedRecordPaperForm,
  requestCaseKitScan,
  requestMyKitScan,
  retireKitForm,
  runFormSweep,
  saveCaseKitAnswers,
  saveMyKitAnswers,
  saveMyKitPart,
  saveMySection,
  saveTaxHead,
  setCaseWitness,
  signCaseKit,
  signMyKit,
  submitMyItem,
  updateSettings,
  verifyCaseForm,
  type KitView,
} from './index';
import { signatureSlots } from './kit/model';
import { printDate, REFERENCE_COPY } from './kit/render';
import { fullShapeKit } from './kit-full-shape.fixture';
import { seedOnboardingForTest } from './testing';
import { account, IFSC, pan, tinyPdf, uan, aadhaar } from './test-support';

/*
 * The company's own joining kit, filled by an invented site joiner and an invented experienced
 * office joiner, printed and read back as text.
 */

interface TextItem {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}
const esic = (n: number) => `31${n}000000`;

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

/** `site` and `office` fill the demo kit; `yard` (within ESI) and `clerk` the full-shape one. */
type Who = 'site' | 'office' | 'yard' | 'clerk';
const onSite = (who: Who) => who === 'site' || who === 'yard';

describe.skipIf(!gate.available)("a company's own joining kit (database)", () => {
  let t: SeededTestDatabase;
  let storage: TestObjectStore;
  let renderer: ChromiumPdfRenderer;
  let maker: TestStaff;
  let approver: TestStaff;
  let hr: TestStaff;
  let hr2: TestStaff;
  let plain: TestStaff;
  const places: Record<Who, string> = { site: '', office: '', yard: '', clerk: '' };
  const seeds: Record<Who, number> = { site: 41, office: 52, yard: 63, clerk: 74 };
  const names: Record<Who, string> = {
    site: 'Sona Demo-Sitework',
    office: 'Omi Demo-Deskwork',
    yard: 'Yami Demo-Yardwork',
    clerk: 'Chet Demo-Clerkwork',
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

  /** The stored breakdown of an offer within the ESI ceiling carries the engine's ESI line. */
  const underEsi = async (offerId: string) => {
    const [row] = await q<{ id: string; enc: string }>(
      `select v.id, v.breakdown_enc as enc from offer_versions v where v.offer_id = $1`,
      [offerId],
    );
    const cipher = getFieldCipher();
    const scope = { orgId: t.orgId, purpose: BREAKDOWN_PURPOSE };
    const stored = JSON.parse(await cipher.decrypt(row!.enc, scope)) as { lines: unknown[] };
    stored.lines.push({
      code: 'esi.employee',
      label: 'payroll.line.esi.employee',
      section: 'statutory',
      effect: 'deduction',
      amount: '15000',
    });
    const enc = await cipher.encrypt(JSON.stringify(stored), scope);
    await q(`alter table offer_versions disable trigger offer_versions_guard`);
    await q(`update offer_versions set breakdown_enc = $2 where id = $1`, [row!.id, enc]);
    await q(`alter table offer_versions enable trigger offer_versions_guard`);
  };

  /** An accepted offer for one application, through the module's own services. The case opens by the hook. */
  const acceptedOffer = async (key: string, locationId: string, esi = false) => {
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
    if (esi) await underEsi(offerId);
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
      gender: onSite(who) ? 'female' : 'male',
      maritalStatus: 'married',
      dateOfMarriage: '2022-11-05',
      nationality: 'Indian',
      bloodGroup: 'B+',
      personalEmail: `${who}@example.test`,
      firstJob: onSite(who),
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
    if (!onSite(who)) {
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
        {
          fullName: 'Ref One Demo',
          relationship: 'Former manager',
          phone: '9000022222',
          organisation: 'Invented Org',
          email: 'ref.one@example.test',
        },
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
      // The full-shape kit prints these too.
      ...(who === 'yard' || who === 'clerk'
        ? {
            passport: { number: `PA${n}4321`, expiryDate: '2031-05-06' },
            drivingLicence: { number: `DL${n}00008765`, expiryDate: '2032-07-08' },
          }
        : {}),
      ...(who === 'yard' ? { esic: esic(n) } : {}),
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
    if (who === 'yard') {
      await save('esi_declaration', {
        members: [
          {
            fullName: `Mother ${n} Demo`,
            relation: 'mother',
            dateOfBirth: '1965-03-03',
            residingWithMember: true,
            residence: 'Pune',
          },
        ],
      });
    }
    await save('tax', {
      regime: 'old',
      heads: {
        savings: '15000000',
        ...(who === 'yard' || who === 'clerk'
          ? { medical_insurance: '2500000', donations: '1000000' }
          : {}),
      },
      ...(!onSite(who)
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
      ...(onSite(who) ? [] : ['experience']),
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

  /** The signing request core holds for a kit page. */
  const requestOf = async (renderId: string) =>
    (
      await q<{ signing_request_id: string }>(
        `select signing_request_id from onboarding_kit_renders where id = $1`,
        [renderId],
      )
    )[0]!.signing_request_id;

  /** HR's tick as the screen gives it: it names what was on the screen. */
  const tick = async (who: Parameters<typeof as>[0], caseId: string, code: string) =>
    as(who, async (s) => {
      const view = (await getCaseKit(s, caseId)) as KitView;
      return verifyCaseForm(s, caseId, code, true, view.forms.find((f) => f.code === code)!.seal);
    });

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
    // Identity numbers, and on the same sheet the last pay at each earlier employer: money the
    // company asked for, guarded like the record's own, so identity rights alone do not open it.
    expect(await codeOf(open(bare, F03))).toBe(refused);
    expect(await codeOf(open(ids, F03))).toBe(refused);
    expect((await open(pay, F03)).state).toBe('ready');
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
    expect(formOf(seen, F03).copyClosed).toBe(true);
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
    await tick(hr2, caseId, F11);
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

  it('files nothing signed on paper where the company does not count paper', async () => {
    const caseId = await caseIdOf('office');
    const bytes = tinyPdf();
    const ticket = await as(hr, (s) =>
      requestCaseKitScan(
        s,
        caseId,
        F08,
        { fileName: 'late.pdf', mediaType: 'application/pdf', sizeBytes: bytes.length },
        deps(),
      ),
    );
    await putBytes(ticket.intentId, bytes);
    // An approved policy with paper off (the vault's two-user change has its own tests).
    const [policy] = await q<{ id: string }>(
      `insert into signature_policy_changes
         (org_id, typed_accepted, drawn_accepted, paper_accepted, status, reason,
          created_by, decided_by, decided_at)
       select org_id, true, true, false, 'approved', 'A test of the refusal',
              gen_random_uuid(), gen_random_uuid(), now()
         from onboarding_cases where id = $1
       returning id`,
      [caseId],
    );
    const [intent] = await q<{ storage_key: string }>(
      `select storage_key from document_upload_intents where id = $1`,
      [ticket.intentId],
    );
    try {
      // No ticket is given while paper is off, so no bytes are sent at all.
      expect(
        await codeOf(
          as(hr, (s) =>
            requestCaseKitScan(
              s,
              caseId,
              F08,
              { fileName: 'no.pdf', mediaType: 'application/pdf', sizeBytes: bytes.length },
              deps(),
            ),
          ),
        ),
      ).toBe('errors.esign.paperRefused');
      expect(
        await codeOf(as(hr, (s) => completeCaseKitScan(s, caseId, F08, ticket.intentId, deps()))),
      ).toBe('errors.esign.paperRefused');
      // What had already been uploaded under the earlier ticket is gone.
      expect(await storage.store.head(intent!.storage_key)).toBeNull();
      expect(
        await codeOf(as(hr, (s) => assistedRecordPaperForm(s, caseId, 'gratuity_nomination'))),
      ).toBe('errors.esign.paperRefused');
    } finally {
      await q(`delete from signature_policy_changes where id = $1`, [policy!.id]);
    }
  });

  it('takes a joiner’s scan for their own box only, and HR’s for every box', async () => {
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
      // A joiner's own upload never stands for a witness.
      ['witnessOne', 'open'],
      ['witnessTwo', 'open'],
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
    expect(await codeOf(tick(hr, caseId, F08))).toBe('errors.onboarding.kit.ownScan');
    await tick(hr2, caseId, F08);

    // A scan never fills a box that is signed only on the form itself.
    await scanOf('office', F03);
    // The joiner signed this one online earlier: their upload is filed and does not displace it.
    expect(formOf(await myKit('office'), F03).slots.map((s) => s.state)).toEqual([
      'signed',
      'open',
    ]);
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
    const town = (await myKit('office')).questions.find((x) => x.ref === 'own.contactCity')!;
    await saveMyKitAnswers(t.client.db, actor, {
      [`own.contactCity#${town.rows![0]!.key}`]: 'Nashik',
    });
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

  describe('a kit of the full shape, by configuration alone', () => {
    const TQ = (n: number) => `TQ-${String(n).padStart(2, '0')}`;
    const NEW = ['yard', 'clerk'] as const;
    type New = (typeof NEW)[number];
    const applies = (who: New) =>
      Array.from({ length: 14 }, (_, i) => TQ(i + 1)).filter((c) => who === 'yard' || c !== TQ(9));
    const DATE = '01/07/2026';
    const AMOUNT = '4,20,000.00';
    let finance: TestStaff;
    let stores: TestStaff;
    /** The person the assets stand-in reports as leaving, once a test says so. */
    let leaver: string | null = null;
    /** Who the list of people leaving was read as. */
    const asked: (string | null)[] = [];

    const esicOf = (who: New) => (who === 'yard' ? esic(seeds[who]) : '');
    const HARDWARE = ['Computer', 'Accessory', 'Phone', 'Staff card', 'Gate pass'];

    beforeAll(async () => {
      finance = await createStaffWithRole(t, { name: 'Fia Demo-Accounts', roleKey: 'payroll' });
      stores = await createStaffWithRole(t, { name: 'Ira Demo-Stores', roleKey: 'admin' });
      await as(approver, (s) =>
        saveTaxHead(s, {
          key: 'donations',
          label: 'Gifts and others',
          regimes: ['old'],
          sortOrder: 90,
          effectiveFrom: TODAY,
        }),
      );
      places.yard = places.site;
      places.clerk = places.office;
      for (const who of NEW) {
        await readyApp(who, names[who]);
        await acceptedOffer(who, places[who], who === 'yard');
        await fillRecord(who);
      }
      // What the modules above onboarding report: the joining report and the assets handed over.
      registerKitSource('joining.report', async () => ({
        values: { 'job.reportedTime': '09:30' },
      }));
      registerKitSource('joining.assets', async (_s, { personId }) => ({
        rows: {
          assets: HARDWARE.map((category) => ({
            key: category,
            fields: {
              category,
              item: `Invented ${category}`,
              serial: `TAG ${category}`,
              condition: 'good',
              issuedOn: DATE,
              returned: 'No',
              returnedOn: null,
            },
          })),
        },
        values:
          personId === leaver
            ? {
                'exit.assetsReturned': 'yes',
                'exit.clearedBy': 'Stores Desk',
                'exit.clearedOn': '2027-03-31',
              }
            : {},
      }));
      registerLeavingPeople(async (s) => {
        asked.push(s.actor.userId);
        return leaver ? [leaver] : [];
      });

      await as(approver, (s) => importKit(s, fullShapeKit()));
      for (const request of await q<{ id: string }>(
        `select id from approval_requests where entity_type = 'onboarding.kit_reveal' and status = 'pending'`,
      )) {
        await as(hr2, (s) => approveRequest(s, request.id));
      }
      for (const who of NEW) await answerFullShape(who);
    }, 600_000);

    /** Everybody answers their own questions, once each. */
    const answerFullShape = async (who: New) => {
      const given: Record<string, string> = {
        'own.staffGroup': who === 'yard' ? 'engineer' : 'field',
        'own.postingPlace': who === 'yard' ? 'site' : 'north',
        'own.siteName': who === 'yard' ? 'Ridge Field' : '',
        'own.engagement': 'probation',
        'own.probationPeriod': 'six',
        'own.mailStatus': 'yes',
        'own.payrollStatus': 'done',
        'own.checkResult': 'clear',
        'own.conductBriefing': 'booked',
        'own.religion': 'Not stated here',
        'own.payAccountKind': 'salary',
        'own.needsAccount': 'no',
        'own.pensionBefore': 'no',
        'own.hasNoFamily': 'no',
        'own.dependentParents': 'father',
        'own.inLawsDependent': 'no',
        'own.wageCertificate': 'later',
        'own.cityKind': 'other',
        'own.propertyUse': 'self',
        'own.conflict': 'no',
        'own.inductionState': 'booked',
      };
      const view = await myKit(who);
      await saveMyKitAnswers(t.client.db, await cand(who), answersTo(view.questions, given));
      const caseId = await caseIdOf(who);
      await as(hr, async (s) => {
        const desk = (await getCaseKit(s, caseId)) as KitView;
        await saveCaseKitAnswers(s, caseId, answersTo(desk.questions, given));
      });
      const parts = [
        { by: finance, party: 'finance', forms: [TQ(4), TQ(10)] },
        { by: hr2, party: 'safety', forms: [TQ(13), TQ(14)] },
        { by: stores, party: 'it', forms: [TQ(13)] },
      ] as const;
      for (const { by, party, forms } of parts) {
        for (const form of forms) {
          await as(by, async (s) => {
            const part = await getMyKitPart(s, caseId, form, party);
            await saveMyKitPart(s, caseId, form, party, answersTo(part.questions, given));
          });
        }
      }
    };

    /** What each form must show, in the order the paper has it. */
    const expected = (who: New): Record<string, string[]> => {
      const n = seeds[who];
      const name = names[who];
      const yard = who === 'yard';
      const father = `Father ${n} Demo`;
      const joined = printDate(JOIN);
      const gender = yard ? 'XFemale' : 'XMale';
      const last4 = (value: string) => `••••${value.slice(-4)}`;
      return {
        [TQ(1)]: [
          'Papers handed in',
          'Name of employee',
          name,
          'Staff number',
          'Role',
          'Team',
          'First day',
          joined,
          'Place or project',
          'Checked by',
          'verifierName',
          'Needed from',
          'Signed offer and appointment letters',
          'Tax card copy',
          'National identity card copy',
          'Second photo identity',
          'Proof of both addresses',
          'Recent colour photographs',
          'School and trade certificates',
          'Degree and marksheets',
          'Trade or safety certificates',
          'Cancelled cheque or passbook page',
          'Release letter of the last employer',
          ...(yard ? ['Experienced', 'Not applicable'] : ['Experienced']),
          'Acceptance of resignation',
          'Three recent salary slips',
          'Earlier income and tax sheet',
          'Fund passbook and insurance card',
          'Fitness for work at height',
          ...(yard ? ['Site staff'] : ['Site staff', 'Not applicable']),
          'within three weeks',
          'Handed in by',
          'Checked for the company',
        ],
        [TQ(2)]: [
          'Report for duty',
          'To the head of people',
          'reporting for the post of',
          'offerRef',
          DATE,
          'Mr/Ms/Mx',
          name,
          'son/daughter/spouse/child',
          father,
          'report on',
          joined,
          '09:30',
          'Reporting at',
          yard ? 'XField site' : 'XNorth office',
          ...(yard ? ['Site name', 'Ridge Field'] : []),
          'Name in capitals',
          name,
          'Day of joining',
          joined,
          'Hour of reporting',
          '09:30',
          'Project code',
          'siteCode',
          'Reports to',
          'XOn probation',
          'Own email',
          `${who}@example.test`,
          'Letter reference',
          'offerRef',
          'X6 months',
          'For office use',
          'XMade',
          'Reader number',
          'gateId',
          'XCompleted',
          'workplace',
          'Induction date',
          DATE,
          'Employee',
          'Manager or project lead',
          'Accepted for the company',
        ],
        [TQ(3)]: [
          'Personal particulars',
          'Name as on identity card',
          name,
          'Father',
          father,
          'Mother',
          `Mother ${n} Demo`,
          'Spouse',
          `Spouse ${n} Demo`,
          'Born on',
          '23/08/1994',
          gender,
          'XMarried',
          'Married on',
          '05/11/2022',
          'Blood group',
          'B+',
          'Indian',
          'Tax card number',
          pan(n),
          'Identity number',
          aadhaar(n),
          'Driving licence',
          last4(`DL${n}00008765`),
          '08/07/2032',
          'Passport',
          last4(`PA${n}4321`),
          '06/05/2031',
          'Fund account number',
          uan(n),
          'State insurance number',
          esicOf(who),
          'First mobile',
          'Own email',
          `${who}@example.test`,
          '2. Homes',
          `${n} Invented Road`,
          '411001',
          'XYes',
          'Permanent home',
          '3. Emergency',
          `Kin ${n} Demo`,
          '9000041111',
          'contactCity',
          '4. Family and dependants',
          father,
          'familyGender',
          '5. Qualifications',
          'Tenth standard',
          'Twelfth or trade',
          'First degree',
          'B.E. Electrical',
          'Invented Institute',
          '2016',
          'Higher degree',
          'Trade certificates',
          '6. Earlier posts',
          ...(yard
            ? []
            : ['Earlier Works Demo', 'Technician', '07/2016', '06/2026', AMOUNT, 'Moving city']),
          '7. Health and record',
          'XNone',
          'Past legal',
          'XNone',
          'Record checked and entered by',
        ],
        [TQ(4)]: [
          'Salary account mandate',
          name,
          'Tax card number',
          pan(n),
          'Mobile the bank knows',
          '9000077777',
          'Holder as the bank writes it',
          name,
          'Invented Bank',
          'Account number',
          account(n),
          'Account number once more',
          account(n),
          IFSC,
          'XSalary account',
          'Open a new one',
          'XNo',
          'The details are mine',
          'Lawful deductions',
          'notice of any change',
          'Cheque attached',
          'XYes',
          'Mandate of',
          'Checked by accounts',
        ],
        [TQ(5)]: [
          'Screening and data consent',
          name,
          'Maiden or earlier name',
          'formerName',
          '23/08/1994',
          'Father or guardian',
          father,
          gender,
          'Identity number',
          last4(aadhaar(n)),
          'Tax card number',
          last4(pan(n)),
          'Post offered',
          '2. Referees',
          'Invented Org',
          'ref.one@example.test',
          '3. Screening',
          'Studies and certificates',
          'Identity papers',
          '4. Personal data',
          'XI consent to the use of my data',
          'XI consent to screening',
          'Started on',
          DATE,
          'XClear',
          'Consent of',
          'Screening desk',
        ],
        [TQ(6)]: [
          'Form 11',
          '1. Name of member',
          name,
          'XFather',
          father,
          '23/08/1994',
          gender,
          'XMarried',
          `${who}@example.test`,
          '6. Were you earlier a member',
          'XNo',
          '7. Were you earlier a member',
          'XNo',
          'Universal account number',
          uan(n),
          '9. International worker details',
          'XNo',
          'c) Passport',
          '06/05/2031',
          '10. Identity records',
          account(n),
          IFSC,
          aadhaar(n),
          pan(n),
          'Undertaking',
          'Declaration of the employer',
          'joined on',
          joined,
          'fundNumber',
          'B. Universal number allotted',
          uan(n),
          'C. Records verified',
          'XYes',
          'Member',
          'Signatory and seal',
        ],
        [TQ(7)]: [
          'Form 2',
          'Member in capitals',
          name,
          'Father or husband',
          father,
          'Gender',
          ...(yard ? ['M', 'XF'] : ['XM', 'F']),
          'XMarried',
          'Account number',
          uan(n),
          joined,
          'Permanent home',
          'Part A',
          'Guardian address',
          `Mother ${n} Demo`,
          'nomineeAddress',
          'I have no family',
          'father/mother/parents is or are reliant',
          'Part B',
          `Spouse ${n} Demo`,
          'familyAddress',
          'Naming for a monthly pension',
          'pensionNomineeName',
          DATE,
          'pensionNomineeRelation',
          'Subscriber',
          'Employer certificate',
          'in my presence',
        ],
        [TQ(8)]: [
          'Form F',
          '1. I,',
          name,
          '3. I have no family',
          '4a. My',
          '4b. My husband',
          '5. This naming',
          'Nominees',
          `Spouse ${n} Demo`,
          'nomineeAddress',
          'Statement of the employee',
          '1. Name in full',
          name,
          gender,
          '3. Religion',
          'Not stated here',
          'XMarried',
          '5. Department or site',
          '6. Post held',
          '7. Appointed on',
          joined,
          '8. Home town',
          'Pune',
          '9. Permanent address',
          `${n} Invented Road`,
          'witnessName first',
          'witnessAddress first',
          'witnessName second',
          'Witness one',
          'Witness two',
          'Signature or thumb mark',
          'verified and recorded',
          'Copy handed over',
        ],
        ...(yard
          ? {
              [TQ(9)]: [
                'State insurance particulars',
                'XApplies',
                name,
                'Insurance number',
                esicOf(who),
                father,
                '23/08/1994',
                gender,
                'XMarried',
                joined,
                aadhaar(n),
                'Present home',
                'clinicSelf',
                'clinicFamily',
                'insuranceNomineeName',
                'insuranceNomineeRelation',
                'insuranceNomineeAddress',
                '3. Family for medical benefit',
                `Mother ${n} Demo`,
                '03/03/1965',
                'Yes',
                'Pune',
                'employerStateCode',
                'Insured person',
                'Authorised for the employer',
              ],
            }
          : {}),
        [TQ(10)]: [
          'Tax choice and declaration',
          name,
          'Tax card number',
          pan(n),
          'taxYear',
          'XOld regime',
          '2. Earlier employer',
          ...(yard ? [] : ['Earlier Works Demo']),
          'previousTan',
          DATE,
          DATE,
          ...(yard ? [] : ['3,00,000.00', '1.00']),
          'Levy and fund taken',
          AMOUNT,
          'XWill follow',
          'Monthly rent',
          AMOUNT,
          'XElsewhere',
          'landlord',
          'landlordTax',
          'Invented note',
          'Interest payable',
          AMOUNT,
          'lender',
          'lenderTax',
          'Travel claim',
          AMOUNT,
          'XLived in',
          '80C',
          '1.5 lakh',
          '1,50,000.00',
          '80CCD',
          '80D',
          '25,000.00',
          '80E',
          '80G',
          '10,000.00',
          'certify that what is stated',
          'XYes',
          'Declared by',
          'Received by accounts',
        ],
        [TQ(11)]: [
          'Confidence and ownership undertaking',
          name,
          `${n} Invented Road`,
          '1. What is confidential',
          '2. Keeping it secret',
          '3. Ownership of what I make',
          '4. Nothing from before',
          '5. Giving things back',
          '6. Lasting effect and law',
          'Accepted by',
          'Witness',
        ],
        [TQ(12)]: [
          'Policies read',
          name,
          'Staff handbook',
          'XYes',
          'Ethics and gifts',
          'XYes',
          'Respect at work',
          'XYes',
          'Health and safety',
          'XYes',
          'Leave and attendance',
          'XYes',
          'Use of systems',
          'XYes',
          'Conflicts and second jobs',
          'XYes',
          'Travel and expenses',
          'XYes',
          'XAwareness session booked',
          'XNothing to declare',
          'Acknowledged by',
          'Briefed by',
        ],
        [TQ(13)]: [
          'Equipment, access and gear',
          name,
          'Issued on',
          DATE,
          'officialMail',
          'Reports to',
          'Computer and charger',
          'Invented Computer',
          'TAG Computer',
          'XGood',
          'XYes',
          'Office or site pass',
          'Invented Gate pass',
          '2. Protective gear',
          'Hard hat',
          'gearSize helmet',
          'gearBatch helmet',
          'XNew',
          'XYes',
          'Meter, harness or tablet',
          '3. Systems',
          'Mail and office suite',
          'systemUser mail',
          'systemBy mail',
          'XActive',
          'Plant and purchase portals',
          'XActive',
          '4. Custody',
          'All returns on leaving',
          'Received by',
          'Issued by',
          'Return clearance',
          'Cleared by',
          'Cleared on',
          'Stores sign on return',
        ],
        [TQ(14)]: [
          'Site safety undertaking',
          name,
          'Project or unit',
          ...(yard ? ['Ridge Field'] : []),
          'B+',
          `Kin ${n} Demo`,
          '9000041111',
          '1. Safety rules',
          'Protective gear',
          'XYes',
          'Live circuits',
          'XYes',
          'Height and lifting',
          'XYes',
          'Fit for duty',
          'XYes',
          'Driving',
          'XYes',
          'Reporting',
          'XYes',
          '2. Fitness and movement',
          'safety induction',
          'XBooked',
          'Undertaking of',
          'Safety officer',
          'People desk or project head',
        ],
      };
    };

    it('prints every form for both joiners: fields in order, the right boxes, one answer everywhere', async () => {
      for (const who of NEW) {
        const lists = expected(who);
        expect(Object.keys(lists).sort()).toEqual(applies(who));
        for (const form of applies(who)) {
          const sheet = (await printed(who, form)).join('');
          // An empty entry is a value this joiner does not have.
          expectInOrder(sheet, [form, 'PEOPLEDESK', ...lists[form]!.filter(Boolean)]);
          // A floated box is painted out of turn, so it is not in the ordered list.
          if (form === TQ(3)) expect(sheet).toContain(squash('Photograph here'));
          // The joiner's name, given once, is on every form.
          expect(sheet, form).toContain(squash(names[who]));
          for (const other of ['XMale', 'XFemale'].filter(
            (x) => x !== (who === 'yard' ? 'XFemale' : 'XMale'),
          )) {
            expect(sheet, `${form} ${other}`).not.toContain(other);
          }
        }
      }
    }, 600_000);

    it('strikes out the choices not made', async () => {
      for (const who of NEW) {
        const actor = await cand(who);
        const report = (await previewMyKit(t.client.db, actor, TQ(2), deps())).html;
        const [kept, struck] = who === 'yard' ? ['daughter', 'son'] : ['son', 'daughter'];
        expect(report).toContain(`<span>${kept}</span>`);
        expect(report).toContain(`<s>${struck}</s>`);
        expect(report).toContain('<s>spouse</s>');
        const nomination = (await previewMyKit(t.client.db, actor, TQ(7), deps())).html;
        expect(nomination).toContain('<s>1. I certify that I have no family');
        expect(nomination).toContain('<span>father</span> / <s>mother</s> / <s>parents</s>');
      }
    });

    /** Each page's size and text items, as the PDF places them. */
    const layout = async (bytes: Uint8Array) => {
      const task = getDocument({
        data: new Uint8Array(bytes),
        useSystemFonts: false,
        verbosity: 0,
      });
      const pdf = await task.promise;
      const pages: { width: number; height: number; items: TextItem[] }[] = [];
      for (let n = 1; n <= pdf.numPages; n++) {
        const page = await pdf.getPage(n);
        const { width, height } = page.getViewport({ scale: 1 });
        const items: TextItem[] = [];
        for (const item of (await page.getTextContent()).items) {
          if (!('str' in item) || !item.str.trim()) continue;
          const [x, y] = [item.transform[4] as number, item.transform[5] as number];
          items.push({ text: item.str, x, y, width: item.width, height: item.height });
        }
        pages.push({ width, height, items });
      }
      await task.destroy();
      return pages;
    };

    /** Every word the kit itself puts on paper (its blanks filled with nothing). */
    const wordsOfKit = () => {
      const printedKeys = new Set([
        'title',
        'subtitle',
        'text',
        'label',
        'description',
        'requirement',
        'statement',
        'cells',
        'departmentLabel',
        'applicability',
        'footer',
        'strapline',
        'addresses',
        'contactLine',
        'submitted',
        'verified',
        'remarks',
        'status',
      ]);
      const strings: string[] = [];
      const walk = (value: unknown, key: string) => {
        if (typeof value === 'string') {
          if (printedKeys.has(key)) strings.push(value);
        } else if (Array.isArray(value)) value.forEach((v) => walk(v, key));
        else if (value && typeof value === 'object')
          for (const [k, v] of Object.entries(value)) walk(v, k);
      };
      const { kit, forms } = fullShapeKit();
      walk({ ...kit, answers: [] }, '');
      walk(forms, '');
      const words = strings.flatMap((value) =>
        value
          .replace(/\{\{\s*choose:[^|}]+\|([^}]*)\}\}/g, (_, options: string) =>
            options
              .split('|')
              .map((o) => o.split('=')[1])
              .join(' '),
          )
          .replace(/\{\{[^}]*\}\}/g, ' ')
          // A line may break after a hyphen or a slash: each side is a word.
          .split(/[\s/-]+/),
      );
      return [...new Set(words.filter(Boolean))];
    };

    /** The names of the faces a PDF carries, without the subset's six letters. */
    const facesOf = (bytes: Uint8Array) =>
      new Set(
        [
          ...Buffer.from(bytes)
            .toString('latin1')
            .matchAll(/\/(?:FontName|BaseFont)\s*\/([^\s/<>[\]()]+)/g),
        ].map((match) => match[1]!.replace(/^[A-Z]{6}\+/, '')),
      );

    it('prints the pack in the bundled face, whatever the machine has', async () => {
      // A page with nothing on it but core's footer line, to know which face that line brings.
      const footer = facesOf(
        await renderer.render({
          html: '<!doctype html><html><body></body></html>',
          footerLeft: 'Confidential',
        }),
      );
      const { renderId } = await printMyKit(t.client.db, await cand('yard'), null, deps());
      await sweep();
      const [row] = await q<{ document_id: string }>(
        `select document_id from onboarding_kit_renders where id = $1`,
        [renderId],
      );
      const faces = [...facesOf(await bytesOfDocument(row!.document_id))];
      expect(faces.some((face) => face.startsWith('Inter'))).toBe(true);
      expect(faces.filter((face) => !face.startsWith('Inter') && !footer.has(face))).toEqual([]);
    }, 180_000);

    it('prints the whole pack inside its margins, with no word broken', async () => {
      const TEN_MM = (10 / 25.4) * 72;
      const lines = new Set<string>();
      for (const who of NEW) {
        const { renderId } = await printMyKit(t.client.db, await cand(who), null, deps());
        await sweep();
        const [row] = await q<{ document_id: string }>(
          `select document_id from onboarding_kit_renders where id = $1`,
          [renderId],
        );
        const bytes = await bytesOfDocument(row!.document_id);
        const pages = await layout(bytes);
        const outside: string[] = [];
        pages.forEach((page, i) => {
          const byLine = new Map<number, TextItem[]>();
          for (const item of page.items) {
            if (
              item.x < TEN_MM ||
              item.y < TEN_MM ||
              item.x + item.width > page.width - TEN_MM ||
              item.y + item.height > page.height - TEN_MM
            )
              outside.push(
                `page ${i + 1} (${Math.round(item.x)},${Math.round(item.y)}) ${item.text}`,
              );
          }
          for (const item of page.items) {
            const at = Math.round(item.y);
            byLine.set(at, [...(byLine.get(at) ?? []), item]);
          }
          for (const line of byLine.values()) {
            lines.add(
              squash(
                line
                  .sort((a, b) => a.x - b.x)
                  .map((x) => x.text)
                  .join(''),
              ),
            );
          }
          const text = squash(page.items.map((x) => x.text).join(''));
          expect(text).toContain(`Page${i + 1}of${pages.length}`);
          expect(text).toContain(squash('Confidential: people desk.'));
        });
        expect(outside.slice(0, 8), `${who}: text within 10 mm of an edge`).toEqual([]);
      }
      const all = [...lines];
      // A typeset apostrophe does not come back from the PDF's text as it went in.
      const plain = (value: string) => value.replace(/[’ʼ']/g, '');
      const whole = all.map(plain);
      const broken = wordsOfKit().filter(
        (word) => !whole.some((line) => line.includes(plain(word))),
      );
      expect(broken).toEqual([]);
    }, 600_000);

    const statedPages = (code: string) =>
      fullShapeKit().forms.find((f) => f.code === code)!.layout!.pages!;

    it('fills the pages the paper fills: one a form, two for the particulars, sixteen in all', async () => {
      const over: string[] = [];
      for (const who of NEW) {
        for (const form of applies(who)) {
          const pages = (await printed(who, form)).length;
          if (pages !== statedPages(form))
            over.push(`${who} ${form}: ${pages} pages, the paper has ${statedPages(form)}`);
        }
      }
      expect(over).toEqual([]);
      // The cover, fourteen forms and the second page of the particulars.
      expect((await printed('yard', null)).length).toBe(16);
      expect((await printed('clerk', null)).length).toBe(15);
    }, 600_000);

    it('tells HR when a joiner’s own print runs past the pages a form is meant to fill', async () => {
      const caseId = await caseIdOf('clerk');
      const view = async () => (await as(hr, (s) => getCaseKit(s, caseId))) as KitView;
      expect((await view()).overruns).toEqual([]);
      // Answers far longer than any sample, in four places of one form.
      const places = ['own.offerRef', 'own.siteCode', 'own.gateId', 'own.workplace'];
      const answer = (value: (ref: string) => string) =>
        as(hr, (s) =>
          saveCaseKitAnswers(s, caseId, Object.fromEntries(places.map((p) => [p, value(p)]))),
        );
      await answer(() => 'A very long entry '.repeat(27).trim());
      await printed('clerk', TQ(2));
      expect((await view()).overruns).toEqual([{ code: TQ(2), pages: 2, stated: 1 }]);
      // The joiner's own view does not carry it.
      expect((await myKit('clerk')).overruns).toEqual([]);
      // A later print that fits takes the warning off.
      await answer((ref) => ref.slice(4));
      await printed('clerk', TQ(2));
      expect((await view()).overruns).toEqual([]);
    }, 180_000);

    it('never puts a signature box on a page without the text it signs', async () => {
      const boxes = fullShapeKit()
        .forms.flatMap((f) => signatureSlots(f))
        .flatMap((slot) => [slot.title, slot.statement ?? '']);
      // Longest first, so a title inside another is not left in pieces.
      const furniture = [
        ...boxes,
        'Signature',
        'Employee code:',
        'Designation:',
        'Name:',
        'Date:',
        'Place:',
      ]
        .filter(Boolean)
        .map(squash)
        .sort((a, b) => b.length - a.length);
      for (const who of NEW) {
        const { renderId } = await printMyKit(t.client.db, await cand(who), null, deps());
        await sweep();
        const [row] = await q<{ document_id: string }>(
          `select document_id from onboarding_kit_renders where id = $1`,
          [renderId],
        );
        const pages = await layout(await bytesOfDocument(row!.document_id));
        pages.forEach((page, i) => {
          // Between the running header and the footer.
          let body = squash(
            page.items
              .filter((item) => item.y > 75 && item.y < page.height - 112)
              .map((item) => item.text)
              .join(''),
          ).replace(/TQ-\d\d·revision3·answersfingerprint[0-9A-F]+/g, '');
          for (const piece of furniture) body = body.split(piece).join('');
          expect(body.length, `${who} page ${i + 1}: only signature boxes`).toBeGreaterThan(20);
        });
      }
    }, 600_000);

    it('tells the designer whether each form fits its pages, and at what setting if not', async () => {
      // A pass counts a handful of forms; the kit has fourteen and a cover.
      for (let pass = 0; pass < 4; pass += 1) await sweep();
      const configuration = await as(approver, (s) => readKitConfiguration(s));
      const found = Object.entries(configuration.fits);
      expect(found).toHaveLength(15);
      expect(
        found.filter(([, fit]) => fit === 'checking' || fit.pages > fit.stated),
        'forms that do not fit, or were not counted',
      ).toEqual([]);

      const header = { entity: { legalName: 'Invented Works', addressLines: [] } };
      const { kit } = fullShapeKit();
      const paragraphs = (count: number) => ({
        code: 'TQ-99',
        title: 'Long wording',
        applicability: 'Everyone',
        layout: { pages: 1 },
        blocks: Array.from({ length: count }, (_, i) => ({
          kind: 'text' as const,
          text: `${i + 1}. A sentence of the company’s wording, long enough to fill one line.`,
        })),
      });
      // Far too much for one page at any setting a person can read.
      const never = await measureForm(renderer, kit, header, paragraphs(60));
      expect(never).toMatchObject({ stated: 1, fitsAt: null });
      expect(never!.pages).toBeGreaterThan(1);
      // Somewhere between one and sixty lines there is a length that only a smaller type holds.
      let smaller = null;
      for (let count = 34; count <= 56 && !smaller; count += 2) {
        const fit = await measureForm(renderer, kit, header, paragraphs(count));
        if (fit!.pages > 1) smaller = fit!.fitsAt;
      }
      expect(smaller).not.toBeNull();
      expect(smaller!.typeSize).toBeGreaterThanOrEqual(7.5);
      expect(smaller!.rowHeight).toBeGreaterThanOrEqual(4.5);
    }, 600_000);

    it('takes the return line from the stores once the person is leaving, and not before', async () => {
      const caseId = await caseIdOf('yard');
      const statusOf = async () =>
        formOf((await as(hr, (s) => getCaseKit(s, caseId))) as KitView, TQ(13)).status;
      const before = await as(stores, (s) => getMyKitPart(s, caseId, TQ(13), 'it'));
      expect(before.slots.map((x) => x.id)).toEqual(['it']);
      expect(before.html).not.toContain('Stores sign on return');
      expect(
        await codeOf(
          as(stores, (s) => prepareMyPartSignature(s, caseId, TQ(13), 'it', 'itReturn', deps())),
        ),
      ).toBeDefined();
      const status = await statusOf();

      const [row] = await q<{ person_id: string }>(
        `select person_id from onboarding_cases where id = $1`,
        [caseId],
      );
      leaver = row!.person_id;
      asked.length = 0;
      // Somebody who signs nothing at exit sees no part, and the assets list is not even read.
      expect(await as(plain, (s) => listMyKitParts(s))).toEqual([]);
      expect(asked).toEqual([]);
      // A stores signer for another department sees nothing of this case.
      const [other] = await q<{ code: string }>(
        `select d.code from departments d where d.org_id = $1
          and d.id <> (select department_id from onboarding_cases where id = $2) order by d.code limit 1`,
        [t.orgId, caseId],
      );
      const elsewhere = await createStaffWithRole(t, {
        name: 'Dev Demo-Elsewhere',
        roleKey: 'admin',
        scope: { department: other!.code },
      });
      const theirs = await as(elsewhere, (s) => listMyKitParts(s));
      expect(theirs.filter((p) => p.caseId === caseId)).toEqual([]);
      expect(await codeOf(as(elsewhere, (s) => getMyKitPart(s, caseId, TQ(13), 'it')))).toBe(
        'errors.core.notFound',
      );
      asked.length = 0;
      const listed = await as(stores, (s) => listMyKitParts(s));
      expect(
        listed.filter((p) => p.caseId === caseId).map((p) => [p.code, p.party]),
      ).toContainEqual([TQ(13), 'it']);
      // Read as the signer themself, never as the system.
      expect(asked).toEqual([stores.id]);
      const part = await as(stores, (s) => getMyKitPart(s, caseId, TQ(13), 'it'));
      expect(part.slots.map((x) => x.id)).toEqual(['it', 'itReturn']);
      expect(part.html).toContain('Stores sign on return');
      expect(part.html).toContain('31/03/2027');

      const { renderId } = await as(stores, (s) =>
        prepareMyPartSignature(s, caseId, TQ(13), 'it', 'itReturn', deps()),
      );
      await sweep();
      await as(stores, (s) => signCaseKit(s, caseId, renderId, typed, deps()));
      const after = await as(stores, (s) => getMyKitPart(s, caseId, TQ(13), 'it'));
      expect(after.slots.find((x) => x.id === 'itReturn')!.state).toBe('signed');
      // The return line is its own: the joining form stands where it stood.
      expect(await statusOf()).toBe(status);
      expect((await printed('yard', TQ(13))).join('')).toContain(squash('Stores sign on return'));

      // HR checks the joining form, then files the return line's scan: the tick stays.
      const filed = async (slot?: string) => {
        const bytes = tinyPdf();
        const ticket = await as(hr, (s) =>
          requestCaseKitScan(
            s,
            caseId,
            TQ(13),
            { fileName: 'return.pdf', mediaType: 'application/pdf', sizeBytes: bytes.length },
            deps(),
          ),
        );
        await putBytes(ticket.intentId, bytes);
        await as(hr, (s) => completeCaseKitScan(s, caseId, TQ(13), ticket.intentId, deps(), slot));
      };
      const form = async () =>
        formOf((await as(hr, (s) => getCaseKit(s, caseId))) as KitView, TQ(13));
      await filed();
      await as(hr2, async (s) => {
        const view = (await getCaseKit(s, caseId)) as KitView;
        await verifyCaseForm(s, caseId, TQ(13), true, formOf(view, TQ(13)).seal);
      });
      expect((await form()).verified).toBe(true);
      await filed();
      expect((await form()).verified).toBe(true);
      expect((await form()).slots.find((x) => x.id === 'itReturn')!.state).toBe('paper');

      // Two boxes on leaving: the scan goes to the one HR names, not to the first of them.
      const two = fullShapeKit();
      const gear = two.forms.find((f) => f.code === TQ(13))!;
      gear.blocks = [
        ...gear.blocks,
        {
          kind: 'signatures',
          slots: [
            {
              id: 'handover',
              party: 'hr',
              title: 'Desk signs on return',
              how: 'either',
              lines: ['name', 'date'],
              atExit: true,
            },
          ],
        },
      ];
      await as(approver, (s) => importKit(s, two));
      await filed('handover');
      expect(
        await q(
          `select slot from onboarding_kit_renders
            where case_id = $1 and form_code = $2 and purpose = 'paper' and not superseded
            order by created_at desc limit 1`,
          [caseId, TQ(13)],
        ),
      ).toEqual([{ slot: 'handover' }]);
      await as(approver, (s) => importKit(s, fullShapeKit()));
    }, 180_000);
  });

  describe('what the first review found', () => {
    const TQ = (n: number) => `TQ-${String(n).padStart(2, '0')}`;
    const slotsOf = async (form: string) =>
      formOf(await myKit('clerk'), form).slots.map((x) => [x.id, x.state]);
    const desk = async (caseId: string) => (await as(hr, (s) => getCaseKit(s, caseId))) as KitView;

    it('binds HR’s tick to the copy HR saw, and takes no other while it stands', async () => {
      const actor = await cand('clerk');
      const caseId = await caseIdOf('clerk');
      await prepareMySignature(t.client.db, actor, TQ(12), 'joiner', deps());
      await sweep();
      const mine = formOf(await myKit('clerk'), TQ(12)).slots.find((x) => x.id === 'joiner')!;
      await signMyKit(t.client.db, actor, mine.renderId!, typed, deps());
      await as(hr, (s) => prepareCaseSignature(s, caseId, TQ(12), 'hr', deps()));
      await sweep();
      const box = (await desk(caseId)).forms
        .find((f) => f.code === TQ(12))!
        .slots.find((x) => x.id === 'hr')!;
      await as(hr, (s) => signCaseKit(s, caseId, box.renderId!, typed, deps()));
      await tick(hr2, caseId, TQ(12));
      expect(
        await codeOf(
          requestMyKitScan(
            t.client.db,
            actor,
            TQ(12),
            { fileName: 'any.pdf', mediaType: 'application/pdf', sizeBytes: 100 },
            deps(),
          ),
        ),
      ).toBe('errors.onboarding.kit.verifiedCopy');
      // Once the tick is taken back an upload is taken, for their own box: HR's stays as signed.
      await as(hr2, (s) => verifyCaseForm(s, caseId, TQ(12), false));
      await scanOf('clerk', TQ(12));
      // Signed online and still good: the joiner's own upload does not take its place.
      expect(await slotsOf(TQ(12))).toEqual([
        ['joiner', 'signed'],
        ['hr', 'signed'],
      ]);
      // HR's click names what HR saw: a scan HR files in between is not ticked unseen.
      const seen = (await desk(caseId)).forms.find((f) => f.code === TQ(12))!.seal;
      const bytes = tinyPdf();
      const ticket = await as(hr, (s) =>
        requestCaseKitScan(
          s,
          caseId,
          TQ(12),
          { fileName: 'all.pdf', mediaType: 'application/pdf', sizeBytes: bytes.length },
          deps(),
        ),
      );
      await putBytes(ticket.intentId, bytes);
      await as(hr, (s) => completeCaseKitScan(s, caseId, TQ(12), ticket.intentId, deps()));
      expect(await codeOf(as(hr2, (s) => verifyCaseForm(s, caseId, TQ(12), true, seen)))).toBe(
        'errors.onboarding.kit.changed',
      );
      // And the tick is bound to the file's version: a new one takes the tick off.
      await tick(hr2, caseId, TQ(12));
      const status = async () =>
        (await desk(caseId)).forms.find((f) => f.code === TQ(12))!.verified;
      expect(await status()).toBe(true);
      await q(
        `with filed as (
           select d.id as document_id, d.current_version_id as version_id
             from onboarding_kit_renders r join documents d on d.id = r.document_id
            where r.case_id = $1 and r.form_code = $2 and r.purpose = 'paper' and not r.superseded
         ), added as (
           insert into document_versions
           select (jsonb_populate_record(v, jsonb_build_object(
                     'id', gen_random_uuid(), 'version_no', v.version_no + 1))).*
             from document_versions v join filed f on f.version_id = v.id
           returning id, document_id
         )
         update documents d set current_version_id = added.id from added where d.id = added.document_id`,
        [caseId, TQ(12)],
      );
      expect(await status()).toBe(false);
    }, 180_000);

    it('files a scan only under the ticket asked for that form', async () => {
      const actor = await cand('clerk');
      const bytes = tinyPdf();
      const ticket = await requestMyKitScan(
        t.client.db,
        actor,
        TQ(11),
        { fileName: 'one.pdf', mediaType: 'application/pdf', sizeBytes: bytes.length },
        deps(),
      );
      await putBytes(ticket.intentId, bytes);
      expect(
        await codeOf(completeMyKitScan(t.client.db, actor, TQ(12), ticket.intentId, deps())),
      ).toBe('errors.core.notFound');
    });

    it('keeps names out of row keys and out of the record of what was printed', async () => {
      const caseId = await caseIdOf('clerk');
      const rows = await q<{ printed: Record<string, string> }>(
        `select printed from onboarding_kit_renders where case_id = $1`,
        [caseId],
      );
      const views = [await desk(caseId), await myKit('clerk')];
      const keys = [
        ...rows.flatMap((r) => Object.keys(r.printed)),
        ...views.flatMap((v) => v.questions.flatMap((x) => x.rows?.map((row) => row.key) ?? [])),
      ]
        .join(' ')
        .toLowerCase();
      expect(keys).toContain('#r');
      for (const name of ['clerkwork', 'father 74', 'mother 74', 'spouse 74', 'kin 74', 'ref one'])
        expect(keys).not.toContain(name);
    });

    it('seals a company’s money and tax numbers like the record’s own', async () => {
      const caseId = await caseIdOf('clerk');
      await saveMyKitAnswers(t.client.db, await cand('clerk'), {
        'own.previousTan': 'PNEX12345K',
        'own.landlord': 'A/c 50100234567',
      });
      const preview = await as(hr, (s) => previewCaseKit(s, caseId, TQ(10), deps()));
      // A declared tax number, money, and an account number under a question that does not say so.
      expect(preview.html).toContain('•••• 345K');
      expect(preview.html).not.toContain('PNEX12345K');
      expect(preview.html).toContain('•••• 4567');
      expect(preview.html).not.toContain('50100234567');
      expect(preview.html).not.toContain('4,20,000.00');
      const file = fullShapeKit();
      file.kit.answers.push({ key: 'aadhaarNumber', label: 'Again', type: 'text', by: 'joiner' });
      expect(await codeOf(as(approver, (s) => importKit(s, file)))).toBe(
        'errors.onboarding.kit.copiesBuiltin',
      );
    });

    it('asks again before a form made anew under a retired code prints in full', async () => {
      const bankAccount = account(seeds.clerk);
      expect((await printed('clerk', TQ(4))).join('')).toContain(bankAccount);
      await as(approver, (s) => retireKitForm(s, TQ(4)));
      await as(approver, (s) => importKit(s, fullShapeKit()));
      const waiting = await q(
        `select 1 from onboarding_kit_reveals where form_code = $1 and status = 'pending'`,
        [TQ(4)],
      );
      expect(waiting).toHaveLength(1);
      expect((await printed('clerk', TQ(4))).join('')).not.toContain(bankAccount);
    }, 180_000);

    it('prints a statutory layout as a draft until the lawyer confirms it', async () => {
      const actor = await cand('clerk');
      const shown = async () =>
        (await previewMyForm(t.client.db, actor, 'gratuity_nomination')).html;
      expect(await shown()).toContain('This is not the statutory form');
      const settings = await as(approver, (s) => readSettings(s));
      await as(approver, (s) =>
        updateSettings(s, {
          toFollowDays: settings.toFollowDays,
          dueDaysBeforeJoining: settings.dueDaysBeforeJoining,
          reminderDays: settings.reminderDays,
          fyStartMonth: settings.fyStartMonth,
          minorAgeYears: settings.minorAgeYears,
          confirmedForms: ['gratuity_nomination'],
        }),
      );
      // One person's tick is a request: the page stays a draft until a second person approves it.
      expect(await shown()).toContain('This is not the statutory form');
      const [asked] = await q<{ id: string }>(
        `select q.id from approval_requests q join onboarding_kit_reveals r on r.id = q.entity_id
          where r.form_code = 'layout:gratuity_nomination' and q.status = 'pending'`,
      );
      await as(hr2, (s) => approveRequest(s, asked!.id));
      expect(await shown()).not.toContain('This is not the statutory form');
    });

    it('takes no signature from someone who no longer holds the part', async () => {
      const caseId = await caseIdOf('clerk');
      const sam = await createStaffWithRole(t, { name: 'Sam Demo-Safety', roleKey: 'hr_admin' });
      const { renderId } = await as(sam, (s) =>
        prepareMyPartSignature(s, caseId, TQ(14), 'safety', 'safety', deps()),
      );
      await sweep();
      await q(`delete from role_assignments where user_id = $1`, [sam.id]);
      expect(await codeOf(as(sam, (s) => signCaseKit(s, caseId, renderId, typed, deps())))).toBe(
        'errors.core.notFound',
      );
      // Nor on the platform's own screen; and the worker takes the request back.
      const requestId = await requestOf(renderId);
      expect(await codeOf(as(sam, (s) => signKitRequest(s, requestId, typed, deps())))).toBe(
        'errors.core.notFound',
      );
      await sweep();
      expect(await q(`select status from signing_requests where id = $1`, [requestId])).toEqual([
        { status: 'cancelled' },
      ]);
    }, 180_000);

    it('keeps a question sealed, and a layout a draft, until a second person approves', async () => {
      const file = fullShapeKit();
      // Under a name nobody declared: sealed for what it is called, whatever the file says.
      file.kit.answers.push({
        key: 'landlordPan',
        label: 'Owner’s PAN',
        type: 'text',
        by: 'joiner',
        secret: 'none',
      });
      await as(approver, (s) => importKit(s, file));
      const stored = await as(approver, (s) => readKitConfiguration(s));
      expect(stored.kit.answers.find((a) => a.key === 'landlordPan')!.secret).toBe('pan');
      const waiting = await q<{ id: string }>(
        `select q.id from approval_requests q join onboarding_kit_reveals r on r.id = q.entity_id
          where r.form_code = 'answer:landlordPan' and q.status = 'pending'`,
      );
      expect(waiting).toHaveLength(1);
      expect(await codeOf(as(approver, (s) => approveRequest(s, waiting[0]!.id)))).toBe(
        'errors.approvals.makerChecker',
      );
      await as(hr2, (s) => approveRequest(s, waiting[0]!.id));
      const opened = await as(approver, (s) => readKitConfiguration(s));
      expect(opened.kit.answers.find((a) => a.key === 'landlordPan')!.secret).toBe('none');

      const settings = await as(approver, (s) => readSettings(s));
      const change = (confirmedForms: ('pf_nomination' | 'esi_declaration')[]) =>
        as(approver, (s) =>
          updateSettings(s, {
            toFollowDays: settings.toFollowDays,
            dueDaysBeforeJoining: settings.dueDaysBeforeJoining,
            reminderDays: settings.reminderDays,
            fyStartMonth: settings.fyStartMonth,
            minorAgeYears: settings.minorAgeYears,
            confirmedForms,
          }),
        );
      const before = (await change([])).confirmedForms;
      expect(before).toEqual([]);
      expect((await change(['pf_nomination'])).confirmedForms).toEqual([]);
      const [asked] = await q<{ id: string }>(
        `select q.id from approval_requests q join onboarding_kit_reveals r on r.id = q.entity_id
          where r.form_code = 'layout:pf_nomination' and q.status = 'pending'`,
      );
      await as(hr2, (s) => approveRequest(s, asked!.id));
      expect((await as(approver, (s) => readSettings(s))).confirmedForms).toEqual([
        'pf_nomination',
      ]);
      // Unticking takes back what was still waiting.
      await change(['pf_nomination', 'esi_declaration']);
      const [open] = await q<{ id: string }>(
        `select q.id from approval_requests q join onboarding_kit_reveals r on r.id = q.entity_id
          where r.form_code = 'layout:esi_declaration' and q.status = 'pending'`,
      );
      // Sent back to its maker, it is still open; unticking takes that back too.
      await as(hr2, (s) =>
        sendBackRequest(s, open!.id, { comment: 'Which printout was checked?' }),
      );
      await change(['pf_nomination']);
      expect(
        await q(
          `select q.status, r.status as kit from approval_requests q
             join onboarding_kit_reveals r on r.id = q.entity_id
            where r.form_code = 'layout:esi_declaration'`,
        ),
      ).toEqual([{ status: 'withdrawn', kit: 'withdrawn' }]);
    }, 180_000);

    it('asks again when a form goes back to an approved revision with other content', async () => {
      const file = fullShapeKit();
      const bank = file.forms.find((f) => f.code === TQ(4))!;
      bank.blocks = [...bank.blocks, { kind: 'text', text: 'Send a copy to our agent.' }];
      const waiting = () =>
        q(`select 1 from onboarding_kit_reveals where form_code = $1 and status = 'pending'`, [
          TQ(4),
        ]);
      const before = (await waiting()).length;
      await as(approver, (s) => importKit(s, file));
      expect(await waiting()).toHaveLength(before + 1);
      expect((await printed('clerk', TQ(4))).join('')).not.toContain(account(seeds.clerk));
    }, 180_000);

    it('draws the draft notice on statutory pages whatever the stored template says', async () => {
      const actor = await cand('clerk');
      const kinds = ['pf_declaration', 'pf_nomination', 'gratuity_nomination', 'esi_declaration'];
      // A template as a company edited it: no field of ours in it.
      await q(`alter table document_template_versions disable trigger user`);
      await q(
        `update document_template_versions set body_html = '<p>Our own wording.</p>' || body_html
          where template_id in (select id from document_templates
                                 where org_id = $1 and key like '%gratuity%')`,
        [t.orgId],
      );
      await q(`alter table document_template_versions enable trigger user`);
      for (const kind of kinds.filter((k) => k !== 'pf_nomination' && k !== 'esi_declaration')) {
        const { html } = await previewMyForm(
          t.client.db,
          actor,
          kind as 'gratuity_nomination' | 'pf_declaration',
        );
        expect(html, kind).toContain('This is not the statutory form');
        expect(html.includes('Our own wording.'), kind).toBe(kind === 'gratuity_nomination');
      }
    });

    it('counts what the holder signs on the platform’s own screen, checked the same way', async () => {
      const actor = await cand('clerk');
      const caseId = await caseIdOf('clerk');
      await prepareMySignature(t.client.db, actor, TQ(5), 'joiner', deps());
      await sweep();
      const mine = formOf(await myKit('clerk'), TQ(5)).slots.find((x) => x.id === 'joiner')!;
      await as(actor, async (s) =>
        signKitRequest(s, await requestOf(mine.renderId!), typed, deps()),
      );
      const { renderId } = await as(hr, (s) =>
        prepareCaseSignature(s, caseId, TQ(5), 'hr', deps()),
      );
      // Two passes: the second looks at the page the first one made, and leaves it alone.
      await sweep();
      await sweep();
      const requestId = await requestOf(renderId);
      await as(hr, (s) => signKitRequest(s, requestId, typed, deps()));
      const slots = (await desk(caseId)).forms.find((f) => f.code === TQ(5))!.slots;
      expect(slots.map((x) => [x.id, x.state])).toEqual([
        ['joiner', 'signed'],
        ['hr', 'signed'],
      ]);
      // A request that is not for a joining form is core's own.
      expect(
        await as(hr, (s) =>
          signKitRequest(s, '00000000-0000-0000-0000-000000000000', typed, deps()),
        ),
      ).toBeNull();
    }, 180_000);

    it('shows a signer what they themselves entered on the sheet they sign', async () => {
      const caseId = await caseIdOf('clerk');
      await as(hr, (s) => saveCaseKitAnswers(s, caseId, { 'own.verifierName': 'a/c 50100234567' }));
      const { renderId } = await as(hr, (s) =>
        prepareCaseSignature(s, caseId, TQ(1), 'hr', deps()),
      );
      await sweep();
      expect((await as(hr, (s) => getCaseKitFile(s, caseId, renderId, deps()))).state).toBe(
        'ready',
      );
      expect((await pagesOfRender(renderId)).join('')).toContain('50100234567');
      // Once signed, staff with the account rights can open it too, and nobody without them.
      await as(hr, (s) => signCaseKit(s, caseId, renderId, typed, deps()));
      const banker = await reader('kit_sheet_bank', [
        'people.bank.read',
        'sensitive.bank_account.reveal',
      ]);
      const bare = await reader('kit_sheet_bare', []);
      expect((await as(banker, (s) => getCaseKitFile(s, caseId, renderId, deps()))).state).toBe(
        'ready',
      );
      expect(await codeOf(as(bare, (s) => getCaseKitFile(s, caseId, renderId, deps())))).toBe(
        'errors.core.accessDenied',
      );
    }, 180_000);

    it('holds no lock while a page is drawn: a save made meanwhile goes through', async () => {
      const actor = await cand('clerk');
      const caseId = await caseIdOf('clerk');
      await saveMyKitAnswers(t.client.db, actor, { 'own.landlord': 'Mr Demo Owner' });
      await printMyKit(t.client.db, actor, TQ(10), deps());
      let saved = 0;
      const swept = await runFormSweep(t.client.db, {
        ...deps(),
        renderer: {
          fontCss: renderer.fontCss,
          render: async (input) => {
            const name = `Hari Demo-Desk ${++saved}`;
            await as(hr, (s) => saveCaseKitAnswers(s, caseId, { 'own.hrContact': name }));
            return renderer.render(input);
          },
        },
      });
      expect(swept.failed).toBe(0);
      expect(saved).toBeGreaterThan(0);
    }, 60_000);

    it('keeps the shape check on a question declared not sealed until a second person agrees', async () => {
      const actor = await cand('clerk');
      const caseId = await caseIdOf('clerk');
      await saveMyKitAnswers(t.client.db, actor, { 'own.landlord': 'A/c 50100234567' });
      const file = fullShapeKit();
      file.kit.answers.find((a) => a.key === 'landlord')!.secret = 'none';
      await as(approver, (s) => importKit(s, file));
      const shown = async () =>
        (await as(hr, (s) => previewCaseKit(s, caseId, TQ(10), deps()))).html;
      expect(await shown()).not.toContain('50100234567');
      const [asked] = await q<{ id: string }>(
        `select q.id from approval_requests q join onboarding_kit_reveals r on r.id = q.entity_id
          where r.form_code = 'answer:landlord' and q.status = 'pending'`,
      );
      await as(hr2, (s) => approveRequest(s, asked!.id));
      expect(await shown()).toContain('50100234567');
    }, 180_000);

    it('seals what identifies itself, and prints a company’s other long numbers', () => {
      const found = (value: string, label = 'Reference', type: 'text' | 'multiline' = 'text') =>
        shapeKinds({ type, label }, value).sort();
      const card = aadhaar(7);
      const spaced = `${card.slice(0, 4)} ${card.slice(4, 8)} ${card.slice(8)}`;
      expect(found('A/c 50100234567')).toEqual(['bank_account']);
      expect(found('5010 0234 567', 'Account for refunds')).toEqual(['bank_account']);
      expect(found('50100234567 at DEMO0001234')).toEqual(['bank_account']);
      expect(found('DEMO0001234')).toEqual(['bank_account']);
      expect(found(card)).toEqual(['aadhaar']);
      expect(found(spaced.replaceAll(' ', '.'))).toEqual(['aadhaar']);
      expect(found(`given: ${spaced}, seen`, 'Note', 'multiline')).toEqual(['aadhaar']);
      expect(found(`acct 50100234567 and ${spaced}`)).toEqual(['aadhaar', 'bank_account']);
      expect(found('ABCDE1234F')).toEqual(['pan']);
      expect(found('card ABCDE 1234 F')).toEqual(['pan']);
      for (const plain of [
        'TQ/HR/2026/00123',
        'EMP-000123456789',
        'MH12 20110012345',
        '91 98765 43210',
        '+91 98765 43210',
        '020 2612 3456',
        'Flat 12, Sector 4, Pune 411045',
        '98765 43210, 91234 56780',
        '01/07/2026 - 31/03/2027',
        '1234 5678 9012',
        '50100234567',
      ])
        expect(found(plain), plain).toEqual([]);
      // A telephone, a date or a count is never sealed for its shape, whatever it looks like.
      for (const type of ['phone', 'date', 'number'] as const)
        expect(shapeKinds({ type, label: 'Account' }, card), type).toEqual([]);
    });

    it('asks again when a question declared open as a choice becomes a written one', async () => {
      const kitWith = (type: 'choice' | 'text') => {
        const file = fullShapeKit();
        file.kit.answers.push({
          key: 'refNote',
          label: 'Reference note',
          type,
          by: 'joiner',
          secret: 'none',
          ...(type === 'choice' ? { options: [{ value: 'a', label: 'A' }] } : {}),
        });
        return file;
      };
      const waiting = () =>
        q(
          `select 1 from onboarding_kit_reveals
            where form_code = 'answer:refNote' and status = 'pending'`,
        );
      await as(approver, (s) => importKit(s, kitWith('choice')));
      expect(await waiting()).toEqual([]);
      await as(approver, (s) => importKit(s, kitWith('text')));
      expect(await waiting()).toHaveLength(1);
      const stored = await as(approver, (s) => readKitConfiguration(s));
      expect(stored.kit.answers.find((a) => a.key === 'refNote')!.secret).toBeUndefined();
      await as(approver, (s) => importKit(s, fullShapeKit()));
    }, 180_000);

    it('goes on past a page it cannot take back', async () => {
      const pages: { renderId: string; requestId: string }[] = [];
      const signers: string[] = [];
      for (const [who, name] of [
        ['clerk', 'Rai Demo-Safety'],
        ['yard', 'Ola Demo-Safety'],
      ] as const) {
        const signer = await createStaffWithRole(t, { name, roleKey: 'hr_admin' });
        const caseId = await caseIdOf(who);
        const { renderId } = await as(signer, (s) =>
          prepareMyPartSignature(s, caseId, TQ(14), 'safety', 'safety', deps()),
        );
        await sweep();
        pages.push({ renderId, requestId: await requestOf(renderId) });
        signers.push(signer.id);
      }
      // Both lose the part only now: a sweep in between would have taken the first page back.
      await q(`delete from role_assignments where user_id = any($1)`, [signers]);
      const statusOf = async (requestId: string) =>
        (
          await q<{ status: string }>(`select status from signing_requests where id = $1`, [
            requestId,
          ])
        )[0]!.status;
      await q(
        `create function refuse_release() returns trigger language plpgsql
           as $$ begin raise exception 'this row cannot change'; end $$`,
      );
      await q(
        `create trigger refuse_release before update on onboarding_kit_renders for each row
           when (old.id = '${pages[0]!.renderId}') execute function refuse_release()`,
      );
      try {
        expect(await releaseLostParts(t.client.db)).toEqual({ released: 1, failed: 1 });
        expect(await statusOf(pages[0]!.requestId)).toBe('pending');
        expect(await statusOf(pages[1]!.requestId)).toBe('cancelled');
      } finally {
        await q(`drop trigger refuse_release on onboarding_kit_renders`);
        await q(`drop function refuse_release()`);
      }
      expect(await releaseLostParts(t.client.db)).toEqual({ released: 1, failed: 0 });
    }, 180_000);

    const declaration = async (
      kind: 'gratuity_nomination' | 'pf_declaration' | 'pf_nomination',
    ) => {
      const [row] = await q<{
        id: string;
        document_id: string;
        signing_request_id: string;
        render_state: string;
        superseded: boolean;
      }>(
        `select id, document_id, signing_request_id, render_state, superseded from onboarding_forms
          where case_id = $1 and kind = $2 order by created_at desc limit 1`,
        [await caseIdOf('clerk'), kind],
      );
      return row!;
    };
    /** Ticks one more layout, and returns the request that waits for a second person. */
    const confirm = async (kind: 'gratuity_nomination' | 'pf_declaration') => {
      const now = await as(approver, (s) => readSettings(s));
      await as(approver, (s) =>
        updateSettings(s, {
          toFollowDays: now.toFollowDays,
          dueDaysBeforeJoining: now.dueDaysBeforeJoining,
          reminderDays: now.reminderDays,
          fyStartMonth: now.fyStartMonth,
          minorAgeYears: now.minorAgeYears,
          confirmedForms: [...now.confirmedForms, kind] as ('pf_nomination' | typeof kind)[],
        }),
      );
      const [asked] = await q<{ id: string }>(
        `select q.id from approval_requests q join onboarding_kit_reveals r on r.id = q.entity_id
          where r.form_code = $1 and q.status = 'pending'`,
        [`layout:${kind}`],
      );
      return asked!.id;
    };

    it('prints the notice in the file, and draws it again when the layout is confirmed', async () => {
      await prepareMyForm(t.client.db, await cand('clerk'), 'gratuity_nomination');
      await sweep();
      const draft = await declaration('gratuity_nomination');
      const text = async (documentId: string) =>
        (await pdfPages(await bytesOfDocument(documentId))).join('');
      expect(await text(draft.document_id)).toContain(squash('This is not the statutory form'));
      const asked = await confirm('gratuity_nomination');
      await as(hr2, (s) => approveRequest(s, asked));
      expect((await declaration('gratuity_nomination')).render_state).toBe('queued');
      await sweep();
      const drawn = await declaration('gratuity_nomination');
      expect(drawn.document_id).not.toBe(draft.document_id);
      expect(await text(drawn.document_id)).not.toContain(squash('This is not the statutory form'));
      expect(
        await q(`select status from signing_requests where id = $1`, [draft.signing_request_id]),
      ).toEqual([{ status: 'cancelled' }]);
      const logged = await q<{ action: string; before: unknown; after: unknown }>(
        `select action, before, after from audit_log
          where action in ('onboarding.settings.confirm_layout', 'onboarding.form.redraw')
          order by seq desc limit 2`,
      );
      expect(logged.map((x) => x.action).sort()).toEqual([
        'onboarding.form.redraw',
        'onboarding.settings.confirm_layout',
      ]);
      const change = logged.find((x) => x.action === 'onboarding.settings.confirm_layout')!;
      expect(JSON.stringify(change.before)).not.toContain('gratuity_nomination');
      expect(JSON.stringify(change.after)).toContain('gratuity_nomination');
    }, 180_000);

    it('leaves a declaration alone when a signature lands while it is being redrawn', async () => {
      await prepareMyForm(t.client.db, await cand('clerk'), 'pf_declaration');
      await sweep();
      const ready = await declaration('pf_declaration');
      const asked = await confirm('pf_declaration');
      // A signer holds the row, signed but not yet committed, while the approval redraws.
      const signer = await t.client.pool.connect();
      let approving: Promise<unknown>;
      try {
        await signer.query('begin');
        await signer.query(
          `update onboarding_forms set sign_state = 'signed', signed_at = now() where id = $1`,
          [ready.id],
        );
        approving = as(hr2, (s) => approveRequest(s, asked));
        await expect
          .poll(
            async () =>
              (
                await q(
                  `select 1 from pg_stat_activity
                  where datname = current_database() and wait_event_type = 'Lock'`,
                )
              ).length,
          )
          .toBeGreaterThan(0);
        await signer.query('commit');
      } finally {
        signer.release();
      }
      await approving;
      expect(await declaration('pf_declaration')).toEqual(ready);
    }, 180_000);

    it('keeps HR off writing on their own case', async () => {
      const caseId = await caseIdOf('clerk');
      const [row] = await q<{ person_id: string; user_id: string | null }>(
        `select p.id as person_id, p.user_id from people p
           join onboarding_cases c on c.person_id = p.id where c.id = $1`,
        [caseId],
      );
      // A rehired member of HR: the case's person is them.
      await q(`update people set user_id = $1 where id = $2`, [hr.id, row!.person_id]);
      expect(await codeOf(as(hr, (s) => verifyCaseForm(s, caseId, TQ(12), false)))).toBe(
        'errors.core.notFound',
      );
      await q(`update people set user_id = $1 where id = $2`, [row!.user_id, row!.person_id]);
    });

    it('closes a cancelled case: no signing request, no tick', async () => {
      const caseId = await caseIdOf('yard');
      await prepareMySignature(t.client.db, await cand('yard'), TQ(12), 'joiner', deps());
      await as(hr, (s) => cancelCase(s, caseId, 'The offer was withdrawn.'));
      await sweep();
      const open = await q(
        `select 1 from onboarding_kit_renders r join signing_requests q on q.id = r.signing_request_id
          where r.case_id = $1 and q.status = 'pending'`,
        [caseId],
      );
      expect(open).toHaveLength(0);
      expect(await codeOf(as(hr, (s) => verifyCaseForm(s, caseId, TQ(12), false)))).toBe(
        'errors.onboarding.kit.caseCancelled',
      );
    }, 180_000);

    it('asks nothing more of a cancelled case, whatever a layout’s standing', async () => {
      const caseId = await caseIdOf('clerk');
      await prepareMyForm(t.client.db, await cand('clerk'), 'pf_nomination');
      await sweep();
      const ready = await declaration('pf_nomination');
      await as(hr, (s) => cancelCase(s, caseId, 'The offer was withdrawn.'));
      expect((await declaration('pf_nomination')).superseded).toBe(true);
      // Unticking redraws at once, and passes this case by.
      const now = await as(approver, (s) => readSettings(s));
      await as(approver, (s) =>
        updateSettings(s, {
          toFollowDays: now.toFollowDays,
          dueDaysBeforeJoining: now.dueDaysBeforeJoining,
          reminderDays: now.reminderDays,
          fyStartMonth: now.fyStartMonth,
          minorAgeYears: now.minorAgeYears,
          confirmedForms: [],
        }),
      );
      await sweep();
      expect((await declaration('pf_nomination')).document_id).toBe(ready.document_id);
      expect(
        await q(
          `select 1 from onboarding_forms f join signing_requests r on r.id = f.signing_request_id
            where f.case_id = $1 and r.status = 'pending'`,
          [caseId],
        ),
      ).toEqual([]);
    }, 180_000);
  });
});
