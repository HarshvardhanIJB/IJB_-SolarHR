/**
 * Showcase payroll sample (November 2026). Static numbers for display only; real screens take
 * every figure from packages/payroll and packages/rules.
 */
const R = (rupees: number) => BigInt(Math.round(rupees * 100));

export const payrollRun = {
  period: '2026-11',
  employees: 37,
  gross: R(46_82_350),
  deductions: R(6_94_120),
  net: R(39_88_230),
  employerCost: R(51_24_870),
  previousNet: R(38_71_400),
  exceptions: 3,
};

export interface VarianceItem {
  id: string;
  name: string;
  title: string;
  /** Change in net pay vs last month, paise. */
  delta: bigint;
  reason: 'joiner' | 'increment' | 'arrears' | 'lop' | 'exit' | 'overtime' | 'bonus';
}

export const variance: VarianceItem[] = [
  { id: 'v1', name: 'Pooja Nair', title: 'Accounts Executive', delta: R(48_200), reason: 'joiner' },
  {
    id: 'v2',
    name: 'Priya Subramanian',
    title: 'Project Manager',
    delta: R(31_500),
    reason: 'increment',
  },
  { id: 'v3', name: 'Manav Gill', title: 'Site Engineer', delta: R(18_740), reason: 'overtime' },
  {
    id: 'v4',
    name: 'Yash Patil',
    title: 'Project Coordinator',
    delta: R(14_300),
    reason: 'arrears',
  },
  {
    id: 'v5',
    name: 'Sameer Bose',
    title: 'Performance Analyst',
    delta: R(-22_910),
    reason: 'exit',
  },
  { id: 'v6', name: 'Ritu Saxena', title: 'Safety Officer', delta: R(-6_120), reason: 'lop' },
  {
    id: 'v7',
    name: 'Dev Arora',
    title: 'Bid & Tender Executive',
    delta: R(12_000),
    reason: 'bonus',
  },
];

export const payslip = {
  employee: {
    name: 'Priya Subramanian',
    code: 'SR-0142',
    title: 'Project Manager',
    department: 'Projects & Execution',
    grade: 'L7',
    location: 'Pune HQ',
    pan: 'XXXXX1234X',
    bank: 'XXXX XXXX 4417',
    uan: 'XXXX XXXX 2291',
    joined: '2021-04-12',
  },
  period: 'November 2026',
  payDate: '2026-11-30',
  days: { paid: 30, lop: 0, inMonth: 30 },
  earnings: [
    { label: 'basic' as const, amount: R(87_500) },
    { label: 'hra' as const, amount: R(43_750) },
    { label: 'special' as const, amount: R(41_250) },
    { label: 'conveyance' as const, amount: R(3_200) },
    { label: 'siteAllowance' as const, amount: R(8_000) },
  ],
  deductions: [
    { label: 'pf' as const, amount: R(1_800) },
    { label: 'pt' as const, amount: R(200) },
    { label: 'tds' as const, amount: R(21_640) },
    { label: 'canteen' as const, amount: R(1_150) },
  ],
  ytdNet: R(11_24_660),
};
