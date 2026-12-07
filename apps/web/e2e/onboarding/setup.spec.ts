import { randomBytes } from 'node:crypto';
import { test as setup } from '@playwright/test';
import {
  completeMyUpload,
  decideItem,
  requestMyUpload,
  saveMySection,
  markMyToFollow,
  submitMyItem,
} from '@solarhr/module-onboarding';
import { aadhaar, pan, uan } from '@solarhr/module-onboarding/test-support';
import { signInAs } from '../org/session';
import { closeOrgDb } from '../org/db';
import { signInCandidate } from '../hiring/candidate';
import {
  CANDIDATES,
  ONB_APPROVER_STATE,
  ONB_HR_STATE,
  FIXED_CONSENT_TIME,
  PEOPLE,
  onbCandidateState,
  type OnboardingRunEnv,
} from './env';
import {
  acceptedOfferFor,
  actorById,
  as,
  caseIdOf,
  closeOnboardingDb,
  createOnboardingOpening,
  database_,
  putUpload,
  query,
  restoreOnboardingData,
  runDates,
  setFinancialYearStart,
  tinyPdf,
  sampleCardPng,
  tinyPng,
  writeEnv,
} from './support';

/**
 * Starts the onboarding tests from clean data of this package's own: an opening on a vacant seat, six
 * candidates whose offers are accepted through the offers services (so the cases open by the hook), and
 * two HR logins. Two cases are brought part-way for the screen checks: "screens" (some items sent, one sent back
 * with a note, one promised for later, one waiting for the original to be seen) and "keyboard" (items waiting
 * for a decision). Signs in the people the specs use.
 */
const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('restore the data, accept the offers and sign in', async ({ browser, baseURL }) => {
  setup.setTimeout(600_000);
  await restoreOnboardingData();
  const dates = runDates();
  const { goodPay } = await createOnboardingOpening(dates.joiningDate);
  // The financial year starts the month after joining, so the joiners always join part-way through one (on any day).
  await setFinancialYearStart((Number(dates.joiningDate.slice(5, 7)) % 12) + 1);

  const hrContext = await browser.newContext(own(baseURL!));
  const hr = await signInAs(hrContext, baseURL!, PEOPLE.hr, ['hr_executive']);
  await hrContext.storageState({ path: ONB_HR_STATE });
  const approverContext = await browser.newContext(own(baseURL!));
  const approver = await signInAs(approverContext, baseURL!, PEOPLE.approver, ['hr_admin']);
  await approverContext.storageState({ path: ONB_APPROVER_STATE });
  await approverContext.close();
  const hrActor = await actorById(hr.id);
  const approverActor = await actorById(approver.id);

  const env: OnboardingRunEnv = {
    ...dates,
    applications: {},
    cases: {},
    users: {},
    documentPendingOriginal: 'doc:highest_qualification',
  };
  for (const key of Object.keys(CANDIDATES)) {
    // The pay of the "esi" joiner is as everyone's; the breakdown is what carries the ESI line.
    const made = await acceptedOfferFor(key, dates, goodPay, hrActor, approverActor, {
      esi: key === 'esi',
    });
    env.applications[key] = made.applicationId;
    env.cases[key] = await caseIdOf(made.applicationId);
  }

  const db = (await database_()).db;
  const candidate = async (key: string) =>
    actorById(
      (
        await (
          await database_()
        ).pool.query<{ id: string }>(`select id from users where phone_number = $1`, [
          `+91${CANDIDATES[key]!.phone}`,
        ])
      ).rows[0]!.id,
    );
  const save = async (key: string, section: string, data: unknown) =>
    saveMySection(db, await candidate(key), section, data);
  const send = async (key: string, item: string) => submitMyItem(db, await candidate(key), item);
  const upload = async (key: string, item: string, image = false, card = false) => {
    const actor = await candidate(key);
    const bytes = card ? sampleCardPng() : image ? tinyPng() : tinyPdf();
    const mediaType = image ? 'image/png' : 'application/pdf';
    const ticket = await requestMyUpload(db, actor, item, {
      fileName: `${item.replace(':', '-')}.${image ? 'png' : 'pdf'}`,
      mediaType,
      sizeBytes: bytes.length,
    });
    await putUpload(ticket.intentId, bytes, mediaType);
    await completeMyUpload(db, actor, item, ticket.intentId);
  };
  const personal = {
    dateOfBirth: '1996-03-09',
    gender: 'female',
    maritalStatus: 'single',
    nationality: 'Indian',
    personalEmail: 'joiner@example.test',
    firstJob: false,
  };
  const address = {
    current: { line1: '12 Demo Lane', city: 'Ahmedabad', stateCode: 'GJ', pincode: '380001' },
    sameAsCurrent: true,
  };
  const emergency = {
    rows: [{ fullName: 'Ravi Demo-Contact', relation: 'father', phone: '9000011111', priority: 1 }],
  };
  const family = {
    rows: [
      {
        relation: 'father',
        fullName: 'Ravi Demo-Contact',
        dateOfBirth: '1962-01-01',
        isDependent: false,
      },
    ],
  };

  // "screens": a case part-way, with each kind of state on it.
  await save('screens', 'personal', personal);
  await send('screens', 'personal');
  await save('screens', 'address', address);
  await save('screens', 'emergency', emergency);
  await send('screens', 'emergency');
  await save('screens', 'family', family);
  await send('screens', 'family');
  await save('screens', 'consents', { accept: ['background_verification', 'data_protection'] });
  await send('screens', 'consents');
  // The page prints "You agreed on <date>" under each consent. The line wraps on a phone when the day has
  // two digits and not when it has one, so the page's height would follow the day the tests run. The stored
  // times are fixed to a day with two digits (the widest case); the date itself is masked in the pictures.
  await query(`update onboarding_consents set accepted_at = $2 where case_id = $1`, [
    env.cases.screens,
    FIXED_CONSENT_TIME,
  ]);
  await upload('screens', 'doc:pan_card', true, true);
  await send('screens', 'doc:pan_card');
  await as(hrActor, (s) =>
    decideItem(s, env.cases.screens!, 'doc:pan_card', {
      decision: 'reject',
      reason: 'The photo of the card is blurred.',
    }),
  );
  await markMyToFollow(db, await candidate('screens'), 'doc:address_proof');
  await upload('screens', 'doc:highest_qualification', true, true);
  await send('screens', 'doc:highest_qualification');
  await as(hrActor, (s) => decideItem(s, env.cases.screens!, 'personal', { decision: 'accept' }));

  // "esi": a family already entered, so the statutory forms offer them as nominees.
  await save('esi', 'family', {
    rows: [
      ...family.rows,
      {
        relation: 'spouse',
        fullName: 'Meera Demo-Contact',
        dateOfBirth: '1994-03-09',
        isDependent: true,
      },
      {
        relation: 'child',
        fullName: 'Aarav Demo-Contact',
        dateOfBirth: '2020-07-15',
        isDependent: true,
      },
    ],
  });

  // "keyboard": items waiting for a decision.
  await save('keyboard', 'personal', { ...personal, firstJob: true });
  await send('keyboard', 'personal');
  await save('keyboard', 'address', address);
  await send('keyboard', 'address');
  await save('keyboard', 'emergency', emergency);
  await send('keyboard', 'emergency');
  await save('keyboard', 'family', family);
  await send('keyboard', 'family');
  await upload('keyboard', 'doc:photograph', true);
  await send('keyboard', 'doc:photograph');

  // "other": an identity item filled in, with its documents as images, for the screens that show a document
  // beside the data it proves.
  await save('other', 'personal', personal);
  await send('other', 'personal');
  await save('other', 'identity', {
    aadhaar: aadhaar(41),
    pan: pan(41),
    uan: uan(41),
    aadhaarConsent: true,
  });
  await send('other', 'identity');
  await upload('other', 'doc:pan_card', true, true);
  await send('other', 'doc:pan_card');
  await upload('other', 'doc:aadhaar_card', true, true);
  await send('other', 'doc:aadhaar_card');

  writeEnv(env);
  await closeOnboardingDb();

  for (const key of ['main', 'esi', 'screens', 'other', 'assist']) {
    const context = await browser.newContext(own(baseURL!));
    await signInCandidate(context, baseURL!, CANDIDATES[key]!.phone, { fixedPhone: true });
    await context.storageState({ path: onbCandidateState(key) });
    await context.close();
  }
  await closeOrgDb();

  // Warm the routes so the first real visit does not wait for compilation.
  const page = await hrContext.newPage();
  for (const path of [
    '/staff/hiring/onboarding',
    `/staff/hiring/onboarding/${env.cases.screens}`,
    '/staff/hiring/onboarding/settings',
  ]) {
    await page.goto(path, { waitUntil: 'networkidle' });
  }
  await page.close();
  const cContext = await browser.newContext({
    ...own(baseURL!),
    storageState: onbCandidateState('screens'),
  });
  const cPage = await cContext.newPage();
  for (const path of ['/candidate', '/candidate/onboarding', '/candidate/onboarding?step=about']) {
    await cPage.goto(path, { waitUntil: 'networkidle' });
  }
  await cContext.close();
  await hrContext.close();
});
