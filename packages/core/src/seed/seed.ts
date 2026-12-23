import { createHash } from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
import {
  accounts,
  departments,
  legalEntities,
  legalEntityBankAccounts,
  legalEntityRegistrations,
  locations,
  orgs,
  roleAssignments,
  rolePermissions,
  roles,
  sequenceFormats,
  users,
  type Database,
} from '@solarhr/db';
import type { Geofence } from '../geo';
import { corePermissions as p } from '../access/permissions';
import type { FieldCipher } from '../crypto/field-cipher';
import { sealSensitive } from '../crypto/sensitive';
import { seedApprovals } from './approvals';
import { seedCompany } from './company';
import { seedRulesAccess } from './rules';
import { seedDocuments } from './documents';
import { seedOrganisation } from './org';
import { seedPeople } from './people';

/*
 * Demo data. Every organisation, company, person, number and account here is invented.
 * Idempotent: ids are derived from stable names and inserts skip existing rows.
 */

/** Stable uuid (v5-style layout) from a name, so re-running the seed hits the same rows. */
export function seedId(name: string): string {
  const hex = createHash('sha1').update(`solarhr-demo:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
}

const ORG_ID = seedId('org');
const EFFECTIVE_FROM = '2024-04-01';

const entities = [
  {
    key: 'DHE',
    legalName: 'Demo Helios Engineering Private Limited',
    pan: 'AAJCD4821K',
    city: 'Pune',
    stateCode: 'MH',
    pincode: '411001',
    address: '4th Floor, Example Business Park, Demo Road',
    bank: { ifsc: 'DEMO0001234', number: '000111222333' },
    registrations: [
      { kind: 'pf', number: 'MHPUN0012345000', stateCode: null, authority: 'EPFO Pune (demo)' },
      { kind: 'esi', number: '31000123450000999', stateCode: null, authority: 'ESIC Pune (demo)' },
      { kind: 'pt', number: 'PTRC-DEMO-27-0001', stateCode: 'MH', authority: null },
      { kind: 'lwf', number: 'LWF-DEMO-MH-0001', stateCode: 'MH', authority: null },
    ],
  },
  {
    key: 'DHP',
    legalName: 'Demo Helios Projects Private Limited',
    pan: 'AAJCD7395M',
    city: 'Ahmedabad',
    stateCode: 'GJ',
    pincode: '380015',
    address: 'Unit 12, Sample Trade Centre, Example Ring Road',
    bank: { ifsc: 'DEMO0005678', number: '000444555666' },
    registrations: [
      {
        kind: 'pf',
        number: 'GJAHD0067890000',
        stateCode: null,
        authority: 'EPFO Ahmedabad (demo)',
      },
      {
        kind: 'esi',
        number: '37000678900000999',
        stateCode: null,
        authority: 'ESIC Ahmedabad (demo)',
      },
      { kind: 'pt', number: 'PT-DEMO-GJ-0001', stateCode: 'GJ', authority: null },
    ],
  },
] as const;

const locationRows: {
  code: string;
  name: string;
  entity: string;
  kind: 'head_office' | 'branch' | 'project_site';
  city: string;
  stateCode: string;
  geofence: Geofence | null;
}[] = [
  {
    code: 'PUN-HO',
    name: 'Pune Head Office',
    entity: 'DHE',
    kind: 'head_office',
    city: 'Pune',
    stateCode: 'MH',
    geofence: { type: 'circle', lat: 18.5204, lng: 73.8567, radiusM: 200 },
  },
  {
    code: 'AMD-BR',
    name: 'Ahmedabad Branch',
    entity: 'DHP',
    kind: 'branch',
    city: 'Ahmedabad',
    stateCode: 'GJ',
    geofence: { type: 'circle', lat: 23.0225, lng: 72.5714, radiusM: 150 },
  },
  {
    code: 'RJ-SITE-01',
    name: 'Demo Rajasthan Solar Site 1',
    entity: 'DHP',
    kind: 'project_site',
    city: 'Jodhpur',
    stateCode: 'RJ',
    geofence: {
      type: 'polygon',
      points: [
        [27.53, 71.91],
        [27.55, 71.91],
        [27.55, 71.94],
        [27.53, 71.94],
      ],
    },
  },
  {
    code: 'GJ-SITE-01',
    name: 'Demo Gujarat Solar Site 1',
    entity: 'DHP',
    kind: 'project_site',
    city: 'Patan',
    stateCode: 'GJ',
    geofence: { type: 'circle', lat: 23.9, lng: 71.2, radiusM: 1500 },
  },
  {
    code: 'MH-SITE-01',
    name: 'Demo Maharashtra Rooftop Site',
    entity: 'DHE',
    kind: 'project_site',
    city: 'Nashik',
    stateCode: 'MH',
    geofence: null,
  },
];

/** 14 departments; Site Execution, Quality and HSE sit under Projects. */
const departmentRows: { code: string; name: string; parent?: string }[] = [
  { code: 'EXEC', name: 'Executive Office' },
  { code: 'HR', name: 'Human Resources' },
  { code: 'FIN', name: 'Finance & Accounts' },
  { code: 'PROJ', name: 'Projects' },
  { code: 'SITE', name: 'Site Execution', parent: 'PROJ' },
  { code: 'QA', name: 'Quality', parent: 'PROJ' },
  { code: 'HSE', name: 'Health, Safety & Environment', parent: 'PROJ' },
  { code: 'ENG', name: 'Engineering & Design' },
  { code: 'PROC', name: 'Procurement' },
  { code: 'OM', name: 'Operations & Maintenance' },
  { code: 'SALES', name: 'Sales & Business Development' },
  { code: 'LEGAL', name: 'Legal & Compliance' },
  { code: 'IT', name: 'Information Technology' },
  { code: 'ADMIN', name: 'Administration & Facilities' },
];

const read = (resource: string) => p[`core.${resource}.read` as keyof typeof p];
const referenceRead = [read('entity'), read('location'), read('department')];

/** Starter roles. Later modules add their permissions to these roles in their own seed step. */
export const starterRoles: {
  key: string;
  name: string;
  permissions: (string | [string, 'team' | 'self'])[];
}[] = [
  { key: 'admin', name: 'System administrator', permissions: ['core.*'] },
  {
    key: 'hr_admin',
    name: 'HR administrator',
    permissions: [
      p['core.org.read'],
      p['core.entity.read'],
      p['core.entity.manage'],
      p['core.location.read'],
      p['core.location.manage'],
      p['core.department.read'],
      p['core.department.manage'],
      p['core.bank_account.read'],
      p['core.bank_account.manage'],
      p['core.user.read'],
      p['core.user.manage'],
      p['core.role.read'],
      p['core.audit.read'],
      p['sensitive.aadhaar.reveal'],
      p['sensitive.pan.reveal'],
      p['sensitive.bank_account.reveal'],
    ],
  },
  {
    key: 'hr_executive',
    name: 'HR executive',
    permissions: [
      p['core.org.read'],
      ...referenceRead,
      p['core.bank_account.read'],
      p['core.user.read'],
      p['sensitive.aadhaar.reveal'],
      p['sensitive.pan.reveal'],
    ],
  },
  {
    key: 'hiring_manager',
    name: 'Hiring manager',
    permissions: [...referenceRead, [p['core.user.read'], 'team']],
  },
  { key: 'interviewer', name: 'Interviewer', permissions: [read('department'), read('location')] },
  {
    key: 'payroll',
    name: 'Payroll',
    permissions: [
      ...referenceRead,
      p['core.bank_account.read'],
      p['core.user.read'],
      p['sensitive.bank_account.reveal'],
      p['sensitive.pan.reveal'],
      p['sensitive.salary.reveal'],
    ],
  },
  {
    key: 'director',
    name: 'Director',
    permissions: [
      p['core.org.read'],
      ...referenceRead,
      p['core.bank_account.read'],
      p['core.user.read'],
      p['core.role.read'],
      p['core.audit.read'],
    ],
  },
  {
    key: 'employee',
    name: 'Employee',
    permissions: [...referenceRead, [p['core.user.read'], 'self']],
  },
  { key: 'candidate', name: 'Candidate', permissions: [[p['core.user.read'], 'self']] },
];

/** Invented staff. Phone numbers use the +91 90000 0xxxx block and are not real subscribers. */
const staff: {
  key: string;
  name: string;
  roles: { role: string; scope: 'all' | 'entity' | 'department'; ref?: string }[];
}[] = [
  { key: 'admin', name: 'Meera Demo-Kulkarni', roles: [{ role: 'admin', scope: 'all' }] },
  { key: 'hradmin', name: 'Kavita Demo-Rao', roles: [{ role: 'hr_admin', scope: 'all' }] },
  {
    key: 'hrexec',
    name: 'Rohan Demo-Iyer',
    roles: [{ role: 'hr_executive', scope: 'entity', ref: 'DHE' }],
  },
  {
    key: 'manager',
    name: 'Farhan Demo-Sheikh',
    roles: [{ role: 'hiring_manager', scope: 'department', ref: 'ENG' }],
  },
  {
    key: 'interviewer',
    name: 'Lakshmi Demo-Menon',
    roles: [{ role: 'interviewer', scope: 'department', ref: 'ENG' }],
  },
  { key: 'payroll', name: 'Vikram Demo-Bose', roles: [{ role: 'payroll', scope: 'all' }] },
  { key: 'director', name: 'Ananya Demo-Sen', roles: [{ role: 'director', scope: 'all' }] },
  { key: 'employee', name: 'Sameer Demo-Patil', roles: [] },
];

export const SEED_EMAIL_DOMAIN = 'demo.solarhr.test';

export interface SeedResult {
  orgId: string;
  users: { key: string; email: string }[];
}

export async function seedDemo(
  db: Database,
  input: { password: string; cipher: FieldCipher },
): Promise<SeedResult> {
  const passwordHash = await hashPassword(input.password);
  return db.transaction(async (tx) => {
    await tx
      .insert(orgs)
      .values({
        id: ORG_ID,
        slug: 'demo',
        name: 'Demo Helios Group (invented)',
        timezone: 'Asia/Kolkata',
        requireStaffMfa: true,
      })
      .onConflictDoNothing();

    for (const entity of entities) {
      const entityId = seedId(`entity:${entity.key}`);
      const pan = await sealSensitive(input.cipher, {
        orgId: ORG_ID,
        kind: 'pan',
        purpose: 'legal_entities.pan',
        value: entity.pan,
      });
      await tx
        .insert(legalEntities)
        .values({
          id: entityId,
          orgId: ORG_ID,
          code: entity.key,
          legalName: entity.legalName,
          panEnc: pan.enc,
          panBidx: pan.bidx,
          panLast4: pan.last4,
          addressLine1: entity.address,
          city: entity.city,
          stateCode: entity.stateCode,
          pincode: entity.pincode,
        })
        .onConflictDoNothing();
      for (const registration of entity.registrations) {
        await tx
          .insert(legalEntityRegistrations)
          .values({
            id: seedId(`registration:${entity.key}:${registration.kind}`),
            orgId: ORG_ID,
            legalEntityId: entityId,
            kind: registration.kind,
            stateCode: registration.stateCode,
            registrationNumber: registration.number,
            authority: registration.authority,
            effectiveFrom: EFFECTIVE_FROM,
          })
          .onConflictDoNothing();
      }
      const account = await sealSensitive(input.cipher, {
        orgId: ORG_ID,
        kind: 'bank_account',
        purpose: 'legal_entity_bank_accounts.account_number',
        value: entity.bank.number,
      });
      await tx
        .insert(legalEntityBankAccounts)
        .values({
          id: seedId(`bank:${entity.key}`),
          orgId: ORG_ID,
          legalEntityId: entityId,
          purpose: 'salary',
          bankName: 'Demo Bank (invented)',
          ifsc: entity.bank.ifsc,
          accountName: entity.legalName,
          accountNumberEnc: account.enc,
          accountNumberBidx: account.bidx,
          accountNumberLast4: account.last4,
          effectiveFrom: EFFECTIVE_FROM,
        })
        .onConflictDoNothing();
    }

    for (const location of locationRows) {
      await tx
        .insert(locations)
        .values({
          id: seedId(`location:${location.code}`),
          orgId: ORG_ID,
          legalEntityId: seedId(`entity:${location.entity}`),
          code: location.code,
          name: location.name,
          kind: location.kind,
          city: location.city,
          stateCode: location.stateCode,
          geofence: location.geofence,
        })
        .onConflictDoNothing();
    }

    for (const department of departmentRows) {
      await tx
        .insert(departments)
        .values({
          id: seedId(`department:${department.code}`),
          orgId: ORG_ID,
          code: department.code,
          name: department.name,
          parentId: department.parent ? seedId(`department:${department.parent}`) : null,
        })
        .onConflictDoNothing();
    }

    for (const role of starterRoles) {
      const roleId = seedId(`role:${role.key}`);
      await tx
        .insert(roles)
        .values({ id: roleId, orgId: ORG_ID, key: role.key, name: role.name, isSystem: true })
        .onConflictDoNothing();
      for (const entry of role.permissions) {
        const [permission, limit] = typeof entry === 'string' ? [entry, null] : entry;
        await tx
          .insert(rolePermissions)
          .values({
            id: seedId(`role-permission:${role.key}:${permission}`),
            orgId: ORG_ID,
            roleId,
            permission,
            scopeLimit: limit,
          })
          .onConflictDoNothing();
      }
    }

    const seeded: SeedResult['users'] = [];
    for (const [index, person] of staff.entries()) {
      const userId = seedId(`user:${person.key}`);
      const email = `${person.key}@${SEED_EMAIL_DOMAIN}`;
      await tx
        .insert(users)
        .values({
          id: userId,
          orgId: ORG_ID,
          name: person.name,
          email,
          emailVerified: true,
          phoneNumber: `+919000000${String(index + 1).padStart(3, '0')}`,
          phoneNumberVerified: true,
          userType: 'staff',
        })
        .onConflictDoNothing();
      await tx
        .insert(accounts)
        .values({
          id: seedId(`account:${person.key}`),
          orgId: ORG_ID,
          userId,
          accountId: userId,
          providerId: 'credential',
          password: passwordHash,
        })
        .onConflictDoNothing();
      const assignments = [...person.roles, { role: 'employee', scope: 'all' as const }];
      for (const assignment of assignments) {
        const ref =
          assignment.scope === 'entity'
            ? seedId(`entity:${assignment.ref}`)
            : assignment.scope === 'department'
              ? seedId(`department:${assignment.ref}`)
              : null;
        await tx
          .insert(roleAssignments)
          .values({
            id: seedId(`assignment:${person.key}:${assignment.role}`),
            orgId: ORG_ID,
            userId,
            roleId: seedId(`role:${assignment.role}`),
            scopeType: assignment.scope,
            scopeRef: ref,
            effectiveFrom: EFFECTIVE_FROM,
          })
          .onConflictDoNothing();
      }
      seeded.push({ key: person.key, email });
    }

    const candidateId = seedId('user:candidate');
    await tx
      .insert(users)
      .values({
        id: candidateId,
        orgId: ORG_ID,
        name: 'Nikhil Demo-Verma',
        email: `candidate@${SEED_EMAIL_DOMAIN}`,
        phoneNumber: '+919000000101',
        phoneNumberVerified: true,
        userType: 'candidate',
      })
      .onConflictDoNothing();
    await tx
      .insert(roleAssignments)
      .values({
        id: seedId('assignment:candidate:candidate'),
        orgId: ORG_ID,
        userId: candidateId,
        roleId: seedId('role:candidate'),
        scopeType: 'self',
        effectiveFrom: EFFECTIVE_FROM,
      })
      .onConflictDoNothing();
    seeded.push({ key: 'candidate', email: `candidate@${SEED_EMAIL_DOMAIN}` });

    const formats = [
      { kind: 'employee_code', template: '{ENTITY}{SEQ:4}', reset: 'never' as const },
      {
        kind: 'requisition',
        template: 'REQ/{ENTITY}/{FY_SHORT}/{SEQ:4}',
        reset: 'yearly' as const,
      },
      { kind: 'offer', template: 'OFR/{ENTITY}/{FY_SHORT}/{SEQ:4}', reset: 'yearly' as const },
      { kind: 'voucher', template: 'EXP/{ENTITY}/{FY_SHORT}/{SEQ:5}', reset: 'yearly' as const },
    ];
    for (const format of formats) {
      await tx
        .insert(sequenceFormats)
        .values({
          id: seedId(`sequence-format:${format.kind}`),
          orgId: ORG_ID,
          legalEntityId: null,
          kind: format.kind,
          template: format.template,
          reset: format.reset,
          yearStartMonth: 4,
        })
        .onConflictDoNothing();
    }

    await seedApprovals(tx, ORG_ID, seedId);
    await seedCompany(tx, ORG_ID, seedId);
    await seedDocuments(tx, ORG_ID, seedId);
    await seedOrganisation(tx, ORG_ID, seedId);
    await seedPeople(tx, ORG_ID, seedId, input.cipher);
    await seedRulesAccess(tx, ORG_ID, seedId);

    return { orgId: ORG_ID, users: seeded };
  });
}
