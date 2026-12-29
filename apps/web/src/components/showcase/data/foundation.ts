import { people } from './org';

/** Sample words for the foundation specimens (badge emphasis, money, sheets, register, signed papers). */
export const foundationText = {
  badge: {
    quiet: 'Quiet: a normal state',
    wash: 'Wash: needs someone',
    tones: {
      positive: 'Active',
      neutral: 'Draft',
      accent: 'Waiting on Kabir',
      warning: 'Bank details missing',
      negative: 'Sent back',
    },
  },
  money: {
    title: 'Money',
    description: 'One format per view: two decimals, tabular figures, right-aligned.',
    inline: 'In a sentence, where every value is whole by rule:',
  },
  sheet: {
    title: 'Sheet sizes',
    description: 'For anything read, compared or decided while the list stays behind.',
    sizes: { sm: '400 px', md: '480 px', lg: '640 px', xl: '800 px' },
    body: 'The drawer takes the whole screen on a phone, whatever its size.',
  },
  table: {
    title: 'Static table',
    description:
      'Table parts for figures nobody sorts or filters, for matrices and for grids of inputs.',
    label: 'Sample cost by department',
    cols: { department: 'Department', people: 'People', net: 'Net pay' },
    total: 'Total',
  },
  register: {
    title: 'Register',
    description:
      'Column heads, the first column and the totals stay in view while the rows scroll both ways.',
    label: 'Sample salary register',
    search: 'Search name or code',
    totals: `Total, ${people.length} people`,
    cols: {
      name: 'Name',
      code: 'Code',
      days: 'Paid days',
      basic: 'Basic',
      hra: 'House rent',
      special: 'Special allowance',
      gross: 'Gross',
      pf: 'Provident fund',
      tax: 'Income tax',
      deductions: 'Deductions',
      net: 'Net pay',
      state: 'State',
    },
    states: { paid: 'Ready', hold: 'On hold' },
  },
  signed: {
    title: 'Signed document',
    description: 'Download, sign by hand, upload. One next thing to do at a time.',
    names: {
      todo: 'Joining report',
      downloaded: 'Nomination form',
      uploaded: 'Code of conduct',
      accepted: 'Asset receipt',
      sentBack: 'Bank details form',
    },
    due: 'Before your first day',
    file: 'signed-copy.jpg, 1.2 MB',
    reason: 'The signature on page 2 is cut off.',
    choose: 'Choose file',
  },
};

export interface RegisterRow {
  id: string;
  name: string;
  code: string;
  days: number;
  basic: bigint;
  hra: bigint;
  special: bigint;
  gross: bigint;
  pf: bigint;
  tax: bigint;
  deductions: bigint;
  net: bigint;
  state: 'paid' | 'hold';
}

/** Invented pay in paise, only to fill the sample table. */
export const registerRows: RegisterRow[] = people.map((person, i) => {
  const basic = 32_450_00n + BigInt(i) * 2_317_45n;
  const hra = basic / 2n;
  const special = 11_200_50n + BigInt(i) * 641_20n;
  const gross = basic + hra + special;
  const pf = 1_800_00n;
  const tax = i % 3 === 0 ? 0n : 2_150_00n + BigInt(i) * 210_75n;
  return {
    id: person.id,
    name: person.name,
    code: `SUN-${String(1001 + i)}`,
    days: i % 7 === 0 ? 29 : 31,
    basic,
    hra,
    special,
    gross,
    pf,
    tax,
    deductions: pf + tax,
    net: gross - pf - tax,
    state: i % 11 === 4 ? 'hold' : 'paid',
  };
});

export type RegisterAmount =
  'basic' | 'hra' | 'special' | 'gross' | 'pf' | 'tax' | 'deductions' | 'net';

export const registerTotal = (key: RegisterAmount): bigint =>
  registerRows.reduce((sum, row) => sum + row[key], 0n);

/** Invented figures for the static table. */
export const departmentCosts = [
  { name: 'Projects', people: 14, net: 9_10_372_00n },
  { name: 'Design', people: 6, net: 4_28_150_50n },
  { name: 'Finance', people: 3, net: 2_05_600_00n },
];
export const departmentTotal = {
  people: departmentCosts.reduce((sum, row) => sum + row.people, 0),
  net: departmentCosts.reduce((sum, row) => sum + row.net, 0n),
};
