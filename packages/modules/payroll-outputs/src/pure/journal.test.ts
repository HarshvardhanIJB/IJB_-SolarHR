import { describe, expect, it } from 'vitest';
import { TEAM, person, line } from './fixtures';
import {
  HELD_RELEASE_KEY,
  NET_PAYABLE_KEY,
  buildJournal,
  keysNeeded,
  payableKey,
  type LedgerMapping,
} from './journal';
import { tallyVoucher } from './tally';

const map = (rows: [string, string, boolean, boolean][]): Map<string, LedgerMapping> =>
  new Map(
    rows.map(([key, ledger, splitDepartment, splitCostCentre]) => [
      key,
      { key, ledger, splitDepartment, splitCostCentre },
    ]),
  );

const FULL = map([
  ['earning.basic', 'Basic salary', true, true],
  ['earning.hra', 'House rent allowance', true, true],
  ['late_loss_of_pay:earning', 'Basic salary', true, true],
  ['adjustments:earning', 'Bonus', true, false],
  ['pf.employee', 'PF payable', false, false],
  ['tds', 'TDS payable', false, false],
  ['pf.employer', 'Employer PF', true, true],
  [payableKey('pf.employer'), 'PF payable', false, false],
  [NET_PAYABLE_KEY, 'Salary payable', false, false],
]);

describe('journal', () => {
  it('lists what a run needs mapped, with words', () => {
    expect(keysNeeded(TEAM).map((k) => k.key)).toEqual([
      'earning.basic',
      'earning.hra',
      'pf.employee',
      'tds',
      'pf.employer',
      payableKey('pf.employer'),
      NET_PAYABLE_KEY,
      'late_loss_of_pay:earning',
      'adjustments:earning',
    ]);
  });
  it('blocks and lists unmapped codes', () => {
    const partial = new Map(FULL);
    partial.delete('tds');
    partial.delete(NET_PAYABLE_KEY);
    const { journal, unmapped } = buildJournal(TEAM, partial);
    expect(journal).toBeNull();
    expect(unmapped.map((u) => u.key).sort()).toEqual(['tds', NET_PAYABLE_KEY].sort());
  });
  it('balances to the paisa with department and cost centre splits', () => {
    const { journal } = buildJournal(TEAM, FULL);
    expect(journal!.balanced).toBe(true);
    const totals = TEAM.reduce(
      (a, p) => ({
        gross: a.gross + p.totals.gross,
        ded: a.ded + p.totals.deductions,
        emp: a.emp + p.totals.employerContributions,
        net: a.net + p.totals.net,
      }),
      { gross: 0n, ded: 0n, emp: 0n, net: 0n },
    );
    expect(journal!.debit).toBe(totals.gross + totals.emp);
    expect(journal!.credit).toBe(totals.ded + totals.emp + totals.net);
    expect(journal!.netPayable).toBe(totals.net);
    // Basic salary is split by department and cost centre; the late loss of pay joins it.
    const basic = journal!.lines.filter((l) => l.ledger === 'Basic salary');
    expect(basic.map((l) => [l.departmentId, l.costCentreId, l.amount])).toEqual([
      ['dA', 'cA', 5_000_000n],
      ['dA', 'cB', 4_000_050n - 133_333n],
      ['dB', 'cC', 3_000_000n],
    ]);
    // Unsplit ledgers are one line.
    expect(
      journal!.lines.filter((l) => l.ledger === 'PF payable' && l.side === 'credit'),
    ).toHaveLength(1);
  });
  it('a negative total flips to the other side, never a negative amount', () => {
    const only = [person('1', 'dA', 'cA', [line('earning.basic', 'earning', -10n)])];
    const { journal } = buildJournal(
      only,
      map([
        ['earning.basic', 'Basic', false, false],
        [NET_PAYABLE_KEY, 'Payable', false, false],
      ]),
    );
    expect(journal!.lines.every((l) => l.amount > 0n)).toBe(true);
    expect(journal!.balanced).toBe(true);
  });
  it('a released hold debits the held-salary ledger and credits net payable', () => {
    const rel = person('4', 'dA', 'cA', [], { releasedNet: 3_140_000n, payNet: 3_140_000n });
    const mapping = map([
      [HELD_RELEASE_KEY, 'Held salary', false, false],
      [NET_PAYABLE_KEY, 'Salary payable', false, false],
    ]);
    const { journal } = buildJournal([rel], mapping);
    expect(journal!.lines.map((l) => [l.ledger, l.side, l.amount])).toEqual([
      ['Held salary', 'debit', 3_140_000n],
      ['Salary payable', 'credit', 3_140_000n],
    ]);
  });
  it('is not balanced when a person net is not gross less deductions (nothing is hidden)', () => {
    const bad = { ...TEAM[0]!, totals: { ...TEAM[0]!.totals, net: TEAM[0]!.totals.net + 1n } };
    const { journal } = buildJournal([bad], FULL);
    expect(journal!.balanced).toBe(false);
  });
});

describe('tally voucher', () => {
  const { journal } = buildJournal(TEAM, FULL);
  const xml = tallyVoucher({
    journal: journal!,
    company: 'Demo Helios & Co',
    voucherNumber: 'PAY/2026-08/1',
    date: '2026-08-31',
    narration: 'Salary August 2026 <demo>',
    costName: (d, c) => (d ? `${d}${c ? ` / ${c}` : ''}` : null),
  });
  it('escapes text and writes debits as negative deemed-positive entries', () => {
    expect(xml).toContain('<SVCURRENTCOMPANY>Demo Helios &amp; Co</SVCURRENTCOMPANY>');
    expect(xml).toContain('<NARRATION>Salary August 2026 &lt;demo&gt;</NARRATION>');
    expect(xml).toContain('<DATE>20260831</DATE>');
    expect(xml).toMatch(
      /<LEDGERNAME>Basic salary<\/LEDGERNAME>\s*<ISDEEMEDPOSITIVE>Yes<\/ISDEEMEDPOSITIVE>\s*<AMOUNT>-50000.00<\/AMOUNT>/,
    );
    expect(xml).toMatch(
      /<LEDGERNAME>Salary payable<\/LEDGERNAME>\s*<ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE>/,
    );
  });
  it('entries sum to zero in Tally terms', () => {
    const amounts = [
      ...xml.matchAll(
        /<ALLLEDGERENTRIES\.LIST>\s*<LEDGERNAME>[^<]*<\/LEDGERNAME>\s*<ISDEEMEDPOSITIVE>\w+<\/ISDEEMEDPOSITIVE>\s*<AMOUNT>(-?\d+\.\d{2})<\/AMOUNT>/g,
      ),
    ].map((m) => BigInt(m[1]!.replace('.', '')));
    expect(amounts.length).toBe(journal!.lines.length);
    expect(amounts.reduce((a, b) => a + b, 0n)).toBe(0n);
  });
});

describe('journal extras (WP-37)', () => {
  const PROVISION = new Map(FULL);
  PROVISION.set('provision:gratuity', {
    key: 'provision:gratuity',
    ledger: 'Gratuity expense',
    splitDepartment: false,
    splitCostCentre: false,
  });
  PROVISION.set('provision_payable:gratuity', {
    key: 'provision_payable:gratuity',
    ledger: 'Provision for gratuity',
    splitDepartment: false,
    splitCostCentre: false,
  });
  const extras = (amount: bigint) => [
    { key: 'provision:gratuity', label: 'Gratuity provision', side: 'debit' as const, amount },
    {
      key: 'provision_payable:gratuity',
      label: 'Gratuity provision payable',
      side: 'credit' as const,
      amount,
    },
  ];

  it('leaves out an extra whose ledger is not mapped, without blanking the journal (review 9)', () => {
    const without = buildJournal(TEAM, FULL).journal!;
    const built = buildJournal(TEAM, FULL, extras(3000000n));
    expect(built.unmapped).toEqual([]);
    expect(built.journal).toEqual(without);
    expect(built.unmappedExtras.map((u) => u.key).sort()).toEqual([
      'provision:gratuity',
      'provision_payable:gratuity',
    ]);
    // One side mapped, the other not: neither is posted (the journal stays balanced).
    const half = new Map(FULL);
    half.set('provision:gratuity', {
      key: 'provision:gratuity',
      ledger: 'Gratuity expense',
      splitDepartment: false,
      splitCostCentre: false,
    });
    const partly = buildJournal(TEAM, half, extras(3000000n));
    expect(partly.journal).toEqual(without);
    expect(partly.unmappedExtras.map((u) => u.key)).toContain('provision:gratuity');
  });

  it('adds balanced entries once both ledgers are mapped', () => {
    const without = buildJournal(TEAM, PROVISION).journal!;
    const { journal } = buildJournal(TEAM, PROVISION, extras(3000000n));
    expect(journal!.balanced).toBe(true);
    expect(journal!.debit - without.debit).toBe(3000000n);
    expect(journal!.lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ledger: 'Gratuity expense', side: 'debit', amount: 3000000n }),
        expect.objectContaining({
          ledger: 'Provision for gratuity',
          side: 'credit',
          amount: 3000000n,
        }),
      ]),
    );
    // Net payable is not touched by a provision.
    expect(journal!.netPayable).toBe(without.netPayable);
  });

  it('flips a negative provision (released liability) to the other side', () => {
    const { journal } = buildJournal(TEAM, PROVISION, extras(-500000n));
    expect(journal!.balanced).toBe(true);
    expect(journal!.lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ledger: 'Gratuity expense', side: 'credit', amount: 500000n }),
        expect.objectContaining({
          ledger: 'Provision for gratuity',
          side: 'debit',
          amount: 500000n,
        }),
      ]),
    );
  });
});
