/*
 * The invented people the story adds to the demo organisation (the ten of the core seed stay exactly
 * as they are). Every name carries the `Demo-` surname prefix so every screen visibly shows invented
 * data. Birthdays and joining days are spread over the year so the celebrations page usually has
 * someone. Phone numbers use the +91 90000 2xxxx block (no real subscriber); identifiers are built from
 * patterns that pass the format checks and belong to no one (see `identifiersOf`).
 *
 * `reportsTo` is a seat code of the core seed (`POS-0011`) or the key of a seat made here.
 * `ref` is the plan reference written as the reason of the seat's change request: it is how a second
 * run finds the seat again (codes are issued by the organisation's sequence).
 */

export interface CastMember {
  key: string;
  ref: string;
  name: string;
  gender: 'female' | 'male';
  dob: string;
  /**
   * The birthday the first version of the story gave (birthdays were spread later so the next two
   * weeks always hold one): a person still carrying it is moved to \`dob\`; any other value stays.
   */
  dobWas?: string;
  /** First day; `this-month` = the first working day of the story's month (fixed once the person exists). */
  joined: string;
  /** Joined on probation, not yet confirmed (the others are confirmed six months after joining). */
  onProbation?: boolean;
  /**
   * On a fixed-term contract (the exits chapter raises its end, at the end of the month after the
   * story's today, for approval).
   */
  fixedTerm?: boolean;
  /**
   * No bank account recorded yet: the current draft run's checks flag them (on purpose, so the checks
   * can be shown); the story records it before a run that is computed.
   */
  bankLater?: boolean;
  seat: {
    title: string;
    designation: 'HEAD' | 'MGR' | 'SR-ENG' | 'ENG' | 'EXEC' | 'ANALYST';
    dept: string;
    grade: string;
    entity: 'DHE' | 'DHP';
    location: string;
    reportsTo: string;
    head?: boolean;
    costCentre: 'CC-100' | 'CC-200' | 'CC-300';
  };
  /** Where in the band the annual pay sits (0 = minimum, 1 = maximum). */
  bandAt: number;
  /** A login of a role that has no demo sign-in yet. */
  login?: { key: string; role: string };
}

export const CAST: CastMember[] = [
  // Human resources (DHE, Pune)
  {
    key: 'pooja',
    ref: 'GP-01',
    name: 'Pooja Demo-Nair',
    gender: 'female',
    dob: '1995-06-07',
    dobWas: '1995-01-17',
    joined: '2024-09-02',
    seat: {
      title: 'HR Associate',
      designation: 'EXEC',
      dept: 'HR',
      grade: 'L7',
      entity: 'DHE',
      location: 'PUN-HO',
      reportsTo: 'POS-0002',
      costCentre: 'CC-100',
    },
    bandAt: 0.4,
  },
  // Finance (DHE, Pune)
  {
    key: 'rajesh',
    ref: 'GP-02',
    name: 'Rajesh Demo-Gupta',
    gender: 'male',
    dob: '1984-04-29',
    dobWas: '1984-02-08',
    joined: '2024-08-22',
    seat: {
      title: 'Accounts Manager',
      designation: 'MGR',
      dept: 'FIN',
      grade: 'L3',
      entity: 'DHE',
      location: 'PUN-HO',
      reportsTo: 'POS-0008',
      costCentre: 'CC-100',
    },
    bandAt: 0.5,
  },
  {
    key: 'sneha',
    ref: 'GP-03',
    name: 'Sneha Demo-Kulkarni',
    gender: 'female',
    dob: '1996-03-23',
    joined: '2025-01-29',
    seat: {
      title: 'Accounts Executive',
      designation: 'EXEC',
      dept: 'FIN',
      grade: 'L6',
      entity: 'DHE',
      location: 'PUN-HO',
      reportsTo: 'rajesh',
      costCentre: 'CC-100',
    },
    bandAt: 0.35,
  },
  {
    key: 'arjun',
    ref: 'GP-04',
    name: 'Arjun Demo-Desai',
    gender: 'male',
    dob: '1993-04-04',
    joined: '2024-11-18',
    seat: {
      title: 'Payroll Executive',
      designation: 'EXEC',
      dept: 'FIN',
      grade: 'L6',
      entity: 'DHE',
      location: 'PUN-HO',
      reportsTo: 'POS-0009',
      costCentre: 'CC-100',
    },
    bandAt: 0.45,
    // A second payroll person: a run and a settlement need a preparer and a different checker.
    login: { key: 'payrollexec', role: 'payroll' },
  },
  {
    key: 'nandini',
    ref: 'GP-05',
    name: 'Nandini Demo-Shah',
    gender: 'female',
    dob: '1988-05-14',
    joined: '2024-06-24',
    seat: {
      title: 'Compliance Officer',
      designation: 'MGR',
      dept: 'LEGAL',
      grade: 'L4',
      entity: 'DHE',
      location: 'PUN-HO',
      reportsTo: 'POS-0008',
      head: true,
      costCentre: 'CC-100',
    },
    bandAt: 0.5,
  },
  // Engineering and design (DHE, Pune)
  {
    key: 'divya',
    ref: 'GP-06',
    name: 'Divya Demo-Pillai',
    gender: 'female',
    dob: '1992-06-16',
    dobWas: '1992-06-26',
    joined: '2024-05-20',
    seat: {
      title: 'Electrical Design Engineer',
      designation: 'SR-ENG',
      dept: 'ENG',
      grade: 'L5',
      entity: 'DHE',
      location: 'PUN-HO',
      reportsTo: 'POS-0004',
      costCentre: 'CC-200',
    },
    bandAt: 0.55,
  },
  {
    key: 'aditya',
    ref: 'GP-07',
    name: 'Aditya Demo-Kumar',
    gender: 'male',
    dob: '1990-07-07',
    joined: '2025-03-17',
    seat: {
      title: 'Structural Engineer',
      designation: 'SR-ENG',
      dept: 'ENG',
      grade: 'L5',
      entity: 'DHE',
      location: 'PUN-HO',
      reportsTo: 'POS-0004',
      costCentre: 'CC-200',
    },
    bandAt: 0.4,
  },
  {
    key: 'manoj',
    ref: 'GP-08',
    name: 'Manoj Demo-Yadav',
    gender: 'male',
    dob: '1997-08-19',
    joined: '2025-09-22',
    seat: {
      title: 'CAD Engineer',
      designation: 'ENG',
      dept: 'ENG',
      grade: 'L7',
      entity: 'DHE',
      location: 'PUN-HO',
      reportsTo: 'POS-0005',
      costCentre: 'CC-200',
    },
    bandAt: 0.3,
  },
  // Information technology (DHE, Pune)
  {
    key: 'suresh',
    ref: 'GP-09',
    name: 'Suresh Demo-Reddy',
    gender: 'male',
    dob: '1986-09-01',
    joined: '2024-10-22',
    seat: {
      title: 'IT Manager',
      designation: 'MGR',
      dept: 'IT',
      grade: 'L3',
      entity: 'DHE',
      location: 'PUN-HO',
      reportsTo: 'POS-0001',
      costCentre: 'CC-100',
    },
    bandAt: 0.45,
  },
  {
    key: 'kiran',
    ref: 'GP-10',
    name: 'Kiran Demo-Shetty',
    gender: 'male',
    dob: '1998-10-12',
    joined: '2024-12-31',
    seat: {
      title: 'IT Support Engineer',
      designation: 'ENG',
      dept: 'IT',
      grade: 'L7',
      entity: 'DHE',
      location: 'PUN-HO',
      reportsTo: 'suresh',
      costCentre: 'CC-100',
    },
    bandAt: 0.5,
    login: { key: 'itsupport', role: 'it_support' },
  },
  // Administration and facilities (DHE, Pune)
  {
    key: 'pallavi',
    ref: 'GP-11',
    name: 'Pallavi Demo-Joshi',
    gender: 'female',
    dob: '1989-11-19',
    dobWas: '1989-11-28',
    joined: '2024-08-12',
    seat: {
      title: 'Administration Manager',
      designation: 'MGR',
      dept: 'ADMIN',
      grade: 'L4',
      entity: 'DHE',
      location: 'PUN-HO',
      reportsTo: 'POS-0001',
      head: true,
      costCentre: 'CC-100',
    },
    bandAt: 0.4,
    login: { key: 'officeadmin', role: 'office_admin' },
  },
  {
    key: 'ganesh',
    ref: 'GP-12',
    name: 'Ganesh Demo-More',
    gender: 'male',
    dob: '1994-12-09',
    joined: '2024-12-02',
    seat: {
      title: 'Office Assistant',
      designation: 'EXEC',
      dept: 'ADMIN',
      grade: 'L9',
      entity: 'DHE',
      location: 'PUN-HO',
      reportsTo: 'pallavi',
      costCentre: 'CC-100',
    },
    bandAt: 0.5,
  },
  // Rooftop site (DHE, Nashik)
  {
    key: 'vivek',
    ref: 'GP-13',
    name: 'Vivek Demo-Jadhav',
    gender: 'male',
    dob: '1995-01-29',
    joined: '2025-02-17',
    seat: {
      title: 'Site Engineer, Rooftop',
      designation: 'ENG',
      dept: 'SITE',
      grade: 'L6',
      entity: 'DHE',
      location: 'MH-SITE-01',
      reportsTo: 'POS-0011',
      costCentre: 'CC-300',
    },
    bandAt: 0.45,
  },
  // Projects (DHP, Ahmedabad and the sites)
  {
    key: 'harish',
    ref: 'GP-14',
    name: 'Harish Demo-Chauhan',
    gender: 'male',
    dob: '1985-02-20',
    joined: '2024-07-17',
    seat: {
      title: 'Project Manager, Rajasthan',
      designation: 'MGR',
      dept: 'PROJ',
      grade: 'L3',
      entity: 'DHP',
      location: 'RJ-SITE-01',
      reportsTo: 'POS-0011',
      costCentre: 'CC-300',
    },
    bandAt: 0.55,
  },
  {
    key: 'imran',
    ref: 'GP-15',
    name: 'Imran Demo-Qureshi',
    gender: 'male',
    dob: '1994-09-18',
    dobWas: '1994-03-11',
    joined: '2024-10-07',
    seat: {
      title: 'Site Engineer',
      designation: 'ENG',
      dept: 'SITE',
      grade: 'L6',
      entity: 'DHP',
      location: 'RJ-SITE-01',
      reportsTo: 'harish',
      costCentre: 'CC-300',
    },
    bandAt: 0.5,
  },
  {
    key: 'ramesh',
    ref: 'GP-16',
    name: 'Ramesh Demo-Meena',
    gender: 'male',
    dob: '1991-04-16',
    joined: '2024-12-16',
    seat: {
      title: 'Site Supervisor',
      designation: 'EXEC',
      dept: 'SITE',
      grade: 'L8',
      entity: 'DHP',
      location: 'RJ-SITE-01',
      reportsTo: 'harish',
      costCentre: 'CC-300',
    },
    bandAt: 0.4,
  },
  {
    key: 'kavya',
    ref: 'GP-17',
    name: 'Kavya Demo-Patel',
    gender: 'female',
    dob: '1997-01-03',
    dobWas: '1997-05-03',
    joined: '2025-03-06',
    seat: {
      title: 'Site Engineer',
      designation: 'ENG',
      dept: 'SITE',
      grade: 'L6',
      entity: 'DHP',
      location: 'GJ-SITE-01',
      reportsTo: 'POS-0011',
      costCentre: 'CC-300',
    },
    bandAt: 0.3,
  },
  {
    key: 'bharat',
    ref: 'GP-18',
    name: 'Bharat Demo-Vaghela',
    gender: 'male',
    dob: '1990-06-13',
    joined: '2024-06-03',
    seat: {
      title: 'Site Supervisor',
      designation: 'EXEC',
      dept: 'SITE',
      grade: 'L8',
      entity: 'DHP',
      location: 'GJ-SITE-01',
      reportsTo: 'POS-0011',
      costCentre: 'CC-300',
    },
    bandAt: 0.5,
  },
  {
    key: 'deepak',
    ref: 'GP-19',
    name: 'Deepak Demo-Rathod',
    gender: 'male',
    dob: '1987-09-29',
    dobWas: '1987-07-24',
    joined: '2024-05-06',
    seat: {
      title: 'HSE Officer',
      designation: 'EXEC',
      dept: 'HSE',
      grade: 'L5',
      entity: 'DHP',
      location: 'GJ-SITE-01',
      reportsTo: 'POS-0011',
      head: true,
      costCentre: 'CC-300',
    },
    bandAt: 0.45,
  },
  {
    key: 'anjali',
    ref: 'GP-20',
    name: 'Anjali Demo-Trivedi',
    gender: 'female',
    dob: '1989-02-05',
    dobWas: '1989-08-30',
    joined: '2024-11-04',
    seat: {
      title: 'Quality Manager',
      designation: 'MGR',
      dept: 'QA',
      grade: 'L4',
      entity: 'DHP',
      location: 'AMD-BR',
      reportsTo: 'POS-0011',
      head: true,
      costCentre: 'CC-300',
    },
    bandAt: 0.5,
  },
  // Procurement, operations and sales (DHP, Ahmedabad and the sites)
  {
    key: 'hetal',
    ref: 'GP-21',
    name: 'Hetal Demo-Mehta',
    gender: 'female',
    dob: '1996-09-18',
    joined: '2025-04-21',
    seat: {
      title: 'Purchase Executive',
      designation: 'EXEC',
      dept: 'PROC',
      grade: 'L6',
      entity: 'DHP',
      location: 'AMD-BR',
      reportsTo: 'POS-0010',
      costCentre: 'CC-300',
    },
    bandAt: 0.4,
  },
  {
    key: 'prakash',
    ref: 'GP-22',
    name: 'Prakash Demo-Solanki',
    gender: 'male',
    dob: '1983-08-01',
    dobWas: '1983-10-05',
    joined: '2024-07-08',
    seat: {
      title: 'O&M Manager',
      designation: 'MGR',
      dept: 'OM',
      grade: 'L3',
      entity: 'DHP',
      location: 'AMD-BR',
      reportsTo: 'POS-0001',
      head: true,
      costCentre: 'CC-300',
    },
    bandAt: 0.45,
  },
  {
    key: 'sunil',
    ref: 'GP-23',
    name: 'Sunil Demo-Bhati',
    gender: 'male',
    dob: '1999-11-14',
    joined: '2025-05-30',
    fixedTerm: true,
    seat: {
      title: 'O&M Technician',
      designation: 'EXEC',
      dept: 'OM',
      grade: 'L9',
      entity: 'DHP',
      location: 'RJ-SITE-01',
      reportsTo: 'prakash',
      costCentre: 'CC-300',
    },
    bandAt: 0.45,
  },
  {
    key: 'jignesh',
    ref: 'GP-24',
    name: 'Jignesh Demo-Parmar',
    gender: 'male',
    dob: '1998-12-21',
    joined: '2025-09-15',
    onProbation: true,
    seat: {
      title: 'O&M Technician',
      designation: 'EXEC',
      dept: 'OM',
      grade: 'L9',
      entity: 'DHP',
      location: 'GJ-SITE-01',
      reportsTo: 'prakash',
      costCentre: 'CC-300',
    },
    bandAt: 0.35,
  },
  {
    key: 'riya',
    ref: 'GP-25',
    name: 'Riya Demo-Agarwal',
    gender: 'female',
    dob: '1996-08-04',
    dobWas: '1996-01-08',
    joined: '2025-04-14',
    onProbation: true,
    seat: {
      title: 'Business Development Executive',
      designation: 'EXEC',
      dept: 'SALES',
      grade: 'L6',
      entity: 'DHP',
      location: 'AMD-BR',
      reportsTo: 'POS-0001',
      costCentre: 'CC-100',
    },
    bandAt: 0.4,
  },
  {
    key: 'tanvi',
    ref: 'GP-26',
    name: 'Tanvi Demo-Kale',
    gender: 'female',
    dob: '1999-03-07',
    joined: 'this-month',
    onProbation: true,
    bankLater: true,
    seat: {
      title: 'Quality Inspector',
      designation: 'EXEC',
      dept: 'QA',
      grade: 'L8',
      entity: 'DHP',
      location: 'AMD-BR',
      reportsTo: 'anjali',
      costCentre: 'CC-300',
    },
    bandAt: 0.4,
  },
];

/** The recent joiner whose bank account is still to be recorded (the draft run's checks show it). */
export const INCOMPLETE_KEY = 'tanvi';

/** The person who resigns and leaves in the second history month (the exits chapter). */
export const LEAVER_KEY = 'bharat';

/**
 * Everyone the story takes to their last working day: the leaver, and the two serving notice, whose
 * last days pass on later releases. Each one's final settlement is the story's to take forward before
 * the run of the month they leave in.
 */
export const LEAVER_KEYS: readonly string[] = [LEAVER_KEY, 'hetal', 'pooja'];

/** People of the core seed who are paid in the story: the compensation seed gave them pay. */
export const SEEDED_PAID_SEATS = [
  'POS-0002',
  'POS-0003',
  'POS-0004',
  'POS-0005',
  'POS-0007',
  'POS-0009',
] as const;

/**
 * Invented identifiers of a cast member (n = position in the cast, from 1). PAN: `ZZZP` + the surname
 * initial + `2` + three digits + a letter (format only; the PAN has no public check). UAN `1000000020nn`,
 * ESIC `00000020nn`
 * (n up to 999: the seeded people use 301 to 312), bank account `000556` + six digits on the invented IFSC of the entity.
 */
export function identifiersOf(member: CastMember, n: number) {
  const initial = member.name.split('Demo-')[1]!.charAt(0).toUpperCase();
  return {
    pan: `ZZZP${initial}2${String(n).padStart(3, '0')}${String.fromCharCode(65 + (n % 26))}`,
    uan: `100000002${String(n).padStart(3, '0')}`,
    esic: `0000002${String(n).padStart(3, '0')}`,
    bank: `000556${String(200000 + n * 7919).slice(-6)}`,
    ifsc: member.seat.entity === 'DHE' ? 'DEMO0001234' : 'DEMO0005678',
    phone: `+9190000${String(20000 + n).padStart(5, '0')}`,
  };
}
