import { describe, expect, it } from 'vitest';
import { buildFixtureWorkbook, FIXTURE } from '../testing';
import { parseHierarchyWorkbook } from './parse';
import { buildPlan, functionMismatch, normKey, parseGradeRank, suggestMapping } from './plan';
import { emptyDecisions, type Masters } from './types';

const masters: Masters = {
  departments: [
    { id: 'd-hr', code: 'HR', name: 'Human Resources' },
    { id: 'd-fin', code: 'FIN', name: 'Finance & Accounts' },
    { id: 'd-eng', code: 'ENG', name: 'Engineering & Design' },
    { id: 'd-qa', code: 'QA', name: 'Quality' },
  ],
  grades: [
    { id: 'g-cs', code: 'C-SUITE', label: 'C-Suite', rank: 0 },
    ...Array.from({ length: 9 }, (_, i) => ({
      id: `g-${i + 1}`,
      code: `L${i + 1}`,
      label: `L${i + 1}`,
      rank: i + 1,
    })),
  ],
  entities: [
    { id: 'e-a', code: 'AAA', legalName: 'Alpha Solar Private Limited' },
    { id: 'e-b', code: 'BBB', legalName: 'Beta Power Private Limited' },
  ],
  importedSeats: new Set(),
  people: [],
};

async function fixturePlan() {
  const { rows } = await parseHierarchyWorkbook(await buildFixtureWorkbook());
  const mapping = suggestMapping(rows, masters);
  mapping.entities.alpha = 'e-a';
  mapping.entities.beta = 'e-b';
  return { rows, mapping, plan: buildPlan(rows, mapping, emptyDecisions(), masters) };
}

describe('hierarchy workbook parsing', () => {
  it('reads the real shape: title rows, header with typo, blank rows, forward-filled departments', async () => {
    const { rows, headerRow } = await parseHierarchyWorkbook(await buildFixtureWorkbook());
    expect(headerRow).toBe(3);
    expect(rows).toHaveLength(FIXTURE.seats);
    expect(rows.filter((r) => !r.name)).toHaveLength(FIXTURE.vacant);
    expect(new Set(rows.map((r) => r.dept))).toEqual(new Set(FIXTURE.departments));
    // Hyperlink cells give the address; phone cells keep digits as written.
    expect(rows[0]!.email).toBe('aarav@demo.solarhr.test');
    expect(rows[2]!.phoneRaw).toBe('9000001003');
  });
});

describe('mapping suggestions', () => {
  it('matches departments by name or by one name inside the other, and creates the rest', async () => {
    const { mapping } = await fixturePlan();
    expect(mapping.departments[normKey('HR')]).toEqual({ id: 'd-hr' });
    expect(mapping.departments[normKey('Finance')]).toEqual({ id: 'd-fin' });
    expect(mapping.departments[normKey('Design')]).toEqual({ id: 'd-eng' });
    expect(mapping.departments[normKey('Quality')]).toEqual({ id: 'd-qa' });
    expect(mapping.departments[normKey('Board')]).toMatchObject({ create: { name: 'Board' } });
    expect(mapping.grades.l10).toMatchObject({ create: { code: 'L10', rank: 10 } });
    expect(mapping.grades.csuite).toEqual({ id: 'g-cs' });
  });
  it('reads grade ranks', () => {
    expect(parseGradeRank('C Suite')).toBe(0);
    expect(parseGradeRank('L7')).toBe(7);
    expect(parseGradeRank('Trainee')).toBeNull();
  });
});

describe('review list', () => {
  it('has every required category for the fixture', async () => {
    const { plan } = await fixturePlan();
    const categories = new Set(plan.items.map((i) => i.category));
    for (const category of [
      'missing_entity',
      'shared_email',
      'invalid_phone',
      'unknown_grade',
      'unknown_department',
      'possible_duplicate',
      'department_mismatch',
      'vacant_seat',
      'inferred_reports_to',
    ] as const) {
      expect(categories, category).toContain(category);
    }
    expect(plan.stats.vacant).toBe(FIXTURE.vacant);
    expect(plan.stats.filled).toBe(FIXTURE.filled);
  });

  it('flags the specific quirks: shared mailbox, short phone, function under the wrong department', async () => {
    const { plan, rows } = await fixturePlan();
    const rowOf = (name: string) => rows.find((r) => r.name === name)!.rowNumber;
    const has = (category: string, row: number) =>
      plan.items.some((i) => i.category === category && i.rowNumber === row);
    expect(has('shared_email', rowOf('Chirag Demo-Shah'))).toBe(true);
    expect(has('shared_email', rowOf('Dipti Demo-Menon'))).toBe(true);
    expect(has('invalid_phone', rowOf('Gauri Demo-Iyer'))).toBe(true);
    expect(has('department_mismatch', rowOf('Farid Demo-Khan'))).toBe(true);
    expect(has('department_mismatch', rowOf('Leena Demo-Bhat'))).toBe(true);
    expect(has('possible_duplicate', rowOf('Ishaan Demo-Patil'))).toBe(true);
    expect(has('missing_entity', rowOf('Gauri Demo-Iyer'))).toBe(true);
    expect(functionMismatch('Quality Engineer', 'Quality')).toBeNull();
  });

  it('blocks submission until items needing a decision are accepted or fixed', async () => {
    const { rows, mapping } = await fixturePlan();
    const first = buildPlan(rows, mapping, emptyDecisions(), masters);
    expect(first.stats.blocking).toBeGreaterThan(0);
    const decisions = emptyDecisions();
    for (const item of first.items)
      if (item.requiresDecision) decisions.items[item.key] = 'accepted';
    expect(buildPlan(rows, mapping, decisions, masters).stats.blocking).toBe(0);
  });

  it('turns an entity fix into a fixed item and removes the gap', async () => {
    const { rows, mapping } = await fixturePlan();
    const gauri = rows.find((r) => r.name === 'Gauri Demo-Iyer')!;
    const decisions = emptyDecisions();
    decisions.overrides.entityByRow = { [String(gauri.rowNumber)]: 'e-a' };
    const plan = buildPlan(rows, mapping, decisions, masters);
    expect(plan.positions.find((p) => p.rowNumber === gauri.rowNumber)!.entityId).toBe('e-a');
    expect(plan.items.find((i) => i.key === `missing_entity:${gauri.rowNumber}`)!.status).toBe(
      'fixed',
    );
  });
});

describe('reports-to heuristic', () => {
  it('proposes department heads under C-Suite and others under the nearest higher grade, all flagged inferred', async () => {
    const { plan, rows } = await fixturePlan();
    const seat = (name: string) =>
      plan.positions.find((p) => p.rowNumber === rows.find((r) => r.name === name)!.rowNumber)!;
    const rowOf = (name: string) => rows.find((r) => r.name === name)!.rowNumber;
    const root = seat('Aarav Demo-Khanna');
    expect(root.reportsToRow).toBeNull();
    // The second C-Suite seat (vacant COO) reports to the root.
    const coo = plan.positions.find((p) => p.title === 'Chief Operating Officer')!;
    expect(coo.reportsToRow).toBe(root.rowNumber);
    // Department head (highest grade) reports to a C-Suite seat.
    expect(seat('Bhavna Demo-Nair').isHead).toBe(true);
    expect([root.rowNumber, coo.rowNumber]).toContain(seat('Bhavna Demo-Nair').reportsToRow);
    // L4 reports to the head (L1) of Finance; L6 to the nearest higher grade (L4).
    expect(seat('Chirag Demo-Shah').reportsToRow).toBe(rowOf('Bhavna Demo-Nair'));
    expect(seat('Dipti Demo-Menon').reportsToRow).toBe(rowOf('Chirag Demo-Shah'));
    for (const p of plan.positions)
      if (p.reportsToRow !== null) expect(p.reportsToInferred).toBe(true);
  });

  it('keeps a hand-set line as a confirmed decision and rejects a loop', async () => {
    const { plan, rows, mapping } = await fixturePlan();
    const rowOf = (name: string) => rows.find((r) => r.name === name)!.rowNumber;
    const dipti = rowOf('Dipti Demo-Menon');
    const bhavna = rowOf('Bhavna Demo-Nair');
    const decisions = emptyDecisions();
    decisions.overrides.reportsTo = { [String(dipti)]: bhavna };
    const changed = buildPlan(rows, mapping, decisions, masters);
    const seat = changed.positions.find((p) => p.rowNumber === dipti)!;
    expect(seat.reportsToRow).toBe(bhavna);
    expect(seat.reportsToInferred).toBe(false);
    // Bhavna → Dipti while Dipti → Bhavna would loop.
    decisions.overrides.reportsTo[String(bhavna)] = dipti;
    const looped = buildPlan(rows, mapping, decisions, masters);
    expect(looped.items.some((i) => i.category === 'invalid_reports_to')).toBe(true);
    expect(plan.stats.blocking).toBeGreaterThan(0);
  });
});
