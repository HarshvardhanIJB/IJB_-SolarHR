import { test as setup } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createTestClient } from '@solarhr/db/testing';
import { findOrgIdBySlug, getEnv, loadActor, withScope } from '@solarhr/core';
import { createDraft, saveDraft, submitDraft } from '@solarhr/module-rules';
import { createOrgStaff } from '../org/db';
import { signInAs } from '../org/session';
import { closeRulesDb, resetRulesData, seededVersionIds } from './db';
import { ADMIN_STATE, FIXTURES_FILE, type Fixtures } from './env';

/**
 * Restores the seeded rules, signs in the shared reviewer (HR administrator) and prepares the
 * screens' data: one draft nobody has submitted (esi) and one waiting for approval (bonus), made
 * by a separate "maker" so the reviewer sees what an approver sees.
 */
setup('restore the rules, sign in, prepare drafts', async ({ context, baseURL }) => {
  setup.setTimeout(180_000);
  await resetRulesData();
  const keys = [
    'professional_tax.IN-MH.2025-04-01',
    'esi.IN.2026-05-08',
    'bonus.IN.new_code.2025-11-21',
    'lwf.IN-MH.2025-04-01',
  ];
  const seeded = await seededVersionIds(keys);
  await closeRulesDb();

  await signInAs(context, baseURL!, 'Ravi Demo-Reviewer', ['hr_admin']);
  await context.storageState({ path: ADMIN_STATE });

  const makerName = 'Vikram Demo-Maker';
  const maker = await createOrgStaff(makerName, ['payroll']);
  const client = createTestClient(getEnv().DATABASE_URL, { max: 2 });
  try {
    const orgId = await findOrgIdBySlug(client.db, getEnv().AUTH_ORG_SLUG);
    const actor = await loadActor(client.db, { orgId, userId: maker.id });
    const make = async (versionId: string, field: string, from: string, submit: boolean) =>
      withScope(client.db, actor, async (s) => {
        const draft = await createDraft(s, {
          mode: 'new_effective',
          baseVersionId: versionId,
          effectiveFrom: from,
          changeNote: 'Invented change for the browser tests',
        });
        const current = draft.fields.find((f) => f.field === field)!.value;
        const changed =
          current.kind === 'rate'
            ? { kind: 'rate' as const, percent: '9.5' }
            : current.kind === 'money'
              ? { kind: 'money' as const, paise: String(BigInt(current.paise) + 5000n) }
              : current.kind === 'count'
                ? { kind: 'count' as const, value: '2' }
                : current;
        const saved = await saveDraft(s, draft.id, { values: { [field]: changed } });
        if (!saved.ok) throw new Error(`draft not saved: ${JSON.stringify(saved.issues)}`);
        if (submit) await submitDraft(s, draft.id);
        return draft.id;
      });
    const draft = await make(seeded['esi.IN.2026-05-08']!, 'employee_rate', '2030-04-01', false);
    const pending = await make(
      seeded['bonus.IN.new_code.2025-11-21']!,
      'minimum_rate',
      '2030-04-01',
      true,
    );
    mkdirSync(dirname(FIXTURES_FILE), { recursive: true });
    const fixtures: Fixtures = { seeded, draft, pending, makerName };
    writeFileSync(FIXTURES_FILE, JSON.stringify(fixtures));
  } finally {
    await client.close();
  }
});
