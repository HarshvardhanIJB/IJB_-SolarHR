import { and, eq, inArray, sql } from '@solarhr/db/orm';
import {
  employmentDetails,
  employments,
  emergencyContacts,
  people,
  personAddresses,
  personBankAccounts,
  personDetails,
  personIdentifiers,
} from '@solarhr/db';
import {
  blindIndexOf,
  getFieldCipher,
  isValidSensitive,
  normalizeSensitive,
  revealPermission,
  type ScopedSession,
} from '@solarhr/core';
import {
  defineImportSpec,
  type CellValue,
  type ImportContext,
  type ParsedRow,
  type RowIssue,
} from '@solarhr/core/excel';
import { normalizeIndianMobile } from '@solarhr/module-org';
import { latestEmploymentId, updateEmploymentDetails } from './employment';
import { peoplePermissions as p, PERSON_AUDIT } from './permissions';
import { saveListRow, setAddress, updateDetails } from './profile';
import { accessTo, personCondition, today } from './scope';
import {
  identifierKinds,
  proposeBankAccount,
  proposeIdentifier,
  type IdentifierKind,
} from './sealed';
import { IFSC, PINCODE } from './validation';

/*
 * Bulk import and update from Excel (PPL-09) on the WP-04 kit. Two specs:
 *
 *   people.employees   master data of people already on record: job facts, personal details,
 *                      current address, one emergency contact. Matched by employee code or work
 *                      email; a person who is not found (or is outside the importer's scope) is a
 *                      row error. Writes go through the same services as the forms.
 *   people.statutory   Aadhaar, PAN, UAN, ESIC and bank details. Every value becomes a pending
 *                      request exactly like a form entry (the importer is the maker and cannot
 *                      approve it); a value equal to the one in force is "unchanged".
 *
 * Both run all-or-nothing through the kit (dry run, row errors, annotated file, idempotent on the
 * file hash). Sensitive columns are exported masked, and unmasked only to a user who may reveal
 * that kind, with an audit row per person revealed.
 */

const text = (value: CellValue): string => (typeof value === 'string' ? value.trim() : '');
const bool = (value: CellValue) => typeof value === 'string' && value.length > 0;

/** Persons the actor may change with `permission`, keyed by employee code and by work email. */
async function loadPeopleMaps(ctx: ImportContext, permission: string) {
  const { s } = ctx;
  const condition = await personCondition(s, permission);
  const result = await s.tx.execute<{ id: string; code: string | null; email: string | null }>(sql`
    select people.id, ed.employee_code as code, lower(people.work_email) as email
      from people
      left join lateral (
        select * from employments x where x.person_id = people.id order by x.start_date desc limit 1
      ) e on true
      left join employment_details ed on ed.employment_id = e.id
     where ${condition}`);
  const byCode = new Map<string, string>();
  const byEmail = new Map<string, string>();
  for (const row of result.rows) {
    if (row.code) byCode.set(row.code.toUpperCase(), row.id);
    if (row.email) byEmail.set(row.email, row.id);
  }
  return { byCode, byEmail };
}

const lookupColumns = (permission: string) =>
  [
    {
      key: 'employeeCode',
      header: 'Employee code',
      type: 'text' as const,
      note: 'The employee code of a person already on record. Give this or the work email.',
      example: 'EXAMPLE0001',
      maxLength: 40,
      lookup: {
        name: 'employee codes',
        allowUnresolved: true,
        load: async (ctx: ImportContext) => (await loadPeopleMaps(ctx, permission)).byCode,
      },
    },
    {
      key: 'workEmail',
      header: 'Work email',
      type: 'text' as const,
      note: 'The work email of a person already on record. Give this or the employee code.',
      example: 'person@example.test',
      maxLength: 200,
      allowFormulaChars: false,
      lookup: {
        name: 'work emails',
        allowUnresolved: true,
        load: async (ctx: ImportContext) => (await loadPeopleMaps(ctx, permission)).byEmail,
      },
    },
  ] as const;

/** Resolves the person of each row, with row errors for none, unknown or conflicting references. */
function resolvePeople(rows: ParsedRow[], issues: RowIssue[]): Map<number, string> {
  const resolved = new Map<number, string>();
  const error = (row: ParsedRow, column: string, message: string) =>
    issues.push({
      severity: 'error',
      row: row.rowNumber,
      column,
      code: 'excel.row.custom',
      message,
    });
  const seen = new Map<string, number>();
  for (const row of rows) {
    const byCode = row.refs.employeeCode;
    const byEmail = row.refs.workEmail;
    const gaveCode = text(row.values.employeeCode) !== '';
    const gaveEmail = text(row.values.workEmail) !== '';
    if (!gaveCode && !gaveEmail) {
      error(row, 'employeeCode', 'Give the employee code or the work email of the person.');
      continue;
    }
    if (gaveCode && !byCode) {
      error(row, 'employeeCode', 'No person with this employee code in your scope.');
      continue;
    }
    if (!gaveCode && gaveEmail && !byEmail) {
      error(row, 'workEmail', 'No person with this work email in your scope.');
      continue;
    }
    if (byCode && byEmail && byCode !== byEmail) {
      error(row, 'workEmail', 'The employee code and the work email belong to different people.');
      continue;
    }
    const id = (byCode ?? byEmail)!;
    const first = seen.get(id);
    if (first !== undefined) {
      error(row, 'employeeCode', `This person is already in row ${first}.`);
      continue;
    }
    seen.set(id, row.rowNumber);
    resolved.set(row.rowNumber, id);
  }
  return resolved;
}

// ---------------------------------------------------------------------------------------------
// people.employees

export interface EmployeeImportSummary {
  updated: number;
  unchanged: number;
}

const GENDERS = ['female', 'male', 'other', 'undisclosed'] as const;
const MARITAL = ['single', 'married', 'divorced', 'widowed', 'undisclosed'] as const;
const BLOOD = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] as const;
const TYPES = ['permanent', 'fixed_term', 'probation', 'intern', 'consultant'] as const;

const phoneCheck = (value: CellValue) =>
  typeof value === 'string' && !normalizeIndianMobile(value)
    ? 'Enter an Indian mobile number such as 98765 43210.'
    : undefined;

export const employeeImportSpec = defineImportSpec<EmployeeImportSummary>({
  key: 'people.employees',
  version: 1,
  title: 'Employee master data',
  sheetName: 'Employees',
  permissions: {
    import: p['people.import.manage'],
    export: p['people.export.read'],
  },
  columns: [
    ...lookupColumns(p['people.profile.manage']),
    {
      key: 'dateOfJoining',
      header: 'Date of joining',
      type: 'date',
      note: 'YYYY-MM-DD.',
      example: '2024-04-01',
    },
    {
      key: 'employmentType',
      header: 'Employment type',
      type: 'choice',
      allowed: TYPES,
      example: 'permanent',
    },
    { key: 'confirmationDate', header: 'Confirmation date', type: 'date', example: '2024-10-01' },
    { key: 'exitDate', header: 'Exit date', type: 'date', example: '' },
    { key: 'exitReason', header: 'Exit reason', type: 'text', example: '', maxLength: 200 },
    { key: 'dateOfBirth', header: 'Date of birth', type: 'date', example: '1990-01-31' },
    { key: 'gender', header: 'Gender', type: 'choice', allowed: GENDERS, example: 'female' },
    {
      key: 'maritalStatus',
      header: 'Marital status',
      type: 'choice',
      allowed: MARITAL,
      example: 'single',
    },
    { key: 'bloodGroup', header: 'Blood group', type: 'choice', allowed: BLOOD, example: 'O+' },
    {
      key: 'personalEmail',
      header: 'Personal email',
      type: 'text',
      example: 'me@example.test',
      maxLength: 200,
    },
    {
      key: 'phone',
      header: 'Mobile',
      type: 'text',
      example: '98765 43210',
      maxLength: 20,
      allowFormulaChars: true,
      validate: phoneCheck,
    },
    {
      key: 'addressLine1',
      header: 'Current address line 1',
      type: 'text',
      example: '1 Example Road',
      maxLength: 160,
    },
    {
      key: 'addressLine2',
      header: 'Current address line 2',
      type: 'text',
      example: '',
      maxLength: 160,
    },
    { key: 'city', header: 'City', type: 'text', example: 'Pune', maxLength: 80 },
    {
      key: 'stateCode',
      header: 'State code',
      type: 'text',
      note: 'Two letters, e.g. MH.',
      example: 'MH',
      maxLength: 2,
    },
    {
      key: 'pincode',
      header: 'Pincode',
      type: 'text',
      example: '411001',
      maxLength: 6,
      validate: (value) =>
        typeof value === 'string' && !PINCODE.test(value) ? 'A pincode has six digits.' : undefined,
    },
    {
      key: 'emergencyName',
      header: 'Emergency contact name',
      type: 'text',
      example: 'Example Contact',
      maxLength: 120,
    },
    {
      key: 'emergencyRelation',
      header: 'Emergency contact relation',
      type: 'text',
      example: 'Spouse',
      maxLength: 40,
    },
    {
      key: 'emergencyPhone',
      header: 'Emergency contact mobile',
      type: 'text',
      example: '98765 00000',
      maxLength: 20,
      allowFormulaChars: true,
      validate: phoneCheck,
    },
  ],

  async fileRules(rows) {
    const issues: RowIssue[] = [];
    resolvePeople(rows, issues);
    const error = (row: ParsedRow, column: string, message: string) =>
      issues.push({
        severity: 'error',
        row: row.rowNumber,
        column,
        code: 'excel.row.custom',
        message,
      });
    for (const row of rows) {
      const v = row.values;
      const address = ['addressLine1', 'city', 'stateCode', 'pincode'].map(
        (k) => text(v[k]) !== '',
      );
      if (address.some(Boolean) && !address.every(Boolean)) {
        error(
          row,
          'addressLine1',
          'An address needs line 1, city, state code and pincode together.',
        );
      }
      const contact = ['emergencyName', 'emergencyRelation', 'emergencyPhone'].map(
        (k) => text(v[k]) !== '',
      );
      if (contact.some(Boolean) && !contact.every(Boolean)) {
        error(
          row,
          'emergencyName',
          'An emergency contact needs name, relation and mobile together.',
        );
      }
      if (text(v.exitDate) && text(v.dateOfJoining) && text(v.exitDate) < text(v.dateOfJoining)) {
        error(row, 'exitDate', 'The exit date is before the date of joining.');
      }
    }
    return issues;
  },

  async commit({ s, now }, rows): Promise<EmployeeImportSummary> {
    const issues: RowIssue[] = [];
    const ids = resolvePeople(rows, issues);
    const summary: EmployeeImportSummary = { updated: 0, unchanged: 0 };
    const asOf = await today(s.tx, s.actor.orgId);
    void now;
    for (const row of rows) {
      const personId = ids.get(row.rowNumber)!;
      const v = row.values;
      let changed = false;
      const details: Record<string, unknown> = {};
      for (const key of [
        'dateOfBirth',
        'gender',
        'maritalStatus',
        'bloodGroup',
        'personalEmail',
        'phone',
      ] as const) {
        if (text(v[key])) details[key] = text(v[key]);
      }
      if (Object.keys(details).length > 0) {
        const result = await updateDetails(s, personId, details);
        changed ||= result.changed.length > 0;
      }
      const job: Record<string, unknown> = {};
      for (const key of [
        'dateOfJoining',
        'employmentType',
        'confirmationDate',
        'exitDate',
        'exitReason',
      ] as const) {
        if (text(v[key])) job[key] = text(v[key]);
      }
      if (Object.keys(job).length > 0) {
        const employmentId = await latestEmploymentId(s, personId);
        if (employmentId) {
          const before = await s.tx
            .select()
            .from(employmentDetails)
            .where(eq(employmentDetails.employmentId, employmentId));
          const same =
            before[0] &&
            Object.entries(job).every(
              ([k, value]) => (before[0] as Record<string, unknown>)[k] === value,
            );
          if (!same) {
            await updateEmploymentDetails(s, employmentId, job);
            changed = true;
          }
        }
      }
      if (text(v.addressLine1)) {
        const [current] = await s.tx
          .select()
          .from(personAddresses)
          .where(
            and(
              eq(personAddresses.orgId, s.actor.orgId),
              eq(personAddresses.personId, personId),
              eq(personAddresses.kind, 'current'),
              sql`${personAddresses.effectiveTo} is null`,
            ),
          );
        const wanted = {
          line1: text(v.addressLine1),
          line2: text(v.addressLine2) || null,
          city: text(v.city),
          stateCode: text(v.stateCode).toUpperCase(),
          pincode: text(v.pincode),
        };
        const same =
          current &&
          current.line1 === wanted.line1 &&
          (current.line2 ?? null) === wanted.line2 &&
          current.city === wanted.city &&
          current.stateCode === wanted.stateCode &&
          current.pincode === wanted.pincode;
        if (!same) {
          await setAddress(s, personId, {
            kind: 'current',
            ...wanted,
            effectiveFrom: current && current.effectiveFrom > asOf ? current.effectiveFrom : asOf,
          });
          changed = true;
        }
      }
      if (text(v.emergencyName)) {
        const phone = normalizeIndianMobile(text(v.emergencyPhone))!;
        const existing = await s.tx
          .select({ id: emergencyContacts.id })
          .from(emergencyContacts)
          .where(
            and(
              eq(emergencyContacts.orgId, s.actor.orgId),
              eq(emergencyContacts.personId, personId),
              eq(emergencyContacts.active, true),
              eq(emergencyContacts.fullName, text(v.emergencyName)),
              eq(emergencyContacts.phone, phone),
            ),
          );
        if (existing.length === 0) {
          await saveListRow(s, personId, 'emergency', {
            fullName: text(v.emergencyName),
            relation: text(v.emergencyRelation),
            phone,
            priority: 1,
          });
          changed = true;
        }
      }
      if (changed) summary.updated += 1;
      else summary.unchanged += 1;
    }
    return summary;
  },

  async exportRows({ s }) {
    const condition = await personCondition(s, p['people.profile.read']);
    const result = await s.tx.execute<Record<string, string | null>>(sql`
      select ed.employee_code, people.work_email, ed.date_of_joining::text as date_of_joining,
             ed.employment_type::text as employment_type, ed.confirmation_date::text as confirmation_date,
             ed.exit_date::text as exit_date, ed.exit_reason,
             pd.date_of_birth::text as date_of_birth, pd.gender, pd.marital_status, pd.blood_group,
             pd.personal_email, people.phone
        from people
        left join lateral (
          select * from employments x where x.person_id = people.id order by x.start_date desc limit 1
        ) e on true
        left join employment_details ed on ed.employment_id = e.id
        left join person_details pd on pd.person_id = people.id
       where ${condition}
       order by ed.employee_code nulls last, lower(people.full_name)`);
    const out: Record<string, CellValue>[] = [];
    for (const row of result.rows) {
      out.push({
        employeeCode: row.employee_code ?? undefined,
        workEmail: row.work_email ?? undefined,
        dateOfJoining: row.date_of_joining ?? undefined,
        employmentType: row.employment_type ?? undefined,
        confirmationDate: row.confirmation_date ?? undefined,
        exitDate: row.exit_date ?? undefined,
        exitReason: row.exit_reason ?? undefined,
        dateOfBirth: row.date_of_birth ?? undefined,
        gender: row.gender ?? undefined,
        maritalStatus: row.marital_status ?? undefined,
        bloodGroup: row.blood_group ?? undefined,
        personalEmail: row.personal_email ?? undefined,
        phone: row.phone ?? undefined,
      });
    }
    return out;
  },
});

// ---------------------------------------------------------------------------------------------
// people.statutory

export interface StatutoryImportSummary {
  requested: number;
  unchanged: number;
}

const kindColumn = {
  aadhaar: 'aadhaar',
  pan: 'pan',
  uan: 'uan',
  esic: 'esic',
} as const satisfies Record<IdentifierKind, string>;

const sensitiveCheck = (kind: IdentifierKind) => (value: CellValue) => {
  if (typeof value !== 'string' || value === '') return undefined;
  return isValidSensitive(kind, normalizeSensitive(kind, value))
    ? undefined
    : `This is not a valid ${kind === 'esic' ? 'ESIC' : kind === 'aadhaar' ? 'Aadhaar' : kind.toUpperCase()} number.`;
};

/** Active or pending blind indexes by kind: [bidx → person ids]. */
async function holdersOf(s: ScopedSession, kind: IdentifierKind, bidxs: string[]) {
  const out = new Map<string, { personId: string; status: string }[]>();
  if (bidxs.length === 0) return out;
  const rows = await s.tx
    .select({
      bidx: personIdentifiers.valueBidx,
      personId: personIdentifiers.personId,
      status: personIdentifiers.status,
    })
    .from(personIdentifiers)
    .where(
      and(
        eq(personIdentifiers.orgId, s.actor.orgId),
        eq(personIdentifiers.kind, kind),
        inArray(personIdentifiers.valueBidx, bidxs),
        inArray(personIdentifiers.status, ['pending', 'active']),
      ),
    );
  for (const row of rows) {
    const list = out.get(row.bidx) ?? [];
    list.push({ personId: row.personId, status: row.status });
    out.set(row.bidx, list);
  }
  return out;
}

export const statutoryImportSpec = defineImportSpec<StatutoryImportSummary>({
  key: 'people.statutory',
  version: 1,
  title: 'Statutory identifiers and bank details',
  sheetName: 'Statutory',
  permissions: {
    import: p['people.import.manage'],
    export: p['people.identifier.read'],
    // Unmasked export additionally needs the reveal permission of each kind (checked per row).
    reveal: revealPermission('pan'),
  },
  columns: [
    ...lookupColumns(p['people.identifier.manage']),
    {
      key: 'aadhaar',
      header: 'Aadhaar',
      type: 'text',
      sensitive: true,
      example: '',
      maxLength: 14,
      note: 'Needs a recorded consent. Masked values are ignored.',
      validate: sensitiveCheck('aadhaar'),
    },
    {
      key: 'pan',
      header: 'PAN',
      type: 'text',
      sensitive: true,
      example: 'ABCDE1234F',
      maxLength: 10,
      validate: sensitiveCheck('pan'),
    },
    {
      key: 'uan',
      header: 'UAN',
      type: 'text',
      sensitive: true,
      example: '',
      maxLength: 12,
      validate: sensitiveCheck('uan'),
    },
    {
      key: 'esic',
      header: 'ESIC number',
      type: 'text',
      sensitive: true,
      example: '',
      maxLength: 10,
      validate: sensitiveCheck('esic'),
    },
    {
      key: 'accountHolder',
      header: 'Account holder name',
      type: 'text',
      example: 'Example Person',
      maxLength: 120,
    },
    { key: 'bankName', header: 'Bank name', type: 'text', example: 'Example Bank', maxLength: 120 },
    {
      key: 'ifsc',
      header: 'IFSC',
      type: 'text',
      example: 'EXAM0001234',
      maxLength: 11,
      validate: (value) =>
        typeof value === 'string' && !IFSC.test(value.toUpperCase())
          ? 'An IFSC code is four letters, a zero and six letters or digits.'
          : undefined,
    },
    {
      key: 'accountNumber',
      header: 'Account number',
      type: 'text',
      sensitive: true,
      example: '',
      maxLength: 30,
      note: 'Masked values are ignored.',
      validate: (value) =>
        typeof value === 'string' &&
        !isValidSensitive('bank_account', normalizeSensitive('bank_account', value))
          ? 'This is not a valid account number.'
          : undefined,
    },
    {
      key: 'effectiveFrom',
      header: 'Effective from',
      type: 'date',
      note: 'Defaults to today.',
      example: '2026-04-01',
    },
  ],

  async fileRules(rows, { s }) {
    const issues: RowIssue[] = [];
    const resolved = resolvePeople(rows, issues);
    const error = (row: ParsedRow, column: string, message: string) =>
      issues.push({
        severity: 'error',
        row: row.rowNumber,
        column,
        code: 'excel.row.custom',
        message,
      });
    const cipher = getFieldCipher();
    for (const kind of identifierKinds) {
      const column = kindColumn[kind];
      const prepared = rows
        .filter(
          (row) =>
            text(row.values[column]) !== '' &&
            isValidSensitive(kind, normalizeSensitive(kind, text(row.values[column]))),
        )
        .map((row) => ({
          row,
          bidx: blindIndexOf(cipher, {
            orgId: s.actor.orgId,
            kind,
            value: text(row.values[column]),
          }),
        }));
      const inFile = new Map<string, number>();
      const holders = await holdersOf(
        s,
        kind,
        prepared.map((item) => item.bidx),
      );
      for (const { row, bidx } of prepared) {
        const first = inFile.get(bidx);
        if (first !== undefined) {
          error(row, column, `The same number is in row ${first}.`);
          continue;
        }
        inFile.set(bidx, row.rowNumber);
        const personId = resolved.get(row.rowNumber);
        if ((holders.get(bidx) ?? []).some((holder) => holder.personId !== personId)) {
          error(row, column, 'This number is already on file for another person.');
        }
      }
    }
    // Aadhaar needs a consent on record for the person.
    const aadhaarRows = rows.filter(
      (row) => text(row.values.aadhaar) !== '' && resolved.has(row.rowNumber),
    );
    if (aadhaarRows.length > 0) {
      const consented = await s.tx.execute<{ person_id: string }>(sql`
        select distinct c.subject_user_id as person_id
          from document_consents c
          join document_types t on t.id = c.document_type_id
         where c.org_id = ${s.actor.orgId}::uuid and t.key = 'identity_proof' and c.withdrawn_at is null
           and c.purpose = t.consent_purpose and c.text_version = t.consent_text_version`);
      const have = new Set(consented.rows.map((r) => r.person_id));
      for (const row of aadhaarRows) {
        if (!have.has(resolved.get(row.rowNumber)!))
          error(row, 'aadhaar', 'No consent for collecting Aadhaar is on record for this person.');
      }
    }
    for (const row of rows) {
      const bank = ['accountHolder', 'bankName', 'ifsc', 'accountNumber'].map(
        (k) => text(row.values[k]) !== '',
      );
      if (bank.some(Boolean) && !bank.every(Boolean)) {
        error(
          row,
          'accountNumber',
          'Bank details need account holder, bank name, IFSC and account number together.',
        );
      }
    }
    return issues;
  },

  async commit({ s }, rows): Promise<StatutoryImportSummary> {
    const issues: RowIssue[] = [];
    const ids = resolvePeople(rows, issues);
    const summary: StatutoryImportSummary = { requested: 0, unchanged: 0 };
    const asOf = await today(s.tx, s.actor.orgId);
    const cipher = getFieldCipher();
    for (const row of rows) {
      const personId = ids.get(row.rowNumber)!;
      const effectiveFrom = text(row.values.effectiveFrom) || asOf;
      for (const kind of identifierKinds) {
        const value = text(row.values[kindColumn[kind]]);
        if (!value) continue;
        const bidx = blindIndexOf(cipher, { orgId: s.actor.orgId, kind, value });
        const [same] = await s.tx
          .select({ id: personIdentifiers.id })
          .from(personIdentifiers)
          .where(
            and(
              eq(personIdentifiers.orgId, s.actor.orgId),
              eq(personIdentifiers.personId, personId),
              eq(personIdentifiers.kind, kind),
              eq(personIdentifiers.valueBidx, bidx),
              inArray(personIdentifiers.status, ['pending', 'active']),
            ),
          );
        if (same) {
          summary.unchanged += 1;
          continue;
        }
        await proposeIdentifier(s, personId, { kind, value, effectiveFrom });
        summary.requested += 1;
      }
      if (text(row.values.accountNumber)) {
        const sameNumber = await s.tx
          .select({ id: personBankAccounts.id, ifsc: personBankAccounts.ifsc })
          .from(personBankAccounts)
          .where(
            and(
              eq(personBankAccounts.orgId, s.actor.orgId),
              eq(personBankAccounts.personId, personId),
              eq(
                personBankAccounts.accountBidx,
                blindIndexOf(cipher, {
                  orgId: s.actor.orgId,
                  kind: 'bank_account',
                  value: text(row.values.accountNumber),
                }),
              ),
              inArray(personBankAccounts.status, ['pending', 'active']),
            ),
          );
        if (sameNumber.some((account) => account.ifsc === text(row.values.ifsc).toUpperCase())) {
          summary.unchanged += 1;
          continue;
        }
        await proposeBankAccount(s, personId, {
          accountHolderName: text(row.values.accountHolder),
          bankName: text(row.values.bankName),
          ifsc: text(row.values.ifsc),
          accountNumber: text(row.values.accountNumber),
          effectiveFrom,
        });
        summary.requested += 1;
      }
    }
    return summary;
  },

  async exportRows({ s }) {
    // Current identifiers and the bank account of everybody the actor may read. A value is
    // decrypted (and the reveal audited, once per person and kind) only for kinds the actor may
    // reveal; otherwise the row carries the masked form, which the kit also masks again.
    const out = new Map<string, Record<string, CellValue>>();
    const condition = await personCondition(s, p['people.identifier.read']);
    const rows = await s.tx.execute<{
      person_id: string;
      code: string | null;
      email: string | null;
    }>(sql`
      select people.id as person_id, ed.employee_code as code, people.work_email as email
        from people
        left join lateral (
          select * from employments x where x.person_id = people.id order by x.start_date desc limit 1
        ) e on true
        left join employment_details ed on ed.employment_id = e.id
       where ${condition}
       order by ed.employee_code nulls last, lower(people.full_name)`);
    for (const row of rows.rows) {
      out.set(row.person_id, {
        employeeCode: row.code ?? undefined,
        workEmail: row.email ?? undefined,
      });
    }
    const cipher = getFieldCipher();
    const ids = [...out.keys()];
    if (ids.length === 0) return [];
    const identifiers = await s.tx
      .select()
      .from(personIdentifiers)
      .where(
        and(
          eq(personIdentifiers.orgId, s.actor.orgId),
          inArray(personIdentifiers.personId, ids),
          eq(personIdentifiers.status, 'active'),
        ),
      );
    const revealed = new Set<string>();
    const access = new Map<string, Awaited<ReturnType<typeof accessTo>>>();
    for (const item of identifiers) {
      const target = out.get(item.personId)!;
      let rights = access.get(item.personId);
      if (!rights) {
        rights = await accessTo(s, item.personId);
        access.set(item.personId, rights);
      }
      if (rights.reveal[item.kind]) {
        const key = `${item.personId}:${item.kind}`;
        if (!revealed.has(key)) {
          revealed.add(key);
          await s.audit({
            action: 'reveal',
            entityType: PERSON_AUDIT,
            entityId: item.personId,
            metadata: {
              field: 'value',
              kind: item.kind,
              recordId: item.id,
              reason: 'Excel export',
            },
          });
        }
        target[kindColumn[item.kind]] = await cipher.decrypt(item.valueEnc, {
          orgId: s.actor.orgId,
          purpose: 'person_identifiers.value',
        });
      } else {
        target[kindColumn[item.kind]] = `XXXXXXXX${item.valueLast4}`;
      }
    }
    const banks = await s.tx
      .select()
      .from(personBankAccounts)
      .where(
        and(
          eq(personBankAccounts.orgId, s.actor.orgId),
          inArray(personBankAccounts.personId, ids),
          eq(personBankAccounts.status, 'active'),
        ),
      );
    for (const bank of banks) {
      const target = out.get(bank.personId)!;
      const rights = access.get(bank.personId) ?? (await accessTo(s, bank.personId));
      if (!rights.bank) continue;
      target.accountHolder = bank.accountHolderName;
      target.bankName = bank.bankName;
      target.ifsc = bank.ifsc;
      if (rights.reveal.bank_account) {
        await s.audit({
          action: 'reveal',
          entityType: PERSON_AUDIT,
          entityId: bank.personId,
          metadata: {
            field: 'accountNumber',
            kind: 'bank_account',
            recordId: bank.id,
            reason: 'Excel export',
          },
        });
        target.accountNumber = await cipher.decrypt(bank.accountEnc, {
          orgId: s.actor.orgId,
          purpose: 'person_bank_accounts.account',
        });
      } else {
        target.accountNumber = `XXXXXXXX${bank.accountLast4}`;
      }
    }
    return [...out.values()];
  },
});

void [bool, people, personDetails, employments];
