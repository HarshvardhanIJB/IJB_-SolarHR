/**
 * Showcase sample organisation. Shaped like the real one (51 positions, 14 departments,
 * grades C-Suite and L1–L9, 14 vacant) but every person is invented.
 */
export type Grade = 'C-Suite' | 'L1' | 'L2' | 'L3' | 'L4' | 'L5' | 'L6' | 'L7' | 'L8' | 'L9';
export type Tint = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export interface Department {
  id: string;
  name: string;
  tint: Tint;
}

export interface Position {
  id: string;
  departmentId: string;
  title: string;
  grade: Grade;
  reportsTo: string | null;
  holder: Person | null;
}

export interface Person {
  id: string;
  name: string;
  email: string;
  phone: string;
  location: string;
  joined: string;
  status: 'active' | 'probation' | 'notice';
}

export const departments: Department[] = [
  { id: 'lead', name: 'Leadership', tint: 1 },
  { id: 'fin', name: 'Finance & Accounts', tint: 2 },
  { id: 'hr', name: 'Human Resources', tint: 6 },
  { id: 'bd', name: 'Business Development', tint: 5 },
  { id: 'eng', name: 'Engineering & Design', tint: 3 },
  { id: 'proj', name: 'Projects & Execution', tint: 4 },
  { id: 'proc', name: 'Procurement & Supply Chain', tint: 8 },
  { id: 'qhse', name: 'Quality, Health & Safety', tint: 7 },
  { id: 'om', name: 'Operations & Maintenance', tint: 2 },
  { id: 'liaison', name: 'Liaison & Regulatory', tint: 5 },
  { id: 'legal', name: 'Legal & Compliance', tint: 1 },
  { id: 'it', name: 'IT & Digital', tint: 3 },
  { id: 'admin', name: 'Admin & Facilities', tint: 8 },
  { id: 'strat', name: 'Corporate Strategy', tint: 7 },
];

const locations = ['Pune HQ', 'Pune HQ', 'Jodhpur site', 'Bengaluru', 'Pune HQ', 'Anantapur site'];
let n = 0;
function p(name: string, status: Person['status'] = 'active', joined?: string): Person {
  n += 1;
  const [first = '', last = ''] = name.toLowerCase().split(' ');
  return {
    id: `e${String(n).padStart(3, '0')}`,
    name,
    email: `${first}.${last}@sunridge.example`,
    phone: `+91 98${String(10_000_000 + n * 7_391).slice(0, 8)}`,
    location: locations[n % locations.length] ?? 'Pune HQ',
    joined:
      joined ??
      `20${18 + (n % 8)}-${String((n % 12) + 1).padStart(2, '0')}-${String((n % 27) + 1).padStart(2, '0')}`,
    status,
  };
}

type Row = [
  id: string,
  dept: string,
  title: string,
  grade: Grade,
  reportsTo: string | null,
  holder: Person | null,
];

const rows: Row[] = [
  ['ceo', 'lead', 'Chief Executive Officer', 'C-Suite', null, p('Aarav Mehta')],
  ['coo', 'lead', 'Chief Operating Officer', 'C-Suite', 'ceo', p('Meera Raghavan')],
  ['ea', 'lead', 'Executive Assistant', 'L3', 'ceo', p('Kavya Iyer')],

  ['cfo', 'fin', 'Chief Financial Officer', 'C-Suite', 'ceo', p('Rohan Kulkarni')],
  ['fc', 'fin', 'Finance Controller', 'L8', 'cfo', p('Nisha Bhatt')],
  ['sacc', 'fin', 'Senior Accountant', 'L5', 'fc', p('Arjun Sethi')],
  ['acc1', 'fin', 'Accounts Executive', 'L3', 'sacc', p('Pooja Nair', 'probation', '2026-09-01')],
  ['acc2', 'fin', 'Accounts Executive', 'L3', 'sacc', null],

  ['hhr', 'hr', 'Head of Human Resources', 'L8', 'coo', p('Ishita Rao')],
  ['hrbp', 'hr', 'HR Business Partner', 'L6', 'hhr', p('Kabir Malhotra')],
  ['ta', 'hr', 'Talent Acquisition Lead', 'L5', 'hhr', null],
  ['pay', 'hr', 'Payroll Specialist', 'L4', 'hhr', p('Tanvi Deshpande')],

  ['vpbd', 'bd', 'VP, Business Development', 'L9', 'ceo', p('Vikram Choudhary')],
  ['kam', 'bd', 'Key Account Manager', 'L6', 'vpbd', p('Sana Qureshi')],
  ['bdm', 'bd', 'Business Development Manager', 'L6', 'vpbd', null],
  ['bid', 'bd', 'Bid & Tender Executive', 'L4', 'vpbd', p('Dev Arora')],

  ['cto', 'eng', 'Chief Technology Officer', 'C-Suite', 'ceo', p('Anil Krishnan')],
  ['heng', 'eng', 'Head of Engineering', 'L8', 'cto', p('Leela Menon')],
  ['sede', 'eng', 'Senior Electrical Design Engineer', 'L6', 'heng', p('Siddharth Joshi')],
  ['cse', 'eng', 'Civil & Structural Engineer', 'L5', 'heng', p('Farah Khan')],
  ['pvde', 'eng', 'PV Design Engineer', 'L4', 'sede', null],
  ['draft', 'eng', 'Draughtsperson', 'L2', 'cse', null],

  ['hproj', 'proj', 'Head of Projects', 'L9', 'coo', p('Rajat Verma')],
  ['pm1', 'proj', 'Project Manager', 'L7', 'hproj', p('Priya Subramanian')],
  ['pm2', 'proj', 'Project Manager', 'L7', 'hproj', null],
  ['se1', 'proj', 'Site Engineer', 'L4', 'pm1', p('Manav Gill')],
  ['se2', 'proj', 'Site Engineer', 'L4', 'pm2', null],
  ['plan', 'proj', 'Planning Engineer', 'L5', 'hproj', p('Neha Kapoor')],
  ['pc', 'proj', 'Project Coordinator', 'L3', 'pm1', p('Yash Patil', 'probation', '2026-08-18')],

  ['hproc', 'proc', 'Head of Procurement', 'L8', 'coo', p('Harish Reddy')],
  ['procm', 'proc', 'Procurement Manager', 'L6', 'hproc', p('Divya Sharma')],
  ['buyer', 'proc', 'Buyer', 'L4', 'procm', null],
  ['log', 'proc', 'Logistics Coordinator', 'L3', 'procm', p('Imran Sheikh')],

  ['qhsem', 'qhse', 'QHSE Manager', 'L7', 'coo', p('Gaurav Pandey')],
  ['so', 'qhse', 'Safety Officer', 'L4', 'qhsem', p('Ritu Saxena')],
  ['qi', 'qhse', 'Quality Inspector', 'L3', 'qhsem', null],

  ['omm', 'om', 'O&M Manager', 'L7', 'coo', p('Karthik Rajan')],
  ['scada', 'om', 'SCADA Engineer', 'L5', 'omm', null],
  ['omt', 'om', 'O&M Technician Lead', 'L4', 'omm', p('Aditi Mishra')],
  ['perf', 'om', 'Performance Analyst', 'L4', 'omm', p('Sameer Bose', 'notice')],

  ['liam', 'liaison', 'Liaison Manager', 'L6', 'coo', p('Lakshmi Pillai')],
  ['reg', 'liaison', 'Regulatory Executive', 'L3', 'liam', null],

  ['lc', 'legal', 'Legal Counsel', 'L7', 'cfo', p('Anjali Dutta')],
  ['co', 'legal', 'Compliance Officer', 'L5', 'lc', null],

  ['itm', 'it', 'IT Manager', 'L6', 'cto', p('Varun Bhatia')],
  ['sysad', 'it', 'Systems Administrator', 'L4', 'itm', p('Zoya Ahmed')],
  ['da', 'it', 'Data Analyst', 'L4', 'itm', null],

  ['adm', 'admin', 'Admin Manager', 'L5', 'coo', p('Prakash Yadav')],
  ['fac', 'admin', 'Facilities Executive', 'L2', 'adm', p('Sunita Rawat')],

  ['strl', 'strat', 'Strategy Lead', 'L8', 'ceo', null],
  ['ba', 'strat', 'Business Analyst', 'L5', 'strl', p('Omkar Jain')],
];

export const positions: Position[] = rows.map(
  ([id, departmentId, title, grade, reportsTo, holder]) => ({
    id,
    departmentId,
    title,
    grade,
    reportsTo,
    holder,
  }),
);

export const people = positions.filter((x) => x.holder).map((x) => ({ ...x.holder!, position: x }));
export type PersonWithPosition = (typeof people)[number];

export const vacancies = positions.filter((x) => !x.holder);

export function departmentOf(id: string): Department {
  return departments.find((d) => d.id === id) ?? departments[0]!;
}

export const grades: Grade[] = ['C-Suite', 'L9', 'L8', 'L7', 'L6', 'L5', 'L4', 'L3', 'L2', 'L1'];

/** Fixed "today" so the showcase and its screenshots are stable. */
export const TODAY = '2026-11-19';
