import ExcelJS from 'exceljs';
import { createTemplate } from '@solarhr/core/excel';
import { getImportSpec } from '@solarhr/core/excel';
import type { ScopedSession } from '@solarhr/core';
import type { SeededTestDatabase } from '@solarhr/core/testing';
import { seedPayrollRunForTest } from '@solarhr/module-payroll-run/testing';
import { seedGoLive } from './seed';

/*
 * The invented company of the migration tests: about 50 seats, 40 people in two legal entities and
 * seven departments, all generated here. Nobody in it is real; names and mailboxes are made up and
 * the mailboxes end in .test. The seat, name and pay generator is a plain function of the seat's
 * number, so a test can say exactly what the totals must be.
 */

export const INVENTED_DEPARTMENTS = [
  'Plant Engineering',
  'Field Operations',
  'Materials and Stores',
  'Finance and Legal',
  'People and Culture',
  'Sales and Tenders',
  'Safety and Compliance',
] as const;

const FIRST = [
  'Aditi',
  'Bharat',
  'Charu',
  'Devika',
  'Eshan',
  'Farida',
  'Gaurav',
  'Harini',
  'Ishaan',
  'Jaya',
  'Kabir',
  'Lata',
  'Manav',
  'Nisha',
  'Omkar',
  'Padma',
  'Qadir',
  'Rhea',
  'Sahil',
  'Tara',
  'Uday',
  'Vimala',
  'Wasim',
  'Xena',
  'Yash',
  'Zoya',
  'Anvi',
  'Bodhi',
  'Chitra',
  'Dhruv',
  'Esha',
  'Firoz',
  'Gita',
  'Hemant',
  'Indu',
  'Jatin',
  'Kiran',
  'Leela',
  'Mohit',
  'Neel',
];

export interface InventedSeat {
  n: number;
  dept: string;
  name: string | null;
  grade: string;
  designation: string;
  email: string | null;
  entity: 'Alpha' | 'Beta';
  /** Annual pay in rupees on the first date (people only). */
  annualRupees: number | null;
  /** Annual pay in rupees from the revision date, for some people. */
  revisedRupees: number | null;
}

/** The grade codes the demo bands know: min = 100 000 + 50 000 × (10 − k) for Lk, ×4 for the max. */
const bandMin = (grade: string) => {
  const m = /^L(\d+)$/.exec(grade);
  return 100_000 + (m ? 10 - Number(m[1]) : 11) * 50_000;
};

export const REVISION_DATE = '2026-07-01';
export const START_DATE = '2026-04-01';
/** The last day the earlier records cover: balances are brought over as of this day, and accrual starts the day after. */
export const OPENING_DATE = '2026-03-31';

/** 50 seats: a CEO and a vacant COO, then seven departments with a head and five or six more seats each; 10 vacant. */
export function inventedSeats(): InventedSeat[] {
  const seats: InventedSeat[] = [];
  const add = (
    seat: Omit<InventedSeat, 'n' | 'annualRupees' | 'revisedRupees' | 'email' | 'entity'> & {
      entity?: 'Alpha' | 'Beta';
    },
  ) => {
    const n = seats.length + 1;
    const filled = seat.name !== null;
    const slug = seat.name ? seat.name.toLowerCase().replace(/[^a-z]+/g, '.') : null;
    seats.push({
      ...seat,
      n,
      entity: seat.entity ?? (n % 3 === 0 ? 'Beta' : 'Alpha'),
      email: slug ? `${slug}.${n}@invented.example.test` : null,
      annualRupees: filled ? bandMin(seat.grade) * 2 : null,
      revisedRupees: filled && n % 4 === 0 ? Math.round(bandMin(seat.grade) * 2.2) : null,
    });
  };
  const person = (i: number) => `${FIRST[i % FIRST.length]} Demo-Invented${i}`;
  let p = 0;
  add({
    dept: 'Leadership',
    name: person(p++),
    grade: 'C Suite',
    designation: 'Chief Executive Officer',
  });
  add({ dept: 'Leadership', name: null, grade: 'C Suite', designation: 'Chief Operating Officer' });
  INVENTED_DEPARTMENTS.forEach((dept, d) => {
    add({ dept, name: person(p++), grade: 'L1', designation: `Head - ${dept}` });
    const size = d < 6 ? 6 : 5;
    for (let k = 0; k < size; k += 1) {
      const vacant = (k === 5 && d < 5) || (k === 4 && d < 4);
      add({
        dept,
        name: vacant ? null : person(p++),
        grade: ['L3', 'L4', 'L4', 'L5', 'L5', 'L6'][k]!,
        designation: `${['Manager', 'Senior Engineer', 'Engineer', 'Executive', 'Associate', 'Trainee'][k]!} - ${dept}`,
      });
    }
  });
  return seats;
}

export function inventedStats(seats = inventedSeats()) {
  const filled = seats.filter((s) => s.name);
  const byDept = new Map<string, number>();
  for (const s of filled) byDept.set(s.dept, (byDept.get(s.dept) ?? 0) + 1);
  return {
    seats: seats.length,
    filled: filled.length,
    vacant: seats.length - filled.length,
    byDept,
    /** The sum of each person's monthly share of the pay in force today (the revised pay where there is one). */
    monthlyGrossPaise: filled.reduce(
      (sum, s) => sum + (BigInt((s.revisedRupees ?? s.annualRupees)!) * 100n) / 12n,
      0n,
    ),
  };
}

/** The hierarchy workbook in the shape of the company's own file (see the org module's fixture). */
export async function buildInventedHierarchy(seats = inventedSeats()): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Organizational Hierarchy');
  sheet.mergeCells('A1:K1');
  sheet.getCell('A1').value = 'Invented Solar Works (made up for tests)';
  sheet.getRow(3).values = [
    'Sr. No.',
    'Dept',
    'Name of the Person',
    'Grade',
    'Designation',
    'Contact Details',
    'Mail',
    'Solar EPC Experience',
    'Exp.',
    'Roles & Resposiblities',
    'Remark',
  ];
  let row = 5;
  let lastDept = '';
  for (const seat of seats) {
    if (seat.dept !== lastDept) row += 1; // a spacer row between groups
    const target = sheet.getRow(row);
    target.getCell(1).value = seat.n;
    if (seat.dept !== lastDept) target.getCell(2).value = seat.dept;
    if (seat.name) target.getCell(3).value = seat.name;
    target.getCell(4).value = seat.grade;
    target.getCell(5).value = seat.designation;
    if (seat.email) target.getCell(7).value = seat.email;
    if (seat.name) {
      target.getCell(8).value = '4 years';
      target.getCell(9).value = '9 years';
    }
    target.getCell(11).value = seat.entity;
    lastDept = seat.dept;
    row += 1;
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

/** A kit template of `specKey` with `rows` (header → value) written over its example row. */
export async function filledTemplate(
  s: ScopedSession,
  specKey: string,
  rows: Record<string, string | number>[],
): Promise<Buffer> {
  const spec = getImportSpec(specKey);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load((await createTemplate(s, spec)) as never);
  const sheet = workbook.getWorksheet(spec.sheetName ?? spec.title)!;
  const columns = new Map<string, number>();
  sheet.getRow(1).eachCell((cell, column) => columns.set(String(cell.value), column));
  rows.forEach((values, index) => {
    const row = sheet.getRow(2 + index);
    for (const header of Object.keys(values)) {
      if (!columns.has(header))
        throw new Error(`The template of ${specKey} has no column "${header}"`);
    }
    // Every column is written: what a row does not give is blank (row 2 holds the template's example).
    for (const [header, column] of columns) row.getCell(column).value = values[header] ?? null;
    row.commit();
  });
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

/** What a company going live needs on a seeded test database: rules, leave, compensation, then this module. */
export async function seedGoLiveForTest(t: Pick<SeededTestDatabase, 'client' | 'orgId'>) {
  await seedPayrollRunForTest(t);
  return seedGoLive(t.client.db, t.orgId);
}
