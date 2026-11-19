import ExcelJS from 'exceljs';

/*
 * An invented workbook with the same shape and quirks as the company's hierarchy workbook:
 * merged title rows, a header row (with its typo), a blank row, the department written once per
 * group, blank spacer rows, hyperlink e-mail cells, phone numbers as numbers or text, vacant seats
 * with no name, and the legal entity only as free text in "Remark". Every person, number and
 * mailbox here is made up. Used by tests, screenshots and the browser test.
 */

type Seat = {
  dept?: string;
  name?: string;
  grade: string;
  designation: string;
  phone?: string | number;
  mail?: string;
  remark?: string;
  spacerBefore?: boolean;
};

export const FIXTURE_HEADERS = [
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
] as const;

const seats: Seat[] = [
  {
    dept: 'Board',
    name: 'Aarav Demo-Khanna',
    grade: 'C Suite',
    designation: 'Chief Executive Officer',
    phone: '90000 01001',
    mail: 'aarav@demo.solarhr.test',
    remark: 'Alpha',
  },
  { grade: 'C Suite', designation: 'Chief Operating Officer' },
  {
    dept: 'Finance',
    spacerBefore: true,
    name: 'Bhavna Demo-Nair',
    grade: 'L1',
    designation: 'Head - Finance',
    phone: 9000001003,
    mail: 'bhavna@demo.solarhr.test',
    remark: 'Alpha',
  },
  {
    name: 'Chirag Demo-Shah',
    grade: 'L4',
    designation: 'Accounts Manager',
    phone: '90000 01004',
    mail: 'accounts@demo.solarhr.test',
    remark: 'Alpha',
  },
  {
    name: 'Dipti Demo-Menon',
    grade: 'L6',
    designation: 'Accounts Executive',
    phone: '+91 9000001005',
    mail: 'accounts@demo.solarhr.test',
    remark: 'Alpha',
  },
  {
    dept: 'HR',
    spacerBefore: true,
    name: 'Esha Demo-Rao',
    grade: 'L2',
    designation: 'HR Manager',
    phone: 9000001006,
    mail: 'esha@demo.solarhr.test',
    remark: 'Beta',
  },
  {
    name: 'Farid Demo-Khan',
    grade: 'L5',
    designation: 'Finance Executive',
    phone: '90000 01007',
    mail: 'farid@demo.solarhr.test',
    remark: 'Beta',
  },
  {
    name: 'Gauri Demo-Iyer',
    grade: 'L6',
    designation: 'HR Coordinator',
    phone: '90000 0100',
    mail: 'gauri@demo.solarhr.test',
  },
  {
    dept: 'Design',
    spacerBefore: true,
    name: 'Hemant Demo-Joshi',
    grade: 'L3',
    designation: 'Design Head',
    phone: 9000001009,
    mail: 'hemant@demo.solarhr.test',
    remark: 'Beta',
  },
  {
    name: 'Ishaan Demo-Patil',
    grade: 'L5',
    designation: 'Design Engineer',
    phone: '90000 01010',
    mail: 'ishaan@demo.solarhr.test',
    remark: 'Beta',
  },
  { grade: 'L6', designation: 'Design Engineer', remark: 'Beta' },
  {
    name: 'Jyoti Demo-Rane',
    grade: 'L10',
    designation: 'Junior Design Engineer',
    phone: 9000001012,
    mail: 'jyoti@demo.solarhr.test',
    remark: 'Beta',
  },
  {
    name: 'Ishaan  demo-patil',
    grade: 'L7',
    designation: 'Design Trainee',
    phone: '90000 01013',
    mail: 'ishaan.t@demo.solarhr.test',
    remark: 'Beta',
  },
  {
    dept: 'Quality',
    spacerBefore: true,
    name: 'Kiran Demo-Naik',
    grade: 'L3',
    designation: 'Quality Head',
    phone: 9000001014,
    mail: 'kiran@demo.solarhr.test',
    remark: 'Alpha',
  },
  { grade: 'L6', designation: 'Quality Engineer', remark: 'Alpha' },
  {
    dept: 'Coordinator',
    spacerBefore: true,
    name: 'Leena Demo-Bhat',
    grade: 'L6',
    designation: 'Procurement Coordinator',
    phone: '90000 01016',
    mail: 'leena@demo.solarhr.test',
    remark: 'Beta',
  },
  {
    dept: 'Store & Logistic',
    spacerBefore: true,
    name: 'Manoj Demo-Pillai',
    grade: 'L4',
    designation: 'Store Manager',
    phone: 9000001017,
    mail: 'manoj@demo.solarhr.test',
    remark: 'Beta',
  },
];

/** What the fixture contains, for assertions. */
export const FIXTURE = {
  seats: seats.length,
  vacant: seats.filter((seat) => !seat.name).length,
  filled: seats.filter((seat) => seat.name).length,
  departments: ['Board', 'Finance', 'HR', 'Design', 'Quality', 'Coordinator', 'Store & Logistic'],
  remarks: ['Alpha', 'Beta'],
} as const;

/** The fixture as an .xlsx file. */
export async function buildFixtureWorkbook(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Organizational Hierarchy');
  sheet.mergeCells('A1:K1');
  sheet.getCell('A1').value = 'Demo Helios Group (invented sample)';
  sheet.mergeCells('A2:K2');
  sheet.getCell('A2').value = 'Organisational hierarchy, invented people for tests only';
  sheet.getRow(3).values = [...FIXTURE_HEADERS];
  sheet.getRow(3).font = { bold: true };
  let row = 5; // row 4 stays blank, like the real file
  seats.forEach((seat, index) => {
    if (seat.spacerBefore) row += 1;
    const target = sheet.getRow(row);
    target.getCell(1).value = index + 1;
    if (seat.dept) target.getCell(2).value = seat.dept;
    if (seat.name) target.getCell(3).value = seat.name;
    target.getCell(4).value = seat.grade;
    target.getCell(5).value = seat.designation;
    if (seat.phone !== undefined) target.getCell(6).value = seat.phone;
    if (seat.mail) target.getCell(7).value = { text: seat.mail, hyperlink: `mailto:${seat.mail}` };
    if (seat.name) {
      target.getCell(8).value = `${3 + (index % 9)} years`;
      target.getCell(9).value = `${5 + (index % 15)} years`;
    }
    if (seat.remark) target.getCell(11).value = seat.remark;
    row += 1;
  });
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
