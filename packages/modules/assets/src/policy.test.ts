import { RuleBook } from '@solarhr/rules';
import { describe, expect, it } from 'vitest';
import { demoPolicyVersion } from './demo-policy';
import { assetPolicyPack } from './packs';
import { reminderDays } from './policy';

/**
 * The book as an organisation has it. An organisation set up before a parameter existed has both
 * its pack definition and its version without it (the rule book refuses a version that lacks a
 * parameter its own definition names).
 */
const book = (without?: string) => {
  const version = demoPolicyVersion();
  const values = { ...version.values };
  if (without) delete values[without];
  const fields = assetPolicyPack.fields.filter((field) => field.name !== without);
  return RuleBook.create({
    packs: [{ ...assetPolicyPack, fields }],
    versions: [{ ...version, values }],
  });
};

describe('reminder lead times from the policy', () => {
  it('reads the stop from the version', () => {
    expect(reminderDays(book(), '2026-12-01')).toMatchObject({ stopAfter: 60, replacement: 15 });
  });

  it('keeps reminding, with no stop, under a version written before the parameter', () => {
    const days = reminderDays(book('replacement_reminder_stop_days'), '2026-12-01');
    expect(days).toMatchObject({ stopAfter: null, replacement: 15, warranty: 30 });
    expect(days.versionId).toBe(demoPolicyVersion().id);
  });
});
