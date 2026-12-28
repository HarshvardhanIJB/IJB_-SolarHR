import { LAYOUT_FORMAT, type LayoutDefinition } from './pure/layout';
import { REGISTER_FORMAT, type RegisterTemplate } from './pure/register';

/*
 * Demo layouts and register formats. They are built from the commonly published structure of each
 * return and are NOT verified: until a consultant has confirmed each one against the current portal
 * specification (and, for registers, the state's rules), the screens say so and every file made from
 * them carries the same warning. A company replaces them by adding a new version of the layout.
 */

const rupees = (
  field: string,
  heading: string,
  rounding: 'refuse' | 'nearest' = 'refuse',
  total = true,
) => ({
  field,
  heading,
  type: 'amount' as const,
  required: true,
  unit: 'rupees' as const,
  rounding,
  total,
});
const paise = (field: string, heading: string) => ({
  field,
  heading,
  type: 'amount' as const,
  required: true,
  unit: 'paise' as const,
  decimals: 2,
  rounding: 'refuse' as const,
  total: true,
});
const text = (field: string, heading: string, maxLength: number, required = true) => ({
  field,
  heading,
  type: 'text' as const,
  required,
  maxLength,
  total: false,
});

export const DEMO_PF_ECR: LayoutDefinition = {
  format: LAYOUT_FORMAT,
  kind: 'pf_ecr',
  medium: 'text',
  extension: 'txt',
  delimiter: '#~#',
  lineEnding: 'CRLF',
  header: false,
  columns: [
    {
      field: 'uan',
      heading: 'UAN',
      type: 'digits',
      required: true,
      exactLength: 12,
      total: false,
    },
    text('member_name', 'Member name', 85),
    rupees('gross_wages', 'Gross wages', 'nearest'),
    rupees('epf_wages', 'EPF wages', 'nearest'),
    rupees('eps_wages', 'EPS wages', 'nearest'),
    rupees('edli_wages', 'EDLI wages', 'nearest'),
    rupees('epf_contribution', 'EPF contribution remitted'),
    rupees('eps_contribution', 'EPS contribution remitted'),
    rupees('epf_eps_diff', 'EPF and EPS difference remitted'),
    {
      field: 'ncp_days',
      heading: 'NCP days',
      type: 'integer',
      required: true,
      rounding: 'nearest',
      maxLength: 2,
      total: false,
    },
    rupees('refund_advances', 'Refund of advances'),
  ],
  source:
    'Demo structure: one line per member, eleven fields separated by #~#, whole rupees, no header line (as commonly published for the ECR text file). Unverified: confirm against the current EPFO portal specification.',
};

export const DEMO_ESI_SHEET: LayoutDefinition = {
  format: LAYOUT_FORMAT,
  kind: 'esi_sheet',
  medium: 'xlsx',
  lineEnding: 'LF',
  extension: 'xlsx',
  header: true,
  sheetName: 'Monthly contribution',
  summary: [
    { key: 'members', heading: 'Insured persons' },
    { key: 'total_wages', heading: 'Total monthly wages' },
    { key: 'employee_contribution', heading: 'Employee contribution' },
    { key: 'employer_contribution', heading: 'Employer contribution' },
    { key: 'total_contribution', heading: 'Total contribution' },
  ],
  columns: [
    {
      field: 'ip_number',
      heading: 'IP Number',
      type: 'digits',
      required: true,
      exactLength: 10,
      total: false,
    },
    text('ip_name', 'IP Name', 100),
    {
      field: 'days_worked',
      heading: 'No of Days for which wages paid/payable during the month',
      type: 'integer',
      required: true,
      rounding: 'nearest',
      maxLength: 2,
      total: false,
    },
    rupees('total_wages', 'Total Monthly Wages', 'nearest'),
    {
      field: 'reason_code',
      heading: 'Reason Code for Zero workings days(numeric only; provide 0 for no reason)',
      type: 'digits',
      required: true,
      maxLength: 2,
      total: false,
    },
    {
      field: 'last_working_day',
      heading: 'Last Working Day',
      type: 'date',
      required: false,
      dateFormat: 'DD/MM/YYYY',
      total: false,
    },
  ],
  source:
    'Demo structure: six columns of the monthly contribution upload sheet with a control sheet of counts and totals. Unverified: confirm against the current ESIC portal specification.',
};

const stateStatement = (kind: 'pt_statement' | 'lwf_statement'): LayoutDefinition =>
  kind === 'pt_statement'
    ? {
        format: LAYOUT_FORMAT,
        kind,
        medium: 'xlsx',
        lineEnding: 'LF',
        extension: 'xlsx',
        header: true,
        sheetName: 'Professional tax',
        summary: [
          { key: 'members', heading: 'Employees' },
          { key: 'total_wages', heading: 'Total gross wages' },
          { key: 'total_contribution', heading: 'Professional tax deducted' },
        ],
        columns: [
          text('employee_code', 'Employee code', 20, false),
          text('employee_name', 'Employee name', 100),
          paise('gross_wages', 'Gross wages'),
          paise('pt_amount', 'Professional tax'),
        ],
        source:
          'Demo statement (generic, not any state’s own form): employee, wages and tax deducted, with a control sheet. Unverified: replace with the state’s format.',
      }
    : {
        format: LAYOUT_FORMAT,
        kind,
        medium: 'xlsx',
        lineEnding: 'LF',
        extension: 'xlsx',
        header: true,
        sheetName: 'Labour welfare fund',
        summary: [
          { key: 'members', heading: 'Employees' },
          { key: 'employee_contribution', heading: 'Employee contribution' },
          { key: 'employer_contribution', heading: 'Employer contribution' },
          { key: 'total_contribution', heading: 'Total contribution' },
        ],
        columns: [
          text('employee_code', 'Employee code', 20, false),
          text('employee_name', 'Employee name', 100),
          paise('employee_contribution', 'Employee contribution'),
          paise('employer_contribution', 'Employer contribution'),
          paise('total_contribution', 'Total contribution'),
        ],
        source:
          'Demo statement (generic, not any state’s own form): employee and employer shares with a control sheet. Unverified: replace with the state’s format.',
      };

export const DEMO_PT_STATEMENT = stateStatement('pt_statement');
export const DEMO_LWF_STATEMENT = stateStatement('lwf_statement');

export interface DemoLayout {
  key: string;
  name: string;
  definition: LayoutDefinition;
}
export const DEMO_LAYOUTS: DemoLayout[] = [
  { key: 'pf_ecr_demo', name: 'PF ECR text file (demo)', definition: DEMO_PF_ECR },
  {
    key: 'esi_sheet_demo',
    name: 'ESI monthly contribution sheet (demo)',
    definition: DEMO_ESI_SHEET,
  },
  {
    key: 'pt_statement_demo',
    name: 'Professional tax statement (demo)',
    definition: DEMO_PT_STATEMENT,
  },
  {
    key: 'lwf_statement_demo',
    name: 'Labour welfare fund statement (demo)',
    definition: DEMO_LWF_STATEMENT,
  },
];

const source =
  'Demo format (generic, not any state’s own register). Unverified: confirm against the state’s rules and replace with its format as a data change.';

export const DEMO_REGISTERS: { key: string; name: string; template: RegisterTemplate }[] = [
  {
    key: 'wage_register_demo',
    name: 'Register of wages (demo)',
    template: {
      format: REGISTER_FORMAT,
      kind: 'wage',
      title: 'Register of Wages',
      orientation: 'landscape',
      columns: [
        { source: 'serial', heading: 'Sl' },
        { source: 'employee_code', heading: 'Code' },
        { source: 'name', heading: 'Name' },
        { source: 'days_payable', heading: 'Days paid' },
        { source: 'lop_days', heading: 'Loss of pay days' },
        { source: 'gross', heading: 'Gross wages' },
        { source: 'pf_employee', heading: 'Provident fund' },
        { source: 'esi_employee', heading: 'ESI' },
        { source: 'pt', heading: 'Professional tax' },
        { source: 'lwf', heading: 'Welfare fund' },
        { source: 'tds', heading: 'Income tax' },
        { source: 'other_deductions', heading: 'Other deductions' },
        { source: 'deductions', heading: 'Total deductions' },
        { source: 'net', heading: 'Net wages' },
      ],
      totals: [
        'gross',
        'pf_employee',
        'esi_employee',
        'pt',
        'lwf',
        'tds',
        'other_deductions',
        'deductions',
        'net',
      ],
      source,
    },
  },
  {
    key: 'attendance_register_demo',
    name: 'Muster roll (demo)',
    template: {
      format: REGISTER_FORMAT,
      kind: 'attendance',
      title: 'Attendance Register (Muster Roll)',
      orientation: 'landscape',
      columns: [
        { source: 'serial', heading: 'Sl' },
        { source: 'employee_code', heading: 'Code' },
        { source: 'name', heading: 'Name' },
        { source: 'days', heading: 'Days' },
        { source: 'present', heading: 'Present' },
        { source: 'absent', heading: 'Absent' },
        { source: 'leave', heading: 'Leave' },
        { source: 'holiday', heading: 'Holidays' },
        { source: 'weekly_off', heading: 'Weekly off' },
      ],
      totals: ['present', 'absent', 'leave', 'holiday', 'weekly_off'],
      source,
    },
  },
  {
    key: 'overtime_register_demo',
    name: 'Register of overtime (demo)',
    template: {
      format: REGISTER_FORMAT,
      kind: 'overtime',
      title: 'Register of Overtime',
      subtitle: 'State form to confirm',
      orientation: 'landscape',
      columns: [
        { source: 'serial', heading: 'Sl' },
        { source: 'employee_code', heading: 'Code' },
        { source: 'name', heading: 'Name' },
        { source: 'date', heading: 'Date' },
        { source: 'normal_hours', heading: 'Normal hours' },
        { source: 'overtime_hours', heading: 'Overtime hours' },
        { source: 'statutory_hours', heading: 'Statutory hours' },
        { source: 'basis', heading: 'Basis' },
        { source: 'paid_as', heading: 'Paid as' },
        { source: 'rate', heading: 'Rate an hour' },
        { source: 'amount', heading: 'Overtime earnings' },
        { source: 'holiday_amount', heading: 'Holiday pay, weekly offs' },
        { source: 'statutory_amount', heading: 'Statutory rule would give' },
        { source: 'difference', heading: 'Difference' },
        { source: 'approved_by', heading: 'Approved by' },
        { source: 'consent', heading: 'Consented on' },
        { source: 'rest_day', heading: 'Rest day' },
        { source: 'verified_by', heading: 'Verified by' },
      ],
      totals: ['overtime_hours', 'statutory_hours', 'amount', 'statutory_amount', 'difference'],
      source,
    },
  },
  {
    key: 'deductions_register_demo',
    name: 'Register of deductions and advances (demo)',
    template: {
      format: REGISTER_FORMAT,
      kind: 'deductions',
      title: 'Register of Deductions and Advances Recovered',
      orientation: 'portrait',
      columns: [
        { source: 'serial', heading: 'Sl' },
        { source: 'employee_code', heading: 'Code' },
        { source: 'name', heading: 'Name' },
        { source: 'nature', heading: 'Nature' },
        { source: 'description', heading: 'Particulars' },
        { source: 'amount', heading: 'Amount' },
      ],
      totals: ['amount'],
      source,
    },
  },
  {
    key: 'leave_register_demo',
    name: 'Leave register (demo)',
    template: {
      format: REGISTER_FORMAT,
      kind: 'leave',
      title: 'Leave Register',
      orientation: 'portrait',
      columns: [
        { source: 'serial', heading: 'Sl' },
        { source: 'employee_code', heading: 'Code' },
        { source: 'name', heading: 'Name' },
        { source: 'leave_type', heading: 'Leave type' },
        { source: 'opening', heading: 'Opening balance' },
        { source: 'accrued_year', heading: 'Earned this year' },
        { source: 'taken_year', heading: 'Taken this year' },
        { source: 'closing', heading: 'Closing balance' },
      ],
      totals: [],
      source,
    },
  },
];
