import { sql } from '@solarhr/db/orm';
import { type ScopedSession } from '@solarhr/core';
import { requireFullPerson, today } from './scope';

/*
 * Profile completeness (PPL-01). A computed list of what is missing per person, from the data
 * itself: nothing is stored, so it can never be out of date. Each item says whether payroll should
 * block on it (`blocksPayroll`); the payroll package decides what to do with that, this package
 * only reports. Pending changes count as "not missing" (somebody has entered it; it is waiting
 * for approval), expired documents are reported as their own item.
 */

export const completenessItems = [
  { key: 'employeeCode', blocksPayroll: true },
  { key: 'dateOfJoining', blocksPayroll: true },
  { key: 'pan', blocksPayroll: true },
  { key: 'bankAccount', blocksPayroll: true },
  { key: 'aadhaar', blocksPayroll: false },
  { key: 'uan', blocksPayroll: false },
  { key: 'personalDetails', blocksPayroll: false },
  { key: 'phone', blocksPayroll: false },
  { key: 'currentAddress', blocksPayroll: false },
  { key: 'emergencyContact', blocksPayroll: false },
  { key: 'pfNominee', blocksPayroll: false },
  { key: 'identityProof', blocksPayroll: false },
  { key: 'expiredDocument', blocksPayroll: false },
] as const;

export type CompletenessKey = (typeof completenessItems)[number]['key'];

export interface Completeness {
  personId: string;
  /** Keys of the items that are missing, in the order of `completenessItems`. */
  missing: CompletenessKey[];
  /** Missing items payroll should block on. */
  blocking: CompletenessKey[];
  complete: boolean;
}

interface FactsRow extends Record<string, unknown> {
  person_id: string;
  phone: string | null;
  has_code: boolean;
  has_doj: boolean;
  has_dob: boolean;
  has_gender: boolean;
  has_address: boolean;
  has_emergency: boolean;
  has_pf_nominee: boolean;
  kinds: string[] | null;
  has_bank: boolean;
  has_identity_doc: boolean;
  has_expired_doc: boolean;
}

/**
 * Completeness of the given people, which must already be visible to the actor at the full level
 * (callers pass ids they got from a scoped listing). Exited people have nothing missing.
 */
export async function computeCompleteness(
  s: ScopedSession,
  personIds: readonly string[],
): Promise<Map<string, Completeness>> {
  const out = new Map<string, Completeness>();
  if (personIds.length === 0) return out;
  const orgId = s.actor.orgId;
  const asOf = await today(s.tx, orgId);
  const ids = sql.join(
    personIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  // Identity documents and their expiry come from the document store; the person id is the
  // subject of their documents (see documents.ts).
  const result = await s.tx.execute<FactsRow>(sql`
    select p.id as person_id, p.phone,
           coalesce(ed.employee_code is not null, false) as has_code,
           coalesce(ed.date_of_joining is not null, false) as has_doj,
           coalesce(pd.date_of_birth is not null, false) as has_dob,
           coalesce(pd.gender is not null, false) as has_gender,
           exists (select 1 from person_addresses a where a.person_id = p.id and a.kind = 'current'
                    and a.effective_from <= ${asOf}::date and (a.effective_to is null or a.effective_to >= ${asOf}::date)) as has_address,
           exists (select 1 from emergency_contacts c where c.person_id = p.id and c.active) as has_emergency,
           exists (select 1 from person_nominees n where n.person_id = p.id and n.nomination_type = 'pf' and n.effective_to is null) as has_pf_nominee,
           (select array_agg(distinct i.kind::text) from person_identifiers i
             where i.person_id = p.id and i.status in ('active', 'pending')) as kinds,
           exists (select 1 from person_bank_accounts b where b.person_id = p.id and b.status in ('active', 'pending')) as has_bank,
           exists (select 1 from documents dc join document_types dt on dt.id = dc.document_type_id
                    where dc.subject_user_id = p.id and dc.status = 'active' and dt.key = 'identity_proof') as has_identity_doc,
           exists (select 1 from documents dc
                    where dc.subject_user_id = p.id and dc.status = 'active'
                      and dc.expires_on is not null and dc.expires_on < ${asOf}::date) as has_expired_doc,
           e.id as employment_id,
           (e.end_date is not null and e.end_date < ${asOf}::date) as ended
      from people p
      left join lateral (
        select * from employments x where x.person_id = p.id order by x.start_date desc limit 1
      ) e on true
      left join employment_details ed on ed.employment_id = e.id
      left join person_details pd on pd.person_id = p.id
     where p.org_id = ${orgId}::uuid and p.id in (${ids})`);
  for (const row of result.rows as (FactsRow & { ended: boolean | null; employment_id: string | null })[]) {
    const kinds = new Set(row.kinds ?? []);
    const absent: Record<CompletenessKey, boolean> = {
      employeeCode: !row.has_code,
      dateOfJoining: !row.has_doj,
      pan: !kinds.has('pan'),
      bankAccount: !row.has_bank,
      aadhaar: !kinds.has('aadhaar'),
      uan: !kinds.has('uan'),
      personalDetails: !(row.has_dob && row.has_gender),
      phone: !row.phone,
      currentAddress: !row.has_address,
      emergencyContact: !row.has_emergency,
      pfNominee: !row.has_pf_nominee,
      identityProof: !row.has_identity_doc,
      expiredDocument: row.has_expired_doc,
    };
    const exited = row.ended === true || row.employment_id === null;
    const missing = exited
      ? []
      : completenessItems.filter((item) => absent[item.key]).map((item) => item.key);
    const blocking = completenessItems
      .filter((item) => item.blocksPayroll && missing.includes(item.key))
      .map((item) => item.key);
    out.set(row.person_id, {
      personId: row.person_id,
      missing,
      blocking,
      complete: missing.length === 0,
    });
  }
  return out;
}

/**
 * What is missing on one person's record. Needs the full record level; a manager's reduced view
 * has no completeness. Payroll calls this (through `blockingItems`) to decide what blocks a run.
 */
export async function personCompleteness(
  s: ScopedSession,
  personId: string,
): Promise<Completeness> {
  await requireFullPerson(s, personId);
  const result = await computeCompleteness(s, [personId]);
  return result.get(personId)!;
}

/** The items of a completeness result payroll should block on. */
export function blockingItems(c: Completeness): CompletenessKey[] {
  return c.blocking;
}
