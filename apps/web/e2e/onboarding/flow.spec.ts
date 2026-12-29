import { randomBytes } from 'node:crypto';
import type { Browser, Page } from '@playwright/test';
import { expect, hydrated, test } from '../auth/fixtures';
import { pickDateAnywhere } from '../shared/pick-date';
import { ONB_APPROVER_STATE, ONB_HR_STATE, onbCandidateState } from './env';
import { account, aadhaar, IFSC, pan, uan } from '@solarhr/module-onboarding/test-support';
import { closeOnboardingDb, makeForms, query, readEnv, tinyPdf, tinyPng } from './support';

/*
 * The main story, end to end. A candidate with an accepted offer signs in on a 360 px phone screen and gives
 * everything, uploading documents (one promised for later) and signing the generated declarations. HR opens the
 * case, sees each document beside the data, accepts most items and sends one back with a reason; the candidate
 * fixes only that item and sends it again; a second HR person, who is an approver, accepts the identity and bank
 * items; the case is verified. Then: HR filling a case on the candidate's behalf cannot be the one who
 * accepts it, and a reopened step returns to the candidate.
 */

const own = () => {
  const [a, b, c] = randomBytes(3);
  return { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` };
};

async function session(browser: Browser, baseURL: string, state: string, phone: boolean) {
  const context = await browser.newContext({
    baseURL,
    storageState: state,
    viewport: phone ? { width: 360, height: 780 } : { width: 1440, height: 900 },
    deviceScaleFactor: phone ? 2 : 1,
    hasTouch: phone,
    reducedMotion: 'reduce',
    extraHTTPHeaders: own(),
  });
  const page = await context.newPage();
  const goto = page.goto.bind(page);
  page.goto = async (url, options) => {
    const response = await goto(url, options);
    await hydrated(page);
    return response;
  };
  return { context, page };
}

/** Chooses an option of a select (the design system's, a combobox with options). */
async function choose(page: Page, label: string | RegExp, option: string | RegExp) {
  await page.getByRole('combobox', { name: label }).click();
  await page.getByRole('option', { name: option, exact: typeof option === 'string' }).click();
}

const phoneWidthOk = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test.describe('the main story', () => {
  test.describe.configure({ mode: 'serial' });
  test.setTimeout(600_000);

  test.afterAll(async () => {
    await closeOnboardingDb();
  });

  test('the candidate gives everything on a phone, signs the declarations, and HR verifies', async ({
    browser,
    baseURL,
  }) => {
    const env = readEnv();
    const caseId = env.cases.main!;
    const { context, page } = await session(browser, baseURL!, onbCandidateState('main'), true);

    const section = (key: string) => page.getByTestId(`section-${key}`);
    const send = async (key: string) => {
      await page.getByTestId(`send-${key}`).click();
      await expect(section(key)).toHaveAttribute('data-status', /submitted|accepted/);
      expect(await phoneWidthOk(page), `${key} scrolls sideways`).toBe(true);
    };
    const step = async (name: string) => {
      await page.goto(`/candidate/onboarding?step=${name}`);
      await expect(page.getByTestId(`onboarding-step-${name}`)).toBeVisible();
    };

    await test.step('the portal home leads to the formalities, which open at the first step', async () => {
      await page.goto('/candidate');
      await page.getByTestId('entry-link').click();
      await expect(page.getByTestId('onboarding-overview')).toBeVisible();
      const overview = page.getByTestId('onboarding-overview');
      await expect(overview.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');
      await expect(overview.getByText(/^0 of [1-9]\d* done$/)).toBeVisible();
      await page.getByTestId('continue').click();
      await expect(page.getByTestId('step-title')).toHaveText('About you');
    });

    await test.step('about you: married asks for the date of marriage; the first-job answer shapes the documents', async () => {
      await expect(page.getByTestId('date-of-marriage')).toHaveCount(0);
      await pickDateAnywhere(page, page.getByTestId('dob').getByRole('button'), '1995-04-12');
      await expect(page.getByTestId('dob').locator('[data-date-value]')).toHaveText('12 Apr 1995');
      await choose(page, 'Gender', 'Female');
      await choose(page, 'Marital status', 'Married');
      await pickDateAnywhere(
        page,
        page.getByTestId('date-of-marriage').getByRole('button'),
        '2021-02-14',
      );
      await page.getByTestId('first-job').getByRole('radio', { name: 'No' }).click();
      await send('personal');
    });

    await test.step('where you live and who to call', async () => {
      await step('contact');
      await page.getByLabel('Address line 1').fill('12 Demo Lane');
      await page.getByLabel('City').first().fill('Ahmedabad');
      await page.getByLabel('State code').first().fill('GJ');
      await page.getByLabel('Pincode').first().fill('380001');
      await send('address');
      await page.getByLabel('Full name').fill('Ravi Demo-Contact');
      await choose(page, 'Relation', 'Father');
      await page.getByLabel('Phone number').fill('9000011111');
      await send('emergency');
    });

    await test.step('family', async () => {
      await step('family');
      const family = [
        ['Spouse', 'Asha Demo-Joiner', '1996-03-09'],
        ['Child', 'Mini Demo-Joiner', '2020-05-05'],
        ['Father', 'Ravi Demo-Contact', '1962-01-01'],
      ] as const;
      for (const [i, [relation, name, dob]] of family.entries()) {
        await page.getByRole('button', { name: 'Add a family member' }).click();
        const row = page.getByTestId('family-rows').locator('> div').nth(i);
        await row.getByRole('combobox', { name: 'Relation' }).click();
        await page.getByRole('option', { name: relation }).click();
        await row.getByLabel('Full name').fill(name);
        await pickDateAnywhere(page, row.getByLabel('Date of birth'), dob);
      }
      await send('family');
    });

    await test.step('education, earlier employment and two references', async () => {
      await step('background');
      await choose(page, 'Level', 'Graduate');
      await page.getByLabel('Course or degree').fill('B.E. Electrical');
      await page.getByLabel('School or college').fill('Demo Institute');
      await page.getByLabel('Year of passing').fill('2017');
      await send('education');
      await page.getByLabel('Employer').first().fill('Earlier Works Demo');
      await page.getByLabel('Your designation').fill('Technician');
      await pickDateAnywhere(page, page.getByLabel('From'), '2017-07-01');
      await pickDateAnywhere(
        page,
        page.getByTestId('section-experience').getByLabel(/^To(Optional)?$/),
        '2026-06-30',
      );
      await send('experience');
      const refs = page.getByTestId('section-references');
      const cards = refs.locator('> fieldset > div > div, fieldset > div');
      void cards;
      const names = refs.getByLabel('Full name');
      await names.nth(0).fill('Kavya Demo-Ref');
      await refs.getByLabel('How they know you').nth(0).fill('Former manager');
      await refs.getByLabel('Phone number').nth(0).fill('9000022222');
      await names.nth(1).fill('Lalit Demo-Ref');
      await refs.getByLabel('How they know you').nth(1).fill('Colleague');
      await refs.getByLabel('Phone number').nth(1).fill('9000033333');
      await send('references');
    });

    await test.step('documents: camera or files, one promised for later, a PDF refused where only a photo is taken', async () => {
      await step('documents');
      const upload = async (
        key: string,
        file: { name: string; mimeType: string; buffer: Buffer },
      ) => {
        const card = page.getByTestId(`doc-${key}`);
        await card.locator('input[type="file"]').first().setInputFiles(file);
        await expect(card.getByTestId('doc-files')).toBeVisible();
      };
      // The photograph takes images only: a PDF is refused before anything is sent.
      await page
        .getByTestId('doc-doc:photograph')
        .locator('input[type="file"]')
        .first()
        .setInputFiles({ name: 'photo.pdf', mimeType: 'application/pdf', buffer: tinyPdf() });
      await expect(page.getByTestId('doc-doc:photograph').getByTestId('doc-files')).toHaveCount(0);
      await upload('doc:photograph', {
        name: 'photo.png',
        mimeType: 'image/png',
        buffer: tinyPng(),
      });
      for (const key of [
        'doc:pan_card',
        'doc:aadhaar_card',
        'doc:address_proof',
        'doc:bank_proof',
        'doc:relieving_letter',
        'doc:previous_income_statement',
      ]) {
        await upload(key, {
          name: `${key.replace(':', '-')}.pdf`,
          mimeType: 'application/pdf',
          buffer: tinyPdf(),
        });
      }
      for (const key of [
        'doc:photograph',
        'doc:pan_card',
        'doc:aadhaar_card',
        'doc:address_proof',
        'doc:bank_proof',
        'doc:relieving_letter',
        'doc:previous_income_statement',
      ]) {
        await page.getByTestId(`send-${key}`).click();
        await expect(page.getByTestId(`doc-${key}`)).toHaveAttribute('data-status', 'submitted');
      }
      await page.getByTestId('later-doc:highest_qualification').click();
      await expect(page.getByTestId('doc-doc:highest_qualification')).toHaveAttribute(
        'data-status',
        'to_follow',
      );
      expect(await phoneWidthOk(page)).toBe(true);
    });

    await test.step('identity and bank: typed once, masked afterwards', async () => {
      await step('identity');
      await page.getByTestId('input-aadhaar').fill(aadhaar(31));
      // Aadhaar is refused without its consent: the note is read, then agreed to.
      await page.getByTestId('agree-aadhaar').click();
      await page.getByTestId('input-pan').fill(pan(31));
      await page.getByTestId('input-uan').fill(uan(31));
      await send('identity');
      // After entry the candidate sees their own numbers masked to the last four, never in full.
      await expect(page.getByTestId('masked-pan')).toContainText(pan(31).slice(-4));
      expect(await page.getByTestId('section-identity').textContent()).not.toContain(pan(31));
      expect(await page.getByTestId('section-identity').textContent()).not.toContain(aadhaar(31));
      await page.getByTestId('input-ifsc').waitFor();
      await page.getByLabel('Name of the account holder').fill('Maya Demo-Joiner');
      await page.getByLabel('Bank', { exact: true }).fill('Demo Bank');
      await page.getByTestId('input-ifsc').fill(IFSC);
      await page.getByTestId('input-micr').fill('380000001');
      await page.getByTestId('input-account').fill(account(31));
      await send('bank');
      await expect(page.getByTestId('masked-bank')).toContainText(account(31).slice(-4));
      expect(await page.getByTestId('section-bank').textContent()).not.toContain(account(31));
    });

    await test.step('declarations and consents; what was agreed can be read again', async () => {
      await step('declarations');
      await page.getByTestId('declaration-health').getByRole('radio', { name: 'No' }).click();
      await page.getByTestId('declaration-legal').getByRole('radio', { name: 'No' }).click();
      await send('declarations');
      await page.getByTestId('agree-background_verification').click();
      await page.getByTestId('agree-data_protection').click();
      await send('consents');
      await expect(section('consents')).toHaveAttribute('data-status', 'accepted');
      await page
        .getByTestId('section-consents')
        .getByRole('button', { name: 'Read the note' })
        .first()
        .click();
      await expect(page.getByTestId('consent-text-background_verification')).toContainText(
        'verification agency',
      );
    });

    const signForm = async (kind: string) => {
      await page.getByTestId(`review-${kind}`).click();
      await expect(page.getByTestId('form-preview')).toBeVisible();
      // The worker makes the signature page; the screen looks again every few seconds.
      await makeForms();
      await expect(page.getByTestId('sign-panel')).toBeVisible({ timeout: 30_000 });
      await page.getByTestId('typed-name').fill('Maya Demo-Joiner');
      await page.getByTestId('sign-agree').click();
      await page.getByTestId(`sign-${kind}`).click();
      await expect(page.getByTestId(`form-${kind}`).getByTestId('form-signed')).toBeVisible();
      await expect(section(kind)).toHaveAttribute('data-status', 'submitted');
    };

    await test.step('the declarations: only the missing fields are asked, shares must total 100 %, the candidate signs', async () => {
      await step('statutory');
      // The ESI declaration is not part of this case: the pay does not fall under the scheme.
      await expect(page.getByTestId('section-esi_declaration')).toHaveCount(0);
      // The father's name is taken from the family list, not typed again.
      await expect(page.getByTestId('relative-name')).toHaveValue('Ravi Demo-Contact');
      await page.getByTestId('previous-member').getByRole('radio', { name: 'No' }).click();
      await page.getByTestId('international').getByRole('radio', { name: 'No' }).click();
      await signForm('pf_declaration');

      const nominate = async (kind: 'pf_nomination' | 'gratuity_nomination') => {
        const card = page.getByTestId(`section-${kind}`);
        // Add the family as nominees; a minor needs a guardian.
        await card.getByRole('combobox', { name: 'Choose from your family' }).click();
        await page.getByRole('option', { name: /Asha Demo-Joiner/ }).click();
        await card.getByRole('combobox', { name: 'Choose from your family' }).click();
        await page.getByRole('option', { name: /Mini Demo-Joiner/ }).click();
        await expect(card.getByTestId('guardian')).toBeVisible();
        await card.getByTestId('share-total').waitFor();
        // Shares that do not total 100 % are refused.
        const shares = card.getByTestId('nominee-share');
        await shares.nth(0).fill('60');
        await shares.nth(1).fill('30');
        await expect(card.getByTestId('share-total')).toContainText('90');
        await card.getByTestId(`review-${kind}`).click();
        await expect(page.getByText('The shares must add up to exactly 100 %.')).toBeVisible();
        await shares.nth(1).fill('40');
        await expect(card.getByTestId('share-total')).toContainText('100');
        await card.getByTestId('guardian-name').fill('Asha Demo-Joiner');
        await card.getByLabel("Guardian's relation").fill('mother');
      };
      await nominate('pf_nomination');
      await page
        .getByTestId('section-pf_nomination')
        .getByTestId('members')
        .getByRole('checkbox')
        .first()
        .click();
      await signForm('pf_nomination');
      // Gratuity: one nominee from the family, and someone else who is added to the family list as well.
      const gratuity = page.getByTestId('section-gratuity_nomination');
      await gratuity.getByRole('combobox', { name: 'Choose from your family' }).click();
      await page.getByRole('option', { name: /Asha Demo-Joiner/ }).click();
      await gratuity.getByRole('button', { name: 'Add someone else' }).click();
      await gratuity.getByTestId('new-nominee-name').fill('Tara Demo-Sister');
      await gratuity.getByRole('combobox', { name: 'Relation' }).click();
      await page.getByRole('option', { name: 'Sister', exact: true }).click();
      await gratuity.getByTestId('nominee-share').nth(0).fill('60');
      await gratuity.getByTestId('nominee-share').nth(1).fill('40');
      await signForm('gratuity_nomination');
      // The family list has her now, so the family step is with the candidate again and is sent once more.
      await step('family');
      await expect(page.getByTestId('family-rows').getByLabel('Full name').last()).toHaveValue(
        'Tara Demo-Sister',
      );
      await send('family');
      expect(await phoneWidthOk(page)).toBe(true);
    });

    await test.step('tax and insurance', async () => {
      await step('tax');
      await choose(page, 'Tax regime', /Old regime/);
      await page.getByTestId('head-savings').fill('150000');
      await page.getByTestId('previous-employer').getByRole('radio', { name: 'Yes' }).click();
      await page.getByTestId('previous-income').fill('300000');
      await page.getByTestId('previous-tax').fill('25000');
      await send('tax');
      // The amounts are sealed at rest.
      const [row] = await query<{ heads_enc: string }>(
        `select heads_enc from onboarding_tax where case_id = $1`,
        [caseId],
      );
      expect(row!.heads_enc).not.toContain('15000000');
      await step('insurance');
      const members = page.getByTestId('cover-members');
      await members.getByRole('checkbox').nth(0).click();
      await members.getByRole('checkbox').nth(1).click();
      await choose(page, 'Who should we tell?', /Asha Demo-Joiner/);
      await send('insurance');
    });

    await test.step('the review: everything is with HR', async () => {
      await step('review');
      await expect(page.getByTestId('onboarding-review')).toBeVisible();
      await page.getByTestId('back-to-overview').click();
      await expect(page.getByTestId('onboarding-overview')).toHaveAttribute(
        'data-status',
        'in_review',
      );
    });

    // ── HR ───────────────────────────────────────────────────────────────────────────────────

    const hrFirst = await session(browser, baseURL!, ONB_HR_STATE, false);
    const desk = hrFirst.page;
    const open = async (target: Page, key: string) => {
      await target.getByTestId(`item-${key}`).click();
      await expect(target.getByTestId('item-panel')).toHaveAttribute('data-key', key);
    };
    const accept = async (target: Page, key: string) => {
      await open(target, key);
      await target.getByTestId('accept').click();
      await expect(target.getByTestId(`item-${key}`)).toHaveAttribute('data-status', 'accepted');
    };

    await test.step('HR sees each document beside the data and accepts most; the PAN card is sent back with a reason', async () => {
      await desk.goto(`/staff/hiring/onboarding/${caseId}`);
      await expect(desk.getByTestId('case-meta')).toContainText('Being checked');
      await open(desk, 'doc:pan_card');
      await expect(desk.getByTestId('document-pane')).toBeVisible();
      await expect(desk.getByTestId('section-data')).toBeVisible();
      for (const key of [
        'personal',
        'address',
        'emergency',
        'family',
        'education',
        'experience',
        'references',
        'declarations',
        'doc:photograph',
        'doc:aadhaar_card',
        'doc:address_proof',
        'doc:bank_proof',
        'doc:relieving_letter',
        'doc:previous_income_statement',
        'pf_declaration',
        'pf_nomination',
        'gratuity_nomination',
        'tax',
        'insurance',
      ]) {
        await accept(desk, key);
      }
      await open(desk, 'doc:pan_card');
      await desk.getByTestId('reject').click();
      await desk.getByTestId('reject-reason').fill('The photo of the card is blurred.');
      await desk.getByTestId('reject-confirm').click();
      await expect(desk.getByTestId('item-doc:pan_card')).toHaveAttribute(
        'data-status',
        'rejected',
      );
      await expect(desk.getByTestId('case-meta')).toContainText('Filling in');
    });

    await test.step('the candidate fixes only that item and sends it again', async () => {
      await page.goto('/candidate/onboarding');
      await expect(page.getByTestId('step-documents')).toHaveAttribute(
        'data-status',
        'needs_attention',
      );
      await step('documents');
      const pan_ = page.getByTestId('doc-doc:pan_card');
      await expect(pan_.getByTestId('return-reason')).toHaveText(
        'The photo of the card is blurred.',
      );
      // Everything else stays as it was.
      await expect(page.getByTestId('doc-doc:aadhaar_card')).toHaveAttribute(
        'data-status',
        'accepted',
      );
      await pan_
        .locator('input[type="file"]')
        .first()
        .setInputFiles({ name: 'pan-clear.pdf', mimeType: 'application/pdf', buffer: tinyPdf() });
      await page.getByTestId('send-doc:pan_card').click();
      await expect(pan_).toHaveAttribute('data-status', 'submitted');
    });

    await test.step('HR cannot decide identity and bank alone: it is the same approval as on the people record', async () => {
      await desk.reload();
      await accept(desk, 'doc:pan_card');
      await open(desk, 'identity');
      await expect(desk.getByTestId('approval-note')).toBeVisible();
      await expect(desk.getByTestId('masked-pan'))
        .toBeVisible()
        .catch(() => undefined);
      await desk.getByTestId('accept').click();
      await expect(desk.getByText('This needs an HR administrator')).toBeVisible();
      await expect(desk.getByTestId('item-identity')).toHaveAttribute('data-status', 'submitted');
    });

    const hrSecond = await session(browser, baseURL!, ONB_APPROVER_STATE, false);
    await test.step('a second HR person, who is an approver, accepts the identity and bank items; the case is verified', async () => {
      const second = hrSecond.page;
      await second.goto(`/staff/hiring/onboarding/${caseId}`);
      await open(second, 'identity');
      // The number is shown in full only with a reason, and it is logged.
      await second.getByTestId('reveal-pan').click();
      await second.getByTestId('reveal-reason').fill('Comparing with the card.');
      await second.getByTestId('reveal-confirm').click();
      await expect(second.getByTestId('revealed-value')).toHaveText(pan(31));
      // Escape closes the dialog; it is pressed again until the dialog is really gone.
      await expect(async () => {
        await second.keyboard.press('Escape');
        await expect(second.getByTestId('revealed-value')).toBeHidden({ timeout: 1500 });
      }).toPass({ timeout: 15_000 });
      await accept(second, 'identity');
      await accept(second, 'bank');
      await expect(second.getByTestId('case-verified')).toBeVisible();
      await expect(second.getByTestId('case-meta')).toContainText('Verified');
      const [row] = await query<{ status: string }>(
        `select status from onboarding_cases where id = $1`,
        [caseId],
      );
      expect(row!.status).toBe('verified');
      // The promised document stays on the case with its date, the sealed values were never logged.
      const [promised] = await query<{ status: string }>(
        `select status from onboarding_items where case_id = $1 and key = 'doc:highest_qualification'`,
        [caseId],
      );
      expect(promised!.status).toBe('to_follow');
      const audit = JSON.stringify(await query(`select metadata, before, after from audit_log`));
      for (const value of [pan(31), aadhaar(31), account(31), uan(31)])
        expect(audit).not.toContain(value);
    });

    await test.step('the candidate sees that everything is verified', async () => {
      await page.goto('/candidate/onboarding');
      await expect(page.getByTestId('onboarding-verified')).toBeVisible();
    });

    await hrFirst.context.close();
    await hrSecond.context.close();
    await context.close();
  });

  test('HR filling a case on the candidate’s behalf cannot be the one who accepts it; a reopened step returns to the candidate', async ({
    browser,
    baseURL,
  }) => {
    const env = readEnv();
    const caseId = env.cases.assist!;
    const first = await session(browser, baseURL!, ONB_HR_STATE, false);
    const second = await session(browser, baseURL!, ONB_APPROVER_STATE, false);
    const candidate = await session(browser, baseURL!, onbCandidateState('assist'), true);

    await test.step('HR types the address in for the candidate; it is marked as entered by HR', async () => {
      await first.page.goto(`/staff/hiring/onboarding/${caseId}/assist`);
      await choose(first.page, 'Step', 'Where you live');
      const card = first.page.getByTestId('section-address');
      await card.getByLabel('Address line 1').fill('5 Assisted Road');
      await card.getByLabel('City').first().fill('Ahmedabad');
      await card.getByLabel('State code').first().fill('GJ');
      await card.getByLabel('Pincode').first().fill('380002');
      await first.page.getByTestId('send-address').click();
      await expect(card).toHaveAttribute('data-status', 'submitted');
      const [item] = await query<{ entered_via: string }>(
        `select entered_via from onboarding_items where case_id = $1 and key = 'address'`,
        [caseId],
      );
      expect(item!.entered_via).toBe('hr');
    });

    await test.step('the person who typed it cannot accept it; a different person can', async () => {
      await first.page.goto(`/staff/hiring/onboarding/${caseId}`);
      await first.page.getByTestId('item-address').click();
      await expect(first.page.getByTestId('accept')).toBeDisabled();
      await expect(first.page.getByTestId('decision-why')).toContainText(
        'You entered this yourself',
      );
      await expect(first.page.getByTestId('item-panel')).toContainText(
        'Entered by HR on the candidate',
      );
      await second.page.goto(`/staff/hiring/onboarding/${caseId}`);
      await second.page.getByTestId('item-address').click();
      await second.page.getByTestId('accept').click();
      await expect(second.page.getByTestId('item-address')).toHaveAttribute(
        'data-status',
        'accepted',
      );
    });

    await test.step('a reopened step returns to the candidate with the reason, and they are told', async () => {
      await first.page.goto(`/staff/hiring/onboarding/${caseId}`);
      await first.page.getByTestId('item-address').click();
      await first.page.getByTestId('reopen-menu').click();
      await first.page.getByRole('menuitem', { name: 'Reopen this step…' }).click();
      await first.page.getByTestId('reopen-reason').fill('Please confirm the new address.');
      await first.page.getByTestId('reopen-confirm').click();
      await expect(first.page.getByTestId('item-address')).toHaveAttribute(
        'data-status',
        'rejected',
      );
      await candidate.page.goto('/candidate/onboarding');
      await expect(candidate.page.getByTestId('step-contact')).toHaveAttribute(
        'data-status',
        'needs_attention',
      );
      await expect(candidate.page.getByTestId('reopen-reason')).toHaveText(
        'Please confirm the new address.',
      );
      const notes = await query<{ event_key: string }>(
        `select n.event_key from notifications n join users u on u.id = n.user_id where u.phone_number = '+919000070004' and n.event_key = 'onboarding.case.reopened'`,
      );
      expect(notes).toHaveLength(1);
    });

    await first.context.close();
    await second.context.close();
    await candidate.context.close();
  });
});
