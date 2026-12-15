// No imports: safe to use from browser code.

/** Display names of the starter roles; any other key is spelled out (never shown raw). */
const ROLE_NAMES: Record<string, string> = {
  admin: 'System administrator',
  hr_admin: 'HR admin',
  hr_executive: 'HR executive',
  hiring_manager: 'Manager',
  interviewer: 'Interviewer',
  payroll: 'Payroll',
  director: 'Director',
  employee: 'Employee',
  candidate: 'Candidate',
  it_support: 'IT support',
  office_admin: 'Office administration',
  former_employee: 'Former employee',
  staff: 'Staff',
};

export function roleDisplayName(key: string): string {
  const known = ROLE_NAMES[key];
  if (known) return known;
  const words = key.replace(/[_-]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : key;
}
