import { describe, expect, it } from 'vitest';
import type { HeldDocument } from './collect';
import { checkFile, gapsIn, type ChecklistRule } from './completeness';

const TODAY = '2026-12-25';

const held = (
  id: string,
  key: string,
  options: { expiresOn?: string; signed?: boolean; status?: string } = {},
) =>
  ({
    personId: 'p',
    document: { id, expiresOn: options.expiresOn ?? null, status: options.status ?? 'active' },
    type: { key },
    signed: options.signed ?? false,
    onPaper: false,
    versions: 1,
  }) as unknown as HeldDocument;

const rule = (over: Partial<ChecklistRule>): ChecklistRule => ({
  id: 'r',
  label: 'Line',
  sourceKind: 'document_type',
  sourceKey: 'licence',
  needsSignature: false,
  needsVerification: false,
  ...over,
});

const state = (
  r: ChecklistRule,
  records: Partial<Parameters<typeof checkFile>[1]>,
  visible: Set<string> | null = null,
) => checkFile([r], { documents: [], items: [], forms: [], ...records }, TODAY, visible)[0]!.state;

describe('completeness of a file', () => {
  it('says missing, expired, unsigned and present from the documents held', () => {
    expect(state(rule({}), {})).toBe('missing');
    expect(state(rule({}), { documents: [held('a', 'licence', { status: 'deleted' })] })).toBe(
      'missing',
    );
    const old = held('a', 'licence', { expiresOn: '2026-12-24' });
    expect(state(rule({}), { documents: [old] })).toBe('expired');
    expect(state(rule({}), { documents: [old, held('b', 'licence')] })).toBe('present');
    const signing = rule({ needsSignature: true });
    expect(state(signing, { documents: [held('a', 'licence')] })).toBe('unsigned');
    expect(state(signing, { documents: [held('a', 'licence', { signed: true })] })).toBe('present');
  });

  it('counts an expiry on the day itself as still good', () => {
    expect(state(rule({}), { documents: [held('a', 'licence', { expiresOn: TODAY })] })).toBe(
      'present',
    );
  });

  it('says nothing about a record the viewer may not open', () => {
    const documents = [held('a', 'licence', { expiresOn: '2020-01-01' })];
    expect(state(rule({}), { documents }, new Set())).toBe('not_visible');
    expect(state(rule({}), { documents }, new Set(['a']))).toBe('expired');
  });

  it('waits for HR on a joining paper that was only submitted', () => {
    const r = rule({ sourceKind: 'onboarding_item', sourceKey: 'pan', needsVerification: true });
    const documents = [held('a', 'onboarding_identity')];
    const item = (status: string) => ({
      personId: 'p',
      key: 'pan',
      status,
      documentIds: ['a'],
    });
    expect(state(r, { documents, items: [item('rejected')] })).toBe('missing');
    expect(state(r, { documents, items: [item('submitted')] })).toBe('awaiting_verification');
    expect(state(r, { documents, items: [item('accepted')] })).toBe('present');
  });

  it('reads a statutory form by how it was signed and whether it was accepted', () => {
    const r = rule({
      sourceKind: 'onboarding_form',
      sourceKey: 'pf_declaration',
      needsSignature: true,
      needsVerification: true,
    });
    const form = (signState: string, itemStatus: string) => ({
      personId: 'p',
      kind: 'pf_declaration',
      documentId: 'a',
      signState,
      itemStatus,
    });
    expect(state(r, {})).toBe('missing');
    expect(state(r, { forms: [form('unsigned', 'in_progress')] })).toBe('unsigned');
    expect(state(r, { forms: [form('paper', 'submitted')] })).toBe('awaiting_verification');
    expect(state(r, { forms: [form('signed', 'accepted')] })).toBe('present');
    // A company form standing for the declaration, signed, beats the product's unsigned one.
    expect(state(r, { forms: [form('unsigned', 'in_progress'), form('paper', 'accepted')] })).toBe(
      'present',
    );
  });

  it('counts as gaps everything but present and not visible', () => {
    expect(
      gapsIn(
        (
          [
            'present',
            'not_visible',
            'missing',
            'unsigned',
            'expired',
            'awaiting_verification',
          ] as const
        ).map((value, i) => ({ itemId: String(i), label: '', state: value })),
      ),
    ).toBe(4);
  });
});
