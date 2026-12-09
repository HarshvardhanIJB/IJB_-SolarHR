import { describe, expect, it } from 'vitest';
import {
  bonusPayer,
  claimIsLive,
  claimStep,
  runMayTake,
  sameClaim,
  unpaidNext,
  type ClaimRef,
  type PayerSettlement,
} from './index';

/*
 * The bonus claim rules as a pure state machine (review 3 of WP-37), driven by seeded random
 * events: settlements opened, computed, approved, cancelled and reopened; people held, released,
 * excluded and included; regular and supplementary runs of the pay month computed, approved,
 * locked, sent back, cancelled and paid; rehires. The machine uses the same decisions as the
 * database code (`claimStep`, `claimIsLive`, `runMayTake`, `bonusPayer`, `unpaidNext`) and models
 * what the services and the lock hook refuse. After every step: no row has two claimants, a paid row
 * was paid by its claimant, no row is paid twice (counted from the payments themselves: lines paid
 * by a run, held lines paid by the run releasing them, bonus carried by a paid settlement), and an
 * unpaid row has a live claim or an action. At the end, following only the listed actions (and
 * cancelling settlements that leave later, whose final months fall outside the model), every row is
 * paid exactly once. The database tests cover the constraint, the hooks and the services.
 */

type SettlementStatus = 'draft' | 'approved' | 'paid' | 'cancelled';
type RunStatus = 'draft' | 'approved' | 'locked' | 'paid' | 'cancelled';
type State = 'included' | 'held' | 'excluded';

interface MSettlement {
  id: string;
  person: string;
  employment: string;
  /** Leaves in the pay month (its final month is that month's run) or later. */
  inPayMonth: boolean;
  status: SettlementStatus;
  carries: string[];
}
interface MRunPerson {
  id: string;
  person: string;
  mode: 'full' | 'one_off' | 'release';
  state: State;
  lines: string[];
  releases: string | null;
}
interface MRun {
  id: string;
  kind: 'regular' | 'supplementary';
  status: RunStatus;
  people: MRunPerson[];
  computed: boolean;
}
interface MRow {
  id: string;
  person: string;
  employment: string;
  claim: ClaimRef | null;
  paidBy: string | null;
}

const PEOPLE = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];

function generator(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

class Refused extends Error {}
const refuse = (why: string): never => {
  throw new Refused(why);
};

class Model {
  rows: MRow[];
  settlements: MSettlement[] = [];
  runs: MRun[] = [];
  employment = new Map<string, string>();
  /** Payments made, counted from what was paid (not from the claim columns). */
  payments = new Map<string, number>();
  private n = 0;

  /** People no pay group can run for (review 6: inactive, or no settings for the month). */
  noGroup: Set<string>;

  constructor(noGroup: readonly string[] = []) {
    this.noGroup = new Set(noGroup);
    for (const p of PEOPLE) this.employment.set(p, `E-${p}`);
    this.rows = PEOPLE.map((p) => ({
      id: `B-${p}`,
      person: p,
      employment: `E-${p}`,
      claim: null,
      paidBy: null,
    }));
  }

  next = (prefix: string) => `${prefix}${++this.n}`;
  rp = (id: string) =>
    this.runs.flatMap((r) => r.people.map((p) => ({ run: r, p }))).find((x) => x.p.id === id);
  settlement = (id: string) => this.settlements.find((s) => s.id === id);

  live(row: MRow): boolean {
    if (!row.claim) return false;
    if (row.claim.kind === 'settlement')
      return claimIsLive({ kind: 'settlement', status: this.settlement(row.claim.id)!.status });
    const x = this.rp(row.claim.id)!;
    return claimIsLive({ kind: 'run', runStatus: x.run.status, personState: x.p.state });
  }

  payers(person: string): PayerSettlement[] {
    return this.settlements
      .filter((s) => s.person === person && s.status !== 'cancelled')
      .map((s) => ({
        id: s.id,
        chain: [s.employment],
        lastWorkingDay: s.inPayMonth ? '2027-01-20' : '2027-02-15',
        status: s.status,
      }));
  }

  /** The claim point: what a claimant carries, taking what is its own to take. */
  claimFor(me: ClaimRef, person: string, mayTake: boolean): string[] {
    const out: string[] = [];
    for (const row of this.rows.filter((r) => r.person === person && r.paidBy === null)) {
      const step = claimStep({
        current: row.claim,
        currentLive: this.live(row),
        me,
        should: bonusPayer({ employmentId: row.employment }, this.payers(person)),
        payrollMayTake: mayTake,
      });
      if (step === 'skip') continue;
      if (step === 'release_and_take' || step === 'take') row.claim = me;
      out.push(row.id);
    }
    return out;
  }

  /**
   * The final month of an in-pay-month leaver is already computed in full by a locked run, paid or
   * held (as payroll-run's `wageHistory` counts it: every full row that is not excluded).
   */
  finalMonthLocked(person: string): boolean {
    return this.runs.some(
      (r) =>
        (r.status === 'locked' || r.status === 'paid') &&
        r.people.some((p) => p.person === person && p.mode === 'full' && p.state !== 'excluded'),
    );
  }

  computeSettlement(s: MSettlement) {
    if (s.status !== 'draft') refuse('not draft');
    const blocked = this.settlementBlocked(s);
    s.carries = blocked ? [] : this.claimFor({ kind: 'settlement', id: s.id }, s.person, false);
    for (const row of this.rows)
      if (
        sameClaim(row.claim, { kind: 'settlement', id: s.id }) &&
        row.paidBy === null &&
        !s.carries.includes(row.id)
      )
        row.claim = null;
  }

  dirty(run: MRun) {
    run.computed = false;
  }

  computeRun(run: MRun) {
    if (run.status !== 'draft') refuse('not draft');
    for (const p of run.people) {
      if (p.state === 'excluded' || p.mode === 'release') {
        p.lines = [];
        continue;
      }
      p.lines = this.claimFor(
        { kind: 'run', id: p.id },
        p.person,
        runMayTake({ runKind: run.kind, mode: p.mode, runMonth: 'jan', payMonth: 'jan' }),
      );
    }
    run.computed = true;
  }

  /** A settlement this run carries: an in-pay-month leaver the run computes in full. */
  carriedBy(run: MRun) {
    return this.settlements.filter(
      (s) =>
        s.inPayMonth &&
        s.status !== 'cancelled' &&
        s.status !== 'paid' &&
        run.people.some(
          (p) => p.person === s.person && p.mode === 'full' && p.state !== 'excluded',
        ),
    );
  }

  lock(run: MRun) {
    if (run.status !== 'approved') refuse('not approved');
    for (const s of this.carriedBy(run)) {
      const p = run.people.find((x) => x.person === s.person && x.mode === 'full')!;
      if (p.state === 'held') refuse('excludeLeaver');
      if (s.status !== 'approved') refuse('openForRun');
      if (
        s.carries.some(
          (id) =>
            !sameClaim(this.rows.find((r) => r.id === id)!.claim, { kind: 'settlement', id: s.id }),
        )
      )
        refuse('bonusClaimLost');
    }
    // Claims of people excluded from the run end; every bonus line must be its holder's claim.
    for (const p of run.people.filter((x) => x.state === 'excluded'))
      for (const row of this.rows)
        if (sameClaim(row.claim, { kind: 'run', id: p.id }) && row.paidBy === null)
          row.claim = null;
    for (const p of run.people)
      for (const id of p.lines)
        if (!sameClaim(this.rows.find((r) => r.id === id)!.claim, { kind: 'run', id: p.id }))
          refuse('bonusClaimLost');
    run.status = 'locked';
  }

  pay(run: MRun) {
    if (run.status !== 'locked') refuse('not locked');
    run.status = 'paid';
    const pay = (rowId: string) => this.payments.set(rowId, (this.payments.get(rowId) ?? 0) + 1);
    const paidClaims: ClaimRef[] = [];
    for (const p of run.people) {
      if (p.state === 'included' && p.mode !== 'release') {
        p.lines.forEach(pay);
        paidClaims.push({ kind: 'run', id: p.id });
      }
      if (p.releases) {
        this.rp(p.releases)!.p.lines.forEach(pay);
        paidClaims.push({ kind: 'run', id: p.releases });
      }
    }
    for (const s of this.carriedBy(run)) {
      const p = run.people.find((x) => x.person === s.person && x.mode === 'full')!;
      if (p.state !== 'included' || s.status !== 'approved') continue;
      s.status = 'paid';
      s.carries.forEach(pay);
      paidClaims.push({ kind: 'settlement', id: s.id });
    }
    // Marked paid only through the claimant's payment (the database guard).
    for (const row of this.rows)
      if (row.paidBy === null && paidClaims.some((c) => sameClaim(c, row.claim)))
        row.paidBy = run.id;
  }

  regular() {
    return this.runs.find((r) => r.kind === 'regular' && r.status !== 'cancelled');
  }

  // ---- events (each may be refused, as the services refuse) ----
  open(person: string, inPayMonth: boolean) {
    if (
      this.settlements.some(
        (s) =>
          s.person === person &&
          s.status !== 'cancelled' &&
          s.employment === this.employment.get(person),
      )
    )
      refuse('alreadyOpen');
    const s: MSettlement = {
      id: this.next('S'),
      person,
      employment: this.employment.get(person)!,
      inPayMonth,
      status: 'draft',
      carries: [],
    };
    this.settlements.push(s);
    this.computeSettlement(s);
    for (const r of this.runs) if (r.status === 'draft') this.dirty(r);
  }
  approveSettlement(s: MSettlement) {
    this.computeSettlement(s);
    // A compute that is not ok cannot be sent (the settlement waits as a blocked draft).
    if (this.settlementBlocked(s)) refuse('notOk');
    s.status = 'approved';
  }
  /** Its compute is not ok: the final month already paid by a locked run, or no pay group. */
  settlementBlocked(s: MSettlement): boolean {
    return (s.inPayMonth && this.finalMonthLocked(s.person)) || this.noGroup.has(s.person);
  }
  cancelSettlement(s: MSettlement) {
    if (s.status !== 'draft') refuse('notDraft');
    s.status = 'cancelled';
    for (const row of this.rows)
      if (sameClaim(row.claim, { kind: 'settlement', id: s.id }) && row.paidBy === null)
        row.claim = null;
    for (const r of this.runs) if (r.status === 'draft') this.dirty(r);
  }
  /** `reopenSettlement` refuses: a locked run pays the leaver's final month (`runLocked`). */
  reopenRefused(s: MSettlement): boolean {
    return (
      s.inPayMonth &&
      this.runs.some(
        (r) =>
          r.status === 'locked' &&
          r.people.some(
            (p) => p.person === s.person && p.mode === 'full' && p.state === 'included',
          ),
      )
    );
  }
  reopenSettlement(s: MSettlement) {
    if (s.status !== 'approved') refuse('notApproved');
    if (this.reopenRefused(s)) refuse('runLocked');
    s.status = 'draft';
    this.computeSettlement(s);
  }
  createRegular() {
    if (this.regular()) refuse('exists');
    this.runs.push({
      id: this.next('R'),
      kind: 'regular',
      status: 'draft',
      computed: false,
      people: PEOPLE.filter((p) => !this.noGroup.has(p)).map((p) => ({
        id: this.next('RP'),
        person: p,
        mode: 'full',
        state: 'included',
        lines: [],
        releases: null,
      })),
    });
  }
  createSupplementary() {
    const base = this.regular();
    if (!base || (base.status !== 'locked' && base.status !== 'paid')) refuse('monthNotLocked');
    const paidBefore = new Set(
      this.runs
        .filter((r) => r.status === 'locked' || r.status === 'paid')
        .flatMap((r) =>
          r.people.filter((p) => p.mode === 'full' && p.state !== 'excluded').map((p) => p.person),
        ),
    );
    this.runs.push({
      id: this.next('U'),
      kind: 'supplementary',
      status: 'draft',
      computed: false,
      people: PEOPLE.filter((p) => !paidBefore.has(p) && !this.noGroup.has(p)).map((p) => ({
        id: this.next('RP'),
        person: p,
        mode: 'full',
        state: 'included',
        lines: [],
        releases: null,
      })),
    });
  }
  setState(run: MRun, person: string, from: State, to: State) {
    if (run.status !== 'draft') refuse('notDraft');
    const p = run.people.find((x) => x.person === person && x.mode !== 'release');
    if (!p || p.state !== from) refuse('state');
    if (to === 'held' && run.kind !== 'regular') refuse('hold');
    p!.state = to;
    if (to === 'excluded') p!.lines = [];
    this.dirty(run);
  }
  oneOff(run: MRun, person: string) {
    if (run.kind !== 'supplementary' || run.status !== 'draft') refuse('notSupplementary');
    if (this.noGroup.has(person)) refuse('notMember');
    if (run.people.some((p) => p.person === person && p.mode !== 'release')) refuse('present');
    run.people.push({
      id: this.next('RP'),
      person,
      mode: 'one_off',
      state: 'included',
      lines: [],
      releases: null,
    });
    this.dirty(run);
  }
  release(run: MRun) {
    if (run.kind !== 'supplementary' || run.status !== 'draft') refuse('notSupplementary');
    const chosen = new Set(
      this.runs
        .filter((r) => r.status !== 'cancelled')
        .flatMap((r) => r.people.map((p) => p.releases)),
    );
    const held = this.runs
      .filter((r) => r.kind === 'regular' && (r.status === 'locked' || r.status === 'paid'))
      .flatMap((r) => r.people.filter((p) => p.state === 'held' && !chosen.has(p.id)));
    if (held.length === 0) refuse('nothingHeld');
    run.people.push({
      id: this.next('RP'),
      person: held[0]!.person,
      mode: 'release',
      state: 'included',
      lines: [],
      releases: held[0]!.id,
    });
    this.dirty(run);
  }
  approveRun(run: MRun) {
    this.computeRun(run);
    run.status = 'approved';
  }
  sendBack(run: MRun) {
    if (run.status !== 'approved') refuse('cannotSendBack');
    run.status = 'draft';
  }
  cancelRun(run: MRun) {
    if (run.status !== 'draft') refuse('notDraft');
    run.status = 'cancelled';
  }
  rehire(person: string) {
    if (!this.settlements.some((s) => s.person === person && s.status === 'paid'))
      refuse('notLeft');
    this.employment.set(person, this.next(`E-${person}-`));
  }

  // ---- checks ----
  check(label: string) {
    for (const row of this.rows) {
      const n = this.payments.get(row.id) ?? 0;
      expect(n, `${label}: ${row.id} paid ${n} times`).toBeLessThanOrEqual(1);
      expect(row.paidBy !== null, `${label}: ${row.id} marked paid`).toBe(n === 1);
      if (row.paidBy !== null)
        expect(row.claim, `${label}: ${row.id} paid without claim`).not.toBeNull();
      if (row.paidBy === null && !this.live(row)) {
        const s = this.shouldOf(row);
        const next = this.nextFor(row);
        // An action, or a stated reason why none can work now (never silence).
        expect(next.action ?? next.cannot, `${label}: ${row.id} has no next step`).toBeTruthy();
        // The action shown is one the model accepts for that person now.
        if (next.action === 'reopen_settlement' && s?.status === 'approved')
          expect(this.reopenRefused(s), `${label}: ${row.id} reopen refused`).toBe(false);
        if (next.action === 'compute_settlement') expect(this.settlementBlocked(s!)).toBe(false);
        if (next.cannot === 'no_pay_group') expect(this.noGroup.has(row.person), label).toBe(true);
        if (next.cannot === 'settlement_blocked')
          expect(this.settlementBlocked(s!), label).toBe(true);
      }
    }
  }

  shouldOf(row: MRow): MSettlement | null {
    const should = bonusPayer({ employmentId: row.employment }, this.payers(row.person));
    return should ? this.settlement(should)! : null;
  }

  /** What "Not yet paid" shows for an unclaimed row (everyone is employed in the pay month). */
  nextFor(row: MRow) {
    const s = this.shouldOf(row);
    const base = this.regular();
    const mine = base?.people.find((p) => p.person === row.person && p.mode === 'full');
    return unpaidNext({
      should: s
        ? {
            status: s.status,
            blocked: s.status === 'draft' && this.settlementBlocked(s),
            runLocked: s.status === 'approved' && this.reopenRefused(s),
          }
        : null,
      employedInPayMonth: true,
      inPayGroup: !this.noGroup.has(row.person),
      payMonthRun: base ? { status: base.status, personState: mine?.state ?? 'absent' } : null,
    });
  }
}

function runSequence(seed: number, steps: number, noGroup: readonly string[] = []) {
  const m = new Model(noGroup);
  const random = generator(seed);
  const pick = <T>(list: readonly T[]): T | undefined =>
    list.length ? list[Math.floor(random() * list.length)] : undefined;
  const anyRun = (statuses: RunStatus[]) => pick(m.runs.filter((r) => statuses.includes(r.status)));
  const anySettlement = (statuses: SettlementStatus[]) =>
    pick(m.settlements.filter((s) => statuses.includes(s.status)));
  const events: Record<string, () => void> = {
    open: () => m.open(pick(PEOPLE)!, random() < 0.6),
    computeSettlement: () => {
      const s = anySettlement(['draft']);
      if (s) m.computeSettlement(s);
    },
    approveSettlement: () => {
      const s = anySettlement(['draft']);
      if (s) m.approveSettlement(s);
    },
    cancelSettlement: () => {
      const s = anySettlement(['draft']);
      if (s) m.cancelSettlement(s);
    },
    reopenSettlement: () => {
      const s = anySettlement(['approved']);
      if (s) m.reopenSettlement(s);
    },
    regular: () => m.createRegular(),
    supplementary: () => m.createSupplementary(),
    hold: () => {
      const r = anyRun(['draft']);
      if (r) m.setState(r, pick(PEOPLE)!, 'included', 'held');
    },
    lift: () => {
      const r = anyRun(['draft']);
      if (r) m.setState(r, pick(PEOPLE)!, 'held', 'included');
    },
    exclude: () => {
      const r = anyRun(['draft']);
      if (r) m.setState(r, pick(PEOPLE)!, 'included', 'excluded');
    },
    include: () => {
      const r = anyRun(['draft']);
      if (r) m.setState(r, pick(PEOPLE)!, 'excluded', 'included');
    },
    oneOff: () => {
      const r = anyRun(['draft']);
      if (r) m.oneOff(r, pick(PEOPLE)!);
    },
    release: () => {
      const r = anyRun(['draft']);
      if (r) m.release(r);
    },
    compute: () => {
      const r = anyRun(['draft']);
      if (r) m.computeRun(r);
    },
    approveRun: () => {
      const r = anyRun(['draft']);
      if (r) m.approveRun(r);
    },
    lock: () => {
      const r = anyRun(['approved']);
      if (r) m.lock(r);
    },
    sendBack: () => {
      const r = anyRun(['approved']);
      if (r) m.sendBack(r);
    },
    pay: () => {
      const r = anyRun(['locked']);
      if (r) m.pay(r);
    },
    cancelRun: () => {
      const r = anyRun(['draft']);
      if (r) m.cancelRun(r);
    },
    rehire: () => m.rehire(pick(PEOPLE)!),
  };
  const names = Object.keys(events);
  let done = 0;
  for (let step = 1; step <= steps; step += 1) {
    const name = pick(names)!;
    try {
      events[name]!();
      done += 1;
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
    }
    m.check(`seed ${seed} step ${step} (${name})`);
  }
  return { m, done };
}

/** Follows the listed actions until every row is paid (settlements leaving later are cancelled). */
function complete(m: Model, seed: number) {
  const attempt = (fn: () => void) => {
    try {
      fn();
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
    }
  };
  for (let round = 0; round < 20 && m.rows.some((r) => r.paidBy === null); round += 1) {
    // Runs in progress: pay what is locked; send back and cancel what is not.
    for (const r of m.runs.filter((x) => x.status === 'locked')) m.pay(r);
    for (const r of m.runs.filter((x) => x.status === 'approved')) m.sendBack(r);
    for (const r of m.runs.filter((x) => x.status === 'draft')) m.cancelRun(r);
    // Settlements: those leaving later are cancelled (their month is outside the model); those
    // leaving in the pay month are computed again and approved (or cancelled when blocked).
    for (const s of m.settlements.filter((x) => x.status === 'approved'))
      attempt(() => m.reopenSettlement(s));
    for (const s of m.settlements.filter((x) => x.status === 'draft')) {
      if (!s.inPayMonth || m.settlementBlocked(s)) m.cancelSettlement(s);
      else m.approveSettlement(s);
    }
    // The pay month's regular run, or a supplementary run for whatever is still unpaid.
    if (!m.regular()) m.createRegular();
    const base = m.regular()!;
    let run = base;
    if (base.status === 'locked' || base.status === 'paid') {
      m.createSupplementary();
      run = m.runs[m.runs.length - 1]!;
      for (const row of m.rows.filter((r) => r.paidBy === null && !m.live(r)))
        attempt(() => m.oneOff(run, row.person));
      for (let i = 0; i < PEOPLE.length; i += 1) attempt(() => m.release(run));
    }
    m.approveRun(run);
    attempt(() => m.lock(run));
    if (run.status === 'locked') m.pay(run);
    m.check(`seed ${seed} completion ${round}`);
  }
  for (const row of m.rows) {
    if (m.noGroup.has(row.person) && row.paidBy === null) {
      // Terminal by design until they join a pay group: stated, never offered an action.
      expect(m.nextFor(row), `seed ${seed}: ${row.id}`).toEqual({
        action: null,
        cannot: 'no_pay_group',
      });
      continue;
    }
    expect(row.paidBy, `seed ${seed}: ${row.id} never paid`).not.toBeNull();
    expect(m.payments.get(row.id), `seed ${seed}: ${row.id}`).toBe(1);
  }
}

describe('bonus claims as a state machine', () => {
  it('keeps every row paid at most once, claimed or actionable, over random sequences', () => {
    let total = 0;
    for (let seed = 1; seed <= 200; seed += 1) {
      // Every fourth story has someone no pay group can run for (review 6).
      const { m, done } = runSequence(seed, 300, seed % 4 === 0 ? ['p6'] : []);
      total += done;
      complete(m, seed);
    }
    // The sequences did real work, not only refusals.
    expect(total).toBeGreaterThan(200 * 300 * 0.4);
  });

  it('covers the cases that paid twice or never before the claims', () => {
    // Finding 1: held in the pay-month run, then a settlement counting the held net.
    const a = new Model();
    a.createRegular();
    const jan = a.regular()!;
    a.setState(jan, 'p1', 'included', 'held');
    a.approveRun(jan);
    a.lock(jan);
    a.pay(jan);
    a.open('p1', false);
    expect(a.settlements[0]!.carries).toEqual([]);
    a.createSupplementary();
    const supp = a.runs[1]!;
    a.release(supp);
    a.approveRun(supp);
    a.lock(supp);
    a.pay(supp);
    expect(a.payments.get('B-p1')).toBe(1);
    // Finding 2: the run is locked but unpaid when the settlement opens.
    const b = new Model();
    b.createRegular();
    b.approveRun(b.regular()!);
    b.lock(b.regular()!);
    b.open('p2', false);
    expect(b.settlements[0]!.carries).toEqual([]);
    b.pay(b.regular()!);
    expect(b.payments.get('B-p2')).toBe(1);
    // Finding 3: a settlement approved before; once paid, the row is payroll's.
    const c = new Model();
    c.open('p3', true);
    c.approveSettlement(c.settlements[0]!);
    c.createRegular();
    c.approveRun(c.regular()!);
    c.lock(c.regular()!);
    c.pay(c.regular()!);
    expect(c.settlements[0]!.status).toBe('paid');
    complete(c, 0);
  });
});
