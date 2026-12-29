import { describe, expect, it } from 'vitest';
import { TEAM } from './fixtures';
import {
  bankKey,
  buildJournal,
  buildPayments,
  carriesSettlement,
  keysNeeded,
  NET_PAYABLE_KEY,
  settlementStanding,
  type Journal,
  type LedgerMapping,
} from './journal';
import { imbalanceOf, journalCsv, readJournalCsv } from './journal-csv';
import { readTallyVouchers, tallyVoucher, tallyVouchers, type ReadVoucher } from './tally';

/* Invented ledgers and people. */
const mapping = new Map<string, LedgerMapping>(
  keysNeeded(TEAM).map((need) => [
    need.key,
    {
      key: need.key,
      ledger:
        need.key === NET_PAYABLE_KEY
          ? 'Salary payable'
          : need.key === 'tds'
            ? '=TDS "payable" & <more>'
            : `Ledger for ${need.key}`,
      splitDepartment: need.kind === 'earning',
      splitCostCentre: need.kind === 'earning',
    },
  ]),
);
const names = (d: string | null, c: string | null, l?: string | null) =>
  [d, c, l].filter(Boolean).join(' / ') || null;

const voucher = (journal: Journal) => ({
  journal,
  voucherNumber: 'PAY/2026-08/abcd',
  date: '2026-08-31',
  narration: 'Salary August 2026',
  costName: names,
});

const entriesOf = (journal: Journal) =>
  journal.lines.map((l) => ({
    ledger: l.ledger,
    side: l.side,
    amount: l.amount,
    cost: names(l.departmentId, l.costCentreId, l.locationId),
  }));

describe('journal files', () => {
  const { journal } = buildJournal(TEAM, mapping);

  it('round-trips through the Tally file: the same ledgers, sides, amounts and allocations', () => {
    const [read] = readTallyVouchers(tallyVoucher({ ...voucher(journal!), company: 'Demo & Co' }));
    expect(read).toMatchObject({
      type: 'Journal',
      date: '2026-08-31',
      number: 'PAY/2026-08/abcd',
      narration: 'Salary August 2026',
    });
    expect(read!.entries).toEqual(entriesOf(journal!));
    expect(imbalanceOf([read!])).toBe(0n);
  });

  it('round-trips through the CSV file, with a formula-like ledger written as text', () => {
    const csv = journalCsv([voucher(journal!)]);
    expect(csv.split('\r\n')[0]).toBe(
      'Date,Voucher type,Voucher number,Ledger,Cost centre,Debit,Credit,Narration',
    );
    expect(csv).toContain('"\'=TDS ""payable"" & <more>"');
    const [read] = readJournalCsv(csv);
    expect(read!.entries).toEqual(entriesOf(journal!));
    expect(imbalanceOf([read!])).toBe(0n);
  });

  it('gives the same bytes every time', () => {
    const again = buildJournal([...TEAM].reverse(), mapping).journal!;
    expect(journalCsv([voucher(again)])).toBe(journalCsv([voucher(journal!)]));
    expect(tallyVoucher({ ...voucher(again), company: 'X' })).toBe(
      tallyVoucher({ ...voucher(journal!), company: 'X' }),
    );
  });

  it('knows a final settlement by the lines the run stored', () => {
    const person = TEAM[0]!;
    expect(carriesSettlement(person)).toBe(false);
    for (const code of ['oneoff.src.settlement.gratuity', 'recovery.src.settlement.notice'])
      expect(carriesSettlement({ ...person, lines: [{ ...person.lines[0]!, code }] })).toBe(true);
    expect(
      carriesSettlement({
        ...person,
        lines: [{ ...person.lines[0]!, code: 'oneoff.src.bonus.annual' }],
      }),
    ).toBe(false);
  });

  it('names the difference of a voucher that does not balance', () => {
    const off: ReadVoucher = {
      type: 'Journal',
      date: '2026-08-31',
      number: '1',
      narration: '',
      entries: [
        { ledger: 'A', side: 'debit', amount: 10_001n, cost: null },
        { ledger: 'B', side: 'credit', amount: 10_000n, cost: null },
      ],
    };
    expect(imbalanceOf([off])).toBe(1n);
  });

  it('allocates by department or by site alone when the company chooses that', () => {
    const byDepartment = buildJournal(TEAM, mapping, [], 'department').journal!;
    const bySite = buildJournal(TEAM, mapping, [], 'site').journal!;
    for (const j of [byDepartment, bySite]) {
      expect(j.debit).toBe(journal!.debit);
      expect(j.credit).toBe(journal!.credit);
      expect(j.lines.every((l) => l.costCentreId === null)).toBe(true);
    }
    expect(byDepartment.lines.some((l) => l.departmentId === 'dA')).toBe(true);
    expect(byDepartment.lines.every((l) => !l.locationId)).toBe(true);
    expect(bySite.lines.some((l) => l.locationId === 'l1')).toBe(true);
    expect(bySite.lines.every((l) => l.departmentId === null)).toBe(true);
  });

  it('makes a payment voucher for each day and account, balanced, and blocks without a bank ledger', () => {
    const dims = TEAM[0]!.dims;
    const paid = [
      { accountId: 'a1', date: '2026-09-01', dims, amount: 100_050n },
      { accountId: 'a1', date: '2026-09-01', dims: TEAM[2]!.dims, amount: 200_000n },
      { accountId: 'a1', date: '2026-09-03', dims, amount: 5n },
    ];
    expect(buildPayments(paid, mapping).unmapped).toEqual([bankKey('a1')]);
    const full = new Map(mapping).set(bankKey('a1'), {
      key: bankKey('a1'),
      ledger: 'Current account',
      splitDepartment: false,
      splitCostCentre: false,
    });
    const { entries } = buildPayments(paid, full);
    expect(entries.map((e) => [e.date, e.journal.debit, e.journal.credit])).toEqual([
      ['2026-09-01', 300_050n, 300_050n],
      ['2026-09-03', 5n, 5n],
    ]);
    const xml = tallyVouchers(
      'Demo',
      entries.map((e, i) => ({
        ...voucher(e.journal),
        voucherType: 'Payment' as const,
        voucherNumber: `PMT/${i + 1}`,
        date: e.date,
      })),
    );
    const read = readTallyVouchers(xml);
    expect(read.map((v) => v.type)).toEqual(['Payment', 'Payment']);
    expect(read[0]!.entries.at(-1)).toMatchObject({
      ledger: 'Current account',
      side: 'credit',
      amount: 300_050n,
    });
    expect(imbalanceOf(read)).toBe(0n);
  });
});

describe('whether a settlement is paid', () => {
  // A run recorded as paid by hand, with no bank file: someone with money to get and no payment.
  const byHand = {
    runPaid: true,
    latest: undefined,
    byFile: false,
    held: false,
    payNet: 5_000_000n,
  };

  it('takes the run’s mark where no bank file could show the payment', () => {
    expect(settlementStanding(byHand)).toBe('run');
    expect(settlementStanding({ ...byHand, runPaid: false })).toBeNull();
    // Nothing to pay them, although others were paid through a file.
    expect(settlementStanding({ ...byHand, byFile: true, payNet: 0n })).toBe('run');
  });

  it('does not take it for held pay, or for someone the bank file left out', () => {
    expect(settlementStanding({ ...byHand, held: true })).toBeNull();
    expect(settlementStanding({ ...byHand, held: true, payNet: 0n })).toBeNull();
    expect(settlementStanding({ ...byHand, byFile: true })).toBeNull();
  });

  it('goes by their own payment when there is one', () => {
    expect(settlementStanding({ ...byHand, latest: 'paid', byFile: true, runPaid: false })).toBe(
      'payment',
    );
    for (const latest of ['failed', 'returned', 'sent', 'void'])
      expect(settlementStanding({ ...byHand, latest, byFile: true })).toBeNull();
  });
});
