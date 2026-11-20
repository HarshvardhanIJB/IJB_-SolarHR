import { describe, expect, it } from 'vitest';
import { checkMove, defaultStageSet, stageKinds, stageSetIssues, type StageKind } from './state';

const move = (
  from: StageKind,
  to: StageKind,
  extra: Partial<Parameters<typeof checkMove>[0]> = {},
) => checkMove({ from, to, sameStage: false, hasReason: false, ...extra });

describe('stage transitions', () => {
  it('lets a live application move to any other live stage', () => {
    for (const from of ['new', 'screening', 'interview', 'offer', 'on_hold'] as const) {
      for (const to of [
        'new',
        'screening',
        'interview',
        'offer',
        'on_hold',
        'withdrawn',
      ] as const) {
        expect(move(from, to)).toEqual({ ok: true });
      }
    }
  });

  it('refuses a move to the same stage', () => {
    expect(move('screening', 'screening', { sameStage: true })).toEqual({
      ok: false,
      code: 'sameStage',
    });
  });

  it('never sets hired from the board, and never moves out of hired', () => {
    expect(move('offer', 'hired')).toEqual({ ok: false, code: 'hiredIsSetElsewhere' });
    expect(move('offer', 'hired', { allowHired: true })).toEqual({ ok: true });
    expect(move('hired', 'screening')).toEqual({ ok: false, code: 'fromHired' });
    expect(move('hired', 'rejected', { hasReason: true })).toEqual({
      ok: false,
      code: 'fromHired',
    });
  });

  it('needs a reason to reject', () => {
    expect(move('interview', 'rejected')).toEqual({ ok: false, code: 'reasonRequired' });
    expect(move('interview', 'rejected', { hasReason: true })).toEqual({ ok: true });
  });

  it('reopens closed applications only into live early stages', () => {
    expect(move('rejected', 'screening')).toEqual({ ok: true });
    expect(move('withdrawn', 'new')).toEqual({ ok: true });
    expect(move('rejected', 'offer')).toEqual({ ok: false, code: 'reopenTarget' });
    expect(move('withdrawn', 'rejected', { hasReason: true })).toEqual({
      ok: false,
      code: 'reopenTarget',
    });
  });

  it('covers every kind in the default set', () => {
    expect(defaultStageSet.map((s) => s.kind).sort()).toEqual([...stageKinds].sort());
    expect(stageSetIssues(defaultStageSet)).toEqual([]);
  });
});

describe('stage set validation', () => {
  const base = defaultStageSet.map(({ key, name, kind }) => ({ key, name, kind }));
  it('needs a first stage of kind new, a rejected and a withdrawn stage', () => {
    expect(stageSetIssues(base.slice(1))).toContain('firstMustBeNew');
    expect(stageSetIssues(base.filter((s) => s.kind !== 'rejected'))).toContain('missing_rejected');
    expect(stageSetIssues(base.filter((s) => s.kind !== 'withdrawn'))).toContain(
      'missing_withdrawn',
    );
  });
  it('rejects unknown kinds, bad and repeated keys', () => {
    expect(stageSetIssues([{ key: 'x', name: 'X', kind: 'magic' }, ...base])).toContain('kind');
    expect(stageSetIssues([{ key: 'Bad Key', name: 'X', kind: 'new' }])).toContain('key');
    expect(stageSetIssues([...base, { key: 'new', name: 'Again', kind: 'screening' }])).toContain(
      'duplicateKey',
    );
  });
  it('allows two stages of one kind with their own names', () => {
    const set = [
      ...base.slice(0, 2),
      { key: 'tech', name: 'Technical round', kind: 'interview' },
      { key: 'hr', name: 'HR round', kind: 'interview' },
      ...base.slice(3),
    ];
    expect(stageSetIssues(set)).toEqual([]);
  });
});
