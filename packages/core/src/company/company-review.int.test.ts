import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from '@solarhr/db/orm';
import {
  auditLog,
  companyChangeRequests,
  documentTypes,
  employments,
  legalEntities,
  legalEntityRegistrations,
  locations,
  people,
  positions,
  positionVersions,
  users,
  type Database,
} from '@solarhr/db';
import { createSeededTestDatabase, databaseTestGate, type SeededTestDatabase } from '../testing';
import { withScope } from '../access/scope';
import {
  approveRequest,
  rejectRequest,
  sendBackRequest,
  withdrawRequest,
} from '../approvals/engine';
import { createDelegation } from '../approvals/delegations';
import { AccessDeniedError } from '../errors';
import { removeDocumentType, upsertDocumentType } from '../documents/service';
import { assertEntityOpenOn, assertLocationOpenOn, closeBlockers } from './closed';
import { getCompanyChange } from './service';
import { proposeDocumentTypeChange } from './document-types';
import {
  companyApprovers,
  getEntityOverview,
  listCompanyChanges,
  proposeEntityChange,
  proposeLocationChange,
} from './service';

/*
 * The review's findings, each with a test that names the error it expects. Invented values only.
 */

const gate = await databaseTestGate();
const ACCOUNT = '99887766554433';
const NEW_ACCOUNT = '11223344556677';

const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );
/** The text a database error carries (the driver wraps it). */
const dbMessage = async (promise: Promise<unknown>) => {
  const error = (await errorOf(promise)) as { message?: string; cause?: { message?: string } };
  return `${error?.message ?? ''} ${error?.cause?.message ?? ''}`;
};
const stringify = (value: unknown) =>
  JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));

describe.skipIf(!gate.available)('company set-up: review findings (database)', () => {
  let t: SeededTestDatabase;
  let db: Database;

  const as = async <R>(key: string, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db, await t.actor(key), work);
  const approve = (key: string, requestId: string) =>
    as(key, (s) => approveRequest(s, requestId, {}));

  const entityInput = (code: string) => ({
    kind: 'create' as const,
    code,
    legalName: `Review ${code} Private Limited`,
    tradeName: `Trade ${code}`,
    cin: 'U12345MH2020PTC123456',
    pan: 'ZZZZZ9999Z',
    addressLine1: '1 Test Road',
    addressLine2: 'Floor 2',
    city: 'Nagpur',
    stateCode: 'MH',
    pincode: '440001',
    registrations: [
      {
        kind: 'tan' as const,
        registrationNumber: 'NAGT00001A',
        authority: 'Nagpur TDS office',
      },
      { kind: 'gst' as const, stateCode: 'MH', registrationNumber: '27AAAAA1234A1Z5' },
    ],
    salaryBank: {
      bankName: 'Invented Bank',
      ifsc: 'INVD0000001',
      accountName: 'Review salary',
      accountNumber: ACCOUNT,
    },
  });
  const entity = async (code: string) => {
    const proposed = await as('hradmin', (s) => proposeEntityChange(s, entityInput(code)));
    await approve('admin', proposed.approvalRequestId);
    const [row] = await db.select().from(legalEntities).where(eq(legalEntities.code, code));
    return row!;
  };
  const place = async (entityId: string, code: string) => {
    const proposed = await as('hradmin', (s) =>
      proposeLocationChange(s, {
        kind: 'create',
        code,
        name: `Place ${code}`,
        placeKind: 'branch',
        legalEntityId: entityId,
        addressLine1: 'Plot 7',
        addressLine2: 'Block B',
        city: 'Nagpur',
        stateCode: 'MH',
        pincode: '440002',
      }),
    );
    await approve('admin', proposed.approvalRequestId);
    const [row] = await db.select().from(locations).where(eq(locations.code, code));
    return row!;
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    db = t.client.db;
  }, 120_000);
  afterAll(() => t?.drop());

  it('C1: the second person reads every field a change touches, before and after, identifiers masked', async () => {
    const ent = await entity('PRV');
    const proposed = await as('hradmin', (s) =>
      proposeEntityChange(s, {
        kind: 'update',
        entityId: ent.id,
        salaryBank: {
          bankName: 'Second Bank',
          ifsc: 'SECB0000002',
          accountName: 'Review salary account',
          accountNumber: NEW_ACCOUNT,
        },
      }),
    );
    const waiting = (await as('admin', (s) => listCompanyChanges(s, { subject: 'entity' }))).find(
      (c) => c.id === proposed.request.id,
    )!;
    expect(waiting.preview).toEqual([
      { field: 'bank.bankName', before: 'Invented Bank', after: 'Second Bank' },
      { field: 'bank.ifsc', before: 'INVD0000001', after: 'SECB0000002' },
      { field: 'bank.accountName', before: 'Review salary', after: 'Review salary account' },
      { field: 'bank.accountNumber', before: 'XXXXXX4433', after: 'XXXXXX6677' },
    ]);
    expect(stringify(waiting)).not.toContain(NEW_ACCOUNT);
    expect(stringify(waiting)).not.toContain(ACCOUNT);

    // A GSTIN shows its PAN masked, a TAN in full.
    const overview = await as('hradmin', (s) => getEntityOverview(s, ent.id));
    expect(overview.registrations.find((r) => r.kind === 'gst')?.registrationNumber).toBe(
      '27XXXXXX234A1Z5',
    );
    expect(overview.registrations.find((r) => r.kind === 'tan')?.registrationNumber).toBe(
      'NAGT00001A',
    );

    // A field that would be cleared shows as cleared.
    await as('hradmin', (s) => withdrawRequest(s, proposed.approvalRequestId));
    const clear = await as('hradmin', (s) =>
      proposeEntityChange(s, { kind: 'update', entityId: ent.id, tradeName: null }),
    );
    const cleared = (await as('admin', (s) => listCompanyChanges(s, { subject: 'entity' }))).find(
      (c) => c.id === clear.request.id,
    )!;
    expect(cleared.preview).toEqual([{ field: 'tradeName', before: 'Trade PRV', after: null }]);
    await as('hradmin', (s) => withdrawRequest(s, clear.approvalRequestId));
  });

  it('M7: a change is rejected with a reason, never sent back, and can be proposed again', async () => {
    const ent = await entity('RJT');
    const first = await as('hradmin', (s) =>
      proposeEntityChange(s, { kind: 'update', entityId: ent.id, city: 'Wardha' }),
    );
    expect(
      await errorOf(
        as('admin', (s) => sendBackRequest(s, first.approvalRequestId, { comment: 'please redo' })),
      ),
    ).toMatchObject({ code: 'errors.company.noSendBack' });
    expect(
      await errorOf(as('admin', (s) => rejectRequest(s, first.approvalRequestId, {}))),
    ).toMatchObject({
      code: 'errors.company.rejectNeedsReason',
    });
    await as('admin', (s) => rejectRequest(s, first.approvalRequestId, { comment: 'Wrong city' }));
    const [rejected] = await db
      .select()
      .from(companyChangeRequests)
      .where(eq(companyChangeRequests.id, first.request.id));
    // Rejected, and the sealed values are gone.
    expect(rejected).toMatchObject({ status: 'rejected', payload: {} });
    // It can be proposed again, and a withdrawal is the same: nothing blocks the record.
    const second = await as('hradmin', (s) =>
      proposeEntityChange(s, { kind: 'update', entityId: ent.id, city: 'Amravati' }),
    );
    await as('hradmin', (s) => withdrawRequest(s, second.approvalRequestId));
    const [withdrawn] = await db
      .select()
      .from(companyChangeRequests)
      .where(eq(companyChangeRequests.id, second.request.id));
    expect(withdrawn).toMatchObject({ status: 'withdrawn', payload: {} });
    const third = await as('hradmin', (s) =>
      proposeEntityChange(s, { kind: 'update', entityId: ent.id, city: 'Amravati' }),
    );
    await as('hradmin', (s) => withdrawRequest(s, third.approvalRequestId));
  });

  it('H5: the audit entry lists every changed field, before and after, identifiers as the last four', async () => {
    const ent = await entity('AUD');
    const proposed = await as('hradmin', (s) =>
      proposeEntityChange(s, {
        kind: 'update',
        entityId: ent.id,
        salaryBank: {
          bankName: 'Invented Bank',
          ifsc: 'INVD0000001',
          accountName: 'Review salary',
          accountNumber: NEW_ACCOUNT,
        },
      }),
    );
    await approve('admin', proposed.approvalRequestId);
    const [entry] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, 'company.entity.update'), eq(auditLog.entityId, ent.id)));
    expect(entry!.after).toMatchObject({
      changes: [{ field: 'bank.accountNumber', before: 'XXXXXX4433', after: 'XXXXXX6677' }],
    });
    expect(stringify(entry)).not.toContain(NEW_ACCOUNT);
    expect(stringify(entry)).not.toContain(ACCOUNT);
  });

  it('H1: changing one field leaves every other field as it was, for an entity and a location', async () => {
    const ent = await entity('ONE');
    const before = (await db.select().from(legalEntities).where(eq(legalEntities.id, ent.id)))[0]!;
    const city = await as('hradmin', (s) =>
      proposeEntityChange(s, { kind: 'update', entityId: ent.id, city: 'Pune' }),
    );
    await approve('admin', city.approvalRequestId);
    const after = (await db.select().from(legalEntities).where(eq(legalEntities.id, ent.id)))[0]!;
    expect(after.city).toBe('Pune');
    expect({
      ...after,
      city: before.city,
      updatedAt: before.updatedAt,
      updatedBy: before.updatedBy,
    }).toEqual(before);
    const registrations = await db
      .select()
      .from(legalEntityRegistrations)
      .where(eq(legalEntityRegistrations.legalEntityId, ent.id));
    expect(registrations).toHaveLength(2);

    const loc = await place(ent.id, 'ONE-1');
    const placeCity = await as('hradmin', (s) =>
      proposeLocationChange(s, { kind: 'update', locationId: loc.id, city: 'Pune' }),
    );
    await approve('admin', placeCity.approvalRequestId);
    const moved = (await db.select().from(locations).where(eq(locations.id, loc.id)))[0]!;
    expect(moved.city).toBe('Pune');
    expect({
      ...moved,
      city: loc.city,
      updatedAt: loc.updatedAt,
      updatedBy: loc.updatedBy,
    }).toEqual(loc);

    // A field is cleared only when it is said to be.
    const clear = await as('hradmin', (s) =>
      proposeLocationChange(s, { kind: 'update', locationId: loc.id, addressLine2: null }),
    );
    await approve('admin', clear.approvalRequestId);
    const cleared = (await db.select().from(locations).where(eq(locations.id, loc.id)))[0]!;
    expect(cleared).toMatchObject({
      addressLine2: null,
      addressLine1: 'Plot 7',
      pincode: '440002',
    });

    // A change that changes nothing is refused.
    expect(
      await errorOf(
        as('hradmin', (s) =>
          proposeLocationChange(s, { kind: 'update', locationId: loc.id, city: 'Pune' }),
        ),
      ),
    ).toMatchObject({ code: 'errors.company.nothingChanged' });
  });

  it('H2: a location approved after its entity was closed is refused', async () => {
    const ent = await entity('RAC');
    const wanted = await as('hradmin', (s) =>
      proposeLocationChange(s, {
        kind: 'create',
        code: 'RAC-1',
        name: 'Race place',
        placeKind: 'branch',
        legalEntityId: ent.id,
        city: 'Nagpur',
        stateCode: 'MH',
      }),
    );
    const close = await as('hradmin', (s) =>
      proposeEntityChange(s, { kind: 'close', entityId: ent.id, closedOn: '2025-01-01' }),
    );
    await approve('admin', close.approvalRequestId);
    expect(await errorOf(approve('admin', wanted.approvalRequestId))).toMatchObject({
      code: 'errors.company.entityClosed',
    });
    expect(await db.select().from(locations).where(eq(locations.code, 'RAC-1'))).toHaveLength(0);
    await as('admin', (s) =>
      rejectRequest(s, wanted.approvalRequestId, { comment: 'Entity closed' }),
    );
  });

  it('H3: a close is refused while anything is in the way, naming what and how many', async () => {
    const ent = await entity('BLK');
    await place(ent.id, 'BLK-1');
    expect(
      await errorOf(
        as('hradmin', (s) =>
          proposeEntityChange(s, { kind: 'close', entityId: ent.id, closedOn: '2025-01-01' }),
        ),
      ),
    ).toMatchObject({ code: 'errors.company.closeBlocked:locations=1' });

    // Seeded Dhanvantari entity: open seats and people who work there.
    const seeded = await closeBlockers(
      db,
      t.orgId,
      { kind: 'entity', id: t.id('entity:DHE') },
      '2030-01-01',
    );
    expect(seeded.blocking.map((b) => b.kind)).toEqual(
      expect.arrayContaining(['locations', 'seats', 'employments']),
    );
    expect(
      await errorOf(
        as('hradmin', (s) =>
          proposeEntityChange(s, {
            kind: 'close',
            entityId: t.id('entity:DHE'),
            closedOn: '2025-01-01',
          }),
        ),
      ),
    ).toMatchObject({ code: expect.stringMatching(/^errors\.company\.closeBlocked:.*seats=\d+/) });
  });

  it('H3: someone who still works there, an unfinished payroll run and a locked one are each named', async () => {
    const ent = await entity('LST');
    const loc = await place(ent.id, 'LST-1');
    // A seat at the place held from 1 March to 30 June 2025, and now closed.
    const [person] = await db
      .insert(people)
      .values({ orgId: t.orgId, fullName: 'Lata Demo-Earlier' })
      .returning({ id: people.id });
    const [seat] = await db
      .insert(positions)
      .values({ orgId: t.orgId, code: 'POS-RV01' })
      .returning({ id: positions.id });
    const [version] = await db
      .insert(positionVersions)
      .values({
        orgId: t.orgId,
        positionId: seat!.id,
        effectiveFrom: '2025-01-01',
        title: 'Earlier seat',
        departmentId: t.id('department:ENG'),
        gradeId: t.id('grade:L5'),
        legalEntityId: ent.id,
        locationId: loc.id,
        status: 'active',
      })
      .returning({ id: positionVersions.id });
    await db.insert(employments).values({
      orgId: t.orgId,
      personId: person!.id,
      positionId: seat!.id,
      startDate: '2025-03-01',
      endDate: '2025-06-30',
    });
    await db
      .update(positionVersions)
      .set({ status: 'closed' })
      .where(eq(positionVersions.id, version!.id));
    const closePlace = (closedOn: string) =>
      as('hradmin', (s) =>
        proposeLocationChange(s, { kind: 'close', locationId: loc.id, closedOn }),
      );
    // Before the employment ended it still continues; after it ended nothing is in the way.
    expect(await errorOf(closePlace('2025-02-01'))).toMatchObject({
      code: 'errors.company.closeBlocked:employments=1',
    });
    const placeClose = await closePlace('2025-07-01');
    await as('hradmin', (s) => withdrawRequest(s, placeClose.approvalRequestId));

    // Payroll runs of the entity: an unfinished one is in the way; a locked one sets the earliest day.
    const [group] = await db
      .execute<{ id: string }>(
        sql`insert into payroll_pay_groups (org_id, legal_entity_id, code, name)
            values (${t.orgId}, ${ent.id}, 'LST-GRP', 'Review group') returning id`,
      )
      .then((r) => r.rows);
    const [run] = await db
      .execute<{ id: string }>(
        sql`insert into payroll_runs (org_id, pay_group_id, legal_entity_id, period_from, period_to, pay_date, status)
            values (${t.orgId}, ${group!.id}, ${ent.id}, '2025-07-01', '2025-07-31', '2025-07-31', 'draft')
            returning id`,
      )
      .then((r) => r.rows);
    // The place was closed above only as a withdrawn proposal; close it for real so the entity can follow.
    const real = await closePlace('2025-07-01');
    await approve('admin', real.approvalRequestId);
    const closeEntity = (closedOn: string) =>
      as('hradmin', (s) => proposeEntityChange(s, { kind: 'close', entityId: ent.id, closedOn }));
    expect(await errorOf(closeEntity('2025-08-01'))).toMatchObject({
      code: 'errors.company.closeBlocked:runs=1',
    });
    // A run that is locked is made so (the database refuses to lock a draft by hand).
    await db.execute(sql`delete from payroll_runs where id = ${run!.id}`);
    await db.execute(
      sql`insert into payroll_runs (org_id, pay_group_id, legal_entity_id, period_from, period_to, pay_date, status)
          values (${t.orgId}, ${group!.id}, ${ent.id}, '2025-07-01', '2025-07-31', '2025-07-31', 'locked')`,
    );
    expect(await errorOf(closeEntity('2025-07-15'))).toMatchObject({
      code: 'errors.company.closeBefore:2025-07-31',
    });
    const entityClose = await closeEntity('2025-08-01');
    await as('hradmin', (s) => withdrawRequest(s, entityClose.approvalRequestId));
  });

  it('H4: the day a record is closed on is its last day in use, and the day after is refused', async () => {
    const ent = await entity('DAY');
    const loc = await place(ent.id, 'DAY-1');
    await db.update(locations).set({ closedOn: '2025-06-30' }).where(eq(locations.id, loc.id));
    await db
      .update(legalEntities)
      .set({ closedOn: '2025-06-30' })
      .where(eq(legalEntities.id, ent.id));
    await expect(assertEntityOpenOn(db, t.orgId, ent.id, '2025-06-30')).resolves.toBeUndefined();
    await expect(assertEntityOpenOn(db, t.orgId, ent.id, '2025-07-01')).rejects.toMatchObject({
      code: 'errors.company.entityClosedOn',
    });
    await expect(assertLocationOpenOn(db, t.orgId, loc.id, '2025-06-30')).resolves.toBeUndefined();
    await expect(assertLocationOpenOn(db, t.orgId, loc.id, '2025-07-01')).rejects.toMatchObject({
      code: 'errors.company.locationClosedOn',
    });
  });

  it('M1: a person scoped to one entity reads the registrations of that entity only', async () => {
    const ent = await entity('SCP');
    const wide = await as('hradmin', (s) => getEntityOverview(s, ent.id));
    expect(wide.registrations.length).toBeGreaterThan(0);
    // The Dhanvantari entity-scoped HR executive reads the entity itself, not its registrations.
    // Only the role scoped to the entity (the seeded staff also hold the employee role, org-wide).
    const hrexec = await t.actor('hrexec');
    const scopedOnly = {
      ...hrexec,
      grants: hrexec.grants.filter((g) => g.roleKey === 'hr_executive'),
    };
    const scoped = await withScope(db, scopedOnly, (s) => getEntityOverview(s, ent.id));
    expect(scoped.entity.code).toBe('SCP');
    expect(scoped.registrations).toEqual([]);
    expect(scoped.bankAccounts).toEqual([]);
  });

  it('M2: a salary bank needs the bank permission, and a move needs the destination in scope', async () => {
    const actor = await t.actor('hradmin');
    const noBank = {
      ...actor,
      grants: actor.grants.filter((g) => g.permission !== 'core.bank_account.manage'),
    };
    const ent = await entity('BNK');
    expect(
      await errorOf(
        withScope(db, noBank, (s) =>
          proposeEntityChange(s, {
            kind: 'update',
            entityId: ent.id,
            salaryBank: {
              bankName: 'Another Bank',
              ifsc: 'ANTB0000003',
              accountName: 'Review salary',
              accountNumber: NEW_ACCOUNT,
            },
          }),
        ),
      ),
    ).toBeInstanceOf(AccessDeniedError);

    const dhe = t.id('entity:DHE');
    const scopedToDhe = {
      ...actor,
      grants: [
        ...actor.grants.filter((g) => g.permission !== 'core.location.manage'),
        {
          permission: 'core.location.manage',
          scopeType: 'entity' as const,
          scopeRef: dhe,
          departmentIds: [],
          roleKey: 'hr_admin',
        },
      ],
    };
    expect(
      await errorOf(
        withScope(db, scopedToDhe, (s) =>
          proposeLocationChange(s, {
            kind: 'update',
            locationId: t.id('location:PUN-HO'),
            legalEntityId: ent.id,
          }),
        ),
      ),
    ).toBeInstanceOf(AccessDeniedError);
  });

  it('M3: the database refuses what the service would not do', async () => {
    const ent = await entity('DBG');
    const proposed = await as('hradmin', (s) =>
      proposeEntityChange(s, { kind: 'update', entityId: ent.id, city: 'Akola' }),
    );
    // Never deleted by the application role.
    expect(
      await dbMessage(as('admin', (s) => s.tx.execute(sql`delete from company_change_requests`))),
    ).toContain('permission denied');
    // A second pending change on the same record cannot be inserted, whatever checked before.
    expect(
      await dbMessage(
        db.insert(companyChangeRequests).values({
          orgId: t.orgId,
          subject: 'entity',
          kind: 'update',
          targetId: ent.id,
          label: 'Again',
          payload: {},
        }),
      ),
    ).toContain('company_change_open_target_uq');
    // An approval is decided by someone other than the proposer.
    expect(
      await dbMessage(
        db
          .update(companyChangeRequests)
          .set({ status: 'approved', decidedBy: proposed.request.createdBy })
          .where(eq(companyChangeRequests.id, proposed.request.id)),
      ),
    ).toContain('a change is approved by a second user');
    // A decided request does not change.
    await as('admin', (s) => rejectRequest(s, proposed.approvalRequestId, { comment: 'Not now' }));
    expect(
      await dbMessage(
        as('admin', (s) =>
          s.tx
            .update(companyChangeRequests)
            .set({ label: 'Edited' })
            .where(eq(companyChangeRequests.id, proposed.request.id)),
        ),
      ),
    ).toContain('a decided request does not change');
    // `closed_on` changes only under an approved close by a second user.
    expect(
      await dbMessage(
        as('admin', (s) =>
          s.tx
            .update(legalEntities)
            .set({ closedOn: '2020-01-01' })
            .where(eq(legalEntities.id, ent.id)),
        ),
      ),
    ).toContain('closed_on changes only under a close approved by a second user');
    expect(
      await dbMessage(
        as('admin', (s) =>
          s.tx
            .update(locations)
            .set({ closedOn: '2020-01-01' })
            .where(eq(locations.code, 'PUN-HO')),
        ),
      ),
    ).toContain('closed_on changes only under a close approved by a second user');
  });

  it('M4: two proposals made at the same moment for one record: one stands, the other is told so', async () => {
    const ent = await entity('CNC');
    const attempt = (city: string) =>
      as('hradmin', (s) => proposeEntityChange(s, { kind: 'update', entityId: ent.id, city }));
    const settled = await Promise.allSettled([attempt('Wardha'), attempt('Akola')]);
    const refused = settled.filter((r) => r.status === 'rejected');
    expect(settled.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect((refused[0] as PromiseRejectedResult).reason).toMatchObject({
      code: 'errors.company.changePending',
    });
    // The same for two new records with one code.
    const code = (n: string) =>
      as('hradmin', (s) =>
        proposeEntityChange(s, { ...entityInput('SAM'), legalName: `Same ${n}` }),
      );
    const both = await Promise.allSettled([code('one'), code('two')]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      (
        (both.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason as {
          code: string;
        }
      ).code,
    ).toBe('errors.company.codeTaken');
  });

  it('a delegate approves on behalf of the approver, and the change still needs two people', async () => {
    const ent = await entity('DLG');
    await as('admin', (s) =>
      createDelegation(s, {
        delegateId: t.userId('hrexec'),
        startsOn: '2020-01-01',
        endsOn: '2099-12-31',
        entityTypes: ['core.company_change'],
      }),
    );
    const proposed = await as('hradmin', (s) =>
      proposeEntityChange(s, { kind: 'update', entityId: ent.id, city: 'Gondia' }),
    );
    await as('hrexec', (s) =>
      approveRequest(s, proposed.approvalRequestId, { onBehalfOf: t.userId('admin') }),
    );
    expect(
      (await db.select().from(legalEntities).where(eq(legalEntities.id, ent.id)))[0]!.city,
    ).toBe('Gondia');
    // The proposer's own delegate cannot approve what the proposer made.
    await as('hradmin', (s) =>
      createDelegation(s, {
        delegateId: t.userId('hrexec'),
        startsOn: '2020-01-01',
        endsOn: '2099-12-31',
      }),
    );
    const own = await as('hradmin', (s) =>
      proposeEntityChange(s, { kind: 'update', entityId: ent.id, city: 'Nagpur' }),
    );
    expect(
      await errorOf(
        as('hrexec', (s) =>
          approveRequest(s, own.approvalRequestId, { onBehalfOf: t.userId('hradmin') }),
        ),
      ),
    ).toMatchObject({ code: 'errors.approvals.notAnApprover' });
    await as('hradmin', (s) => withdrawRequest(s, own.approvalRequestId));
  });

  it('a disabled login is not counted as someone who could approve', async () => {
    const before = (await as('admin', (s) => companyApprovers(s))).otherApprovers;
    expect(before).toBeGreaterThan(0);
    await db
      .update(users)
      .set({ status: 'disabled' })
      .where(eq(users.id, t.userId('hradmin')));
    try {
      expect((await as('admin', (s) => companyApprovers(s))).otherApprovers).toBe(0);
    } finally {
      await db
        .update(users)
        .set({ status: 'active' })
        .where(eq(users.id, t.userId('hradmin')));
    }
  });

  it('C2: changing a document type keeps its consent, sensitivity and other settings', async () => {
    const [stored] = await db
      .select()
      .from(documentTypes)
      .where(eq(documentTypes.key, 'identity_proof'));
    expect(stored!.consentRequired).toBe(true);
    await as('hradmin', (s) =>
      upsertDocumentType(s, {
        key: 'identity_proof',
        name: 'Identity proof (renamed)',
        allowedMediaTypes: stored!.allowedMediaTypes,
        maxSizeBytes: stored!.maxSizeBytes,
      }),
    );
    const [after] = await db
      .select()
      .from(documentTypes)
      .where(eq(documentTypes.key, 'identity_proof'));
    expect(after).toMatchObject({
      name: 'Identity proof (renamed)',
      consentRequired: true,
      consentPurpose: stored!.consentPurpose,
      consentTextVersion: stored!.consentTextVersion,
      sensitive: stored!.sensitive,
      readPermission: stored!.readPermission,
      retentionDays: stored!.retentionDays,
      expires: stored!.expires,
    });
  });

  it('M6: every document type change needs a second user; the product’s own types are never removed', async () => {
    const proposed = await as('hradmin', (s) =>
      proposeDocumentTypeChange(s, {
        kind: 'create',
        key: 'visitor_pass',
        name: 'Visitor pass',
        allowedMediaTypes: ['application/pdf'],
        maxSizeBytes: 1024 * 1024,
        consentRequired: true,
        consentPurpose: 'Keeping the visitor log',
        consentTextVersion: 'v1',
      }),
    );
    expect(
      await db.select().from(documentTypes).where(eq(documentTypes.key, 'visitor_pass')),
    ).toHaveLength(0);
    for (const key of ['employee', 'hrexec', 'interviewer']) {
      expect(
        await errorOf(
          as(key, (s) =>
            proposeDocumentTypeChange(s, {
              kind: 'create',
              key: 'other_pass',
              name: 'Other',
              allowedMediaTypes: ['application/pdf'],
              maxSizeBytes: 1024,
            }),
          ),
        ),
        key,
      ).toBeInstanceOf(AccessDeniedError);
    }
    await approve('admin', proposed.approvalRequestId);
    expect(
      await db.select().from(documentTypes).where(eq(documentTypes.key, 'visitor_pass')),
    ).toHaveLength(1);

    // A change shows what it changes; consent is kept when the change does not name it.
    const change = await as('hradmin', (s) =>
      proposeDocumentTypeChange(s, {
        kind: 'update',
        key: 'visitor_pass',
        sensitive: true,
        retentionDays: 90,
      }),
    );
    const view = (
      await as('admin', (s) => listCompanyChanges(s, { subject: 'document_type' }))
    ).find((c) => c.id === change.request.id)!;
    expect(view.preview).toEqual([
      { field: 'retentionDays', before: null, after: '90' },
      { field: 'sensitive', before: 'false', after: 'true' },
    ]);
    await approve('admin', change.approvalRequestId);
    expect(
      (await db.select().from(documentTypes).where(eq(documentTypes.key, 'visitor_pass')))[0],
    ).toMatchObject({
      sensitive: true,
      retentionDays: 90,
      shipped: false,
      // Consent was given in the first version and the change did not name it: it stays.
      consentRequired: true,
      consentPurpose: 'Keeping the visitor log',
      consentTextVersion: 'v1',
    });

    // Removed with a second approval.
    const removal = await as('hradmin', (s) =>
      proposeDocumentTypeChange(s, { kind: 'delete', key: 'visitor_pass' }),
    );
    await approve('admin', removal.approvalRequestId);
    expect(
      await db.select().from(documentTypes).where(eq(documentTypes.key, 'visitor_pass')),
    ).toHaveLength(0);

    // A type the product files under is changed, never removed.
    expect(
      await errorOf(
        as('hradmin', (s) =>
          proposeDocumentTypeChange(s, { kind: 'delete', key: 'identity_proof' }),
        ),
      ),
    ).toMatchObject({ code: 'errors.documents.typeIsProduct' });
    expect(
      await errorOf(as('hradmin', (s) => removeDocumentType(s, 'identity_proof'))),
    ).toMatchObject({
      code: 'errors.documents.typeIsProduct',
    });
    expect(
      await errorOf(
        as('hradmin', (s) =>
          proposeDocumentTypeChange(s, {
            kind: 'update',
            key: 'identity_proof',
            name: 'Identity proof (renamed)',
          }),
        ),
      ),
    ).toMatchObject({ code: 'errors.company.nothingChanged' });
  });

  it('M3: a new record is not offered twice: the same code cannot wait twice', async () => {
    const first = await as('hradmin', (s) =>
      proposeDocumentTypeChange(s, {
        kind: 'create',
        key: 'twice_pass',
        name: 'Twice',
        allowedMediaTypes: ['application/pdf'],
        maxSizeBytes: 1024,
      }),
    );
    expect(
      await errorOf(
        as('hradmin', (s) =>
          proposeDocumentTypeChange(s, {
            kind: 'create',
            key: 'twice_pass',
            name: 'Twice again',
            allowedMediaTypes: ['application/pdf'],
            maxSizeBytes: 1024,
          }),
        ),
      ),
    ).toMatchObject({ code: 'errors.company.codeTaken' });
    await as('hradmin', (s) => withdrawRequest(s, first.approvalRequestId));
  });

  it('N1: a different account that ends the same, a different PAN and a different GSTIN are each said to change', async () => {
    const ent = await entity('SAM2');
    // Another account with the same last four, with a harmless change beside it.
    const swap = await as('hradmin', (s) =>
      proposeEntityChange(s, {
        kind: 'update',
        entityId: ent.id,
        salaryBank: {
          bankName: 'Invented Bank',
          branch: 'Another branch',
          ifsc: 'INVD0000001',
          accountName: 'Review salary',
          accountNumber: '11223344554433',
        },
      }),
    );
    const view = (await as('admin', (s) => listCompanyChanges(s, { subject: 'entity' }))).find(
      (c) => c.id === swap.request.id,
    )!;
    expect(view.preview).toEqual([
      { field: 'bank.branch', before: null, after: 'Another branch' },
      { field: 'bank.accountNumber', before: 'XXXXXX4433', after: 'XXXXXX4433', sameAsShown: true },
    ]);
    await approve('admin', swap.approvalRequestId);
    const [entry] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, 'company.entity.update'), eq(auditLog.entityId, ent.id)));
    expect(entry!.after).toMatchObject({
      changes: expect.arrayContaining([
        {
          field: 'bank.accountNumber',
          before: 'XXXXXX4433',
          after: 'XXXXXX4433',
          sameAsShown: true,
        },
      ]),
    });

    // The same account again is no change; a different PAN with the same last four is one.
    expect(
      await errorOf(
        as('hradmin', (s) =>
          proposeEntityChange(s, { kind: 'update', entityId: ent.id, pan: 'ZZZZZ9999Z' }),
        ),
      ),
    ).toMatchObject({ code: 'errors.company.nothingChanged' });
    const pan = await as('hradmin', (s) =>
      proposeEntityChange(s, { kind: 'update', entityId: ent.id, pan: 'AAAAA9999Z' }),
    );
    expect(
      (await as('admin', (s) => listCompanyChanges(s, { subject: 'entity' }))).find(
        (c) => c.id === pan.request.id,
      )?.preview,
    ).toEqual([{ field: 'pan', before: 'XXXXXX999Z', after: 'XXXXXX999Z', sameAsShown: true }]);
    await as('hradmin', (s) => withdrawRequest(s, pan.approvalRequestId));

    // Two GSTINs that differ only inside the masked PAN part.
    const gst = await as('hradmin', (s) =>
      proposeEntityChange(s, {
        kind: 'update',
        entityId: ent.id,
        registrations: [{ kind: 'gst', stateCode: 'MH', registrationNumber: '27BBBBB1234A1Z5' }],
      }),
    );
    expect(
      (await as('admin', (s) => listCompanyChanges(s, { subject: 'entity' }))).find(
        (c) => c.id === gst.request.id,
      )?.preview,
    ).toEqual([
      {
        field: 'registration.gst.MH',
        before: '27XXXXXX234A1Z5',
        after: '27XXXXXX234A1Z5',
        sameAsShown: true,
      },
    ]);
    await as('hradmin', (s) => withdrawRequest(s, gst.approvalRequestId));
  });

  it('N4: a registration sent without its issuing office keeps it; an explicit null clears it', async () => {
    const ent = await entity('OFC');
    const keep = await as('hradmin', (s) =>
      proposeEntityChange(s, {
        kind: 'update',
        entityId: ent.id,
        registrations: [{ kind: 'tan', registrationNumber: 'NAGT00002B' }],
      }),
    );
    expect(
      (await as('admin', (s) => listCompanyChanges(s, { subject: 'entity' }))).find(
        (c) => c.id === keep.request.id,
      )?.preview,
    ).toEqual([{ field: 'registration.tan', before: 'NAGT00001A', after: 'NAGT00002B' }]);
    await approve('admin', keep.approvalRequestId);
    const open = () =>
      db
        .select()
        .from(legalEntityRegistrations)
        .where(
          and(
            eq(legalEntityRegistrations.legalEntityId, ent.id),
            eq(legalEntityRegistrations.kind, 'tan'),
          ),
        )
        .then((rows) => rows.filter((r) => r.effectiveTo === null));
    expect((await open())[0]).toMatchObject({
      registrationNumber: 'NAGT00002B',
      authority: 'Nagpur TDS office',
    });
    const clear = await as('hradmin', (s) =>
      proposeEntityChange(s, {
        kind: 'update',
        entityId: ent.id,
        registrations: [{ kind: 'tan', registrationNumber: 'NAGT00002B', authority: null }],
      }),
    );
    expect(
      (await as('admin', (s) => listCompanyChanges(s, { subject: 'entity' }))).find(
        (c) => c.id === clear.request.id,
      )?.preview,
    ).toEqual([{ field: 'registration.tan.authority', before: 'Nagpur TDS office', after: null }]);
    await approve('admin', clear.approvalRequestId);
    expect((await open())[0]?.authority).toBeNull();
  });

  it('N3: a delegate reads in full the change they are asked to decide; a stranger reads nothing', async () => {
    // hrexec holds the administrator's delegation for company changes (made in the delegate test).
    const ent = await entity('DLR');
    const proposed = await as('hradmin', (s) =>
      proposeEntityChange(s, {
        kind: 'update',
        entityId: ent.id,
        salaryBank: {
          bankName: 'Second Bank',
          ifsc: 'SECB0000002',
          accountName: 'Review salary',
          accountNumber: NEW_ACCOUNT,
        },
      }),
    );
    const seen = await as('hrexec', (s) => getCompanyChange(s, proposed.request.id));
    expect(seen.preview.map((c) => c.field)).toContain('bank.accountNumber');
    expect(stringify(seen)).not.toContain(NEW_ACCOUNT);
    expect(
      await errorOf(as('employee', (s) => getCompanyChange(s, proposed.request.id))),
    ).toMatchObject({
      code: 'errors.core.accessDenied',
    });
    await as('hradmin', (s) => withdrawRequest(s, proposed.approvalRequestId));
  });

  it('N5: a change is listed and read only for the kind and entity a person manages; bank rows need the bank right', async () => {
    const mine = await entity('SC1');
    const theirs = await entity('SC2');
    const change = (entityId: string) =>
      as('hradmin', (s) =>
        proposeEntityChange(s, {
          kind: 'update',
          entityId,
          salaryBank: {
            bankName: 'Second Bank',
            ifsc: 'SECB0000002',
            accountName: 'Review salary',
            accountNumber: NEW_ACCOUNT,
          },
        }),
      );
    const a = await change(mine.id);
    const b = await change(theirs.id);
    // A person with no part in these requests: not their maker, approver or delegate.
    const actor = await t.actor('interviewer');
    const grant = (permission: string, scopeRef: string | null) => ({
      permission,
      scopeType: scopeRef ? ('entity' as const) : ('all' as const),
      scopeRef,
      departmentIds: [],
      roleKey: 'test',
    });
    const scoped = (entityId: string, withBank = true) => ({
      ...actor,
      grants: [
        ...actor.grants,
        grant('core.entity.read', null),
        grant('core.entity.manage', entityId),
        ...(withBank ? [grant('core.bank_account.read', null)] : []),
      ],
    });
    const listed = await withScope(db, scoped(mine.id), (s) =>
      listCompanyChanges(s, { subject: 'entity' }),
    );
    expect(listed.map((c) => c.id)).toContain(a.request.id);
    expect(listed.map((c) => c.id)).not.toContain(b.request.id);
    // Reading the other entity's change by id is refused.
    expect(
      await errorOf(withScope(db, scoped(mine.id), (s) => getCompanyChange(s, b.request.id))),
    ).toMatchObject({ code: 'errors.core.accessDenied' });
    // Without the right to read bank accounts the bank rows are left out.
    const noBank = await withScope(db, scoped(mine.id, false), (s) =>
      listCompanyChanges(s, { subject: 'entity' }),
    );
    expect(noBank.find((c) => c.id === a.request.id)?.preview).toEqual([]);
    // Someone who only manages document types reads no entity change by id.
    const docsOnly = {
      ...actor,
      grants: [
        ...actor.grants,
        grant('core.entity.read', null),
        grant('documents.type.manage', null),
      ],
    };
    expect(
      await errorOf(withScope(db, docsOnly, (s) => getCompanyChange(s, a.request.id))),
    ).toMatchObject({ code: 'errors.core.accessDenied' });
    await as('hradmin', (s) => withdrawRequest(s, a.approvalRequestId));
    await as('hradmin', (s) => withdrawRequest(s, b.approvalRequestId));
  });

  it('N6: a seat that moves to another entity next month still counts here until then', async () => {
    const here = await entity('MVA');
    const there = await entity('MVB');
    const [seat] = await db
      .insert(positions)
      .values({ orgId: t.orgId, code: 'POS-RV02' })
      .returning({ id: positions.id });
    const version = {
      orgId: t.orgId,
      positionId: seat!.id,
      title: 'Moving seat',
      departmentId: t.id('department:ENG'),
      gradeId: t.id('grade:L5'),
    };
    await db.insert(positionVersions).values([
      {
        ...version,
        effectiveFrom: '2025-01-01',
        effectiveTo: '2025-06-30',
        legalEntityId: here.id,
      },
      { ...version, effectiveFrom: '2025-07-01', legalEntityId: there.id },
    ]);
    const onHere = (closedOn: string) =>
      closeBlockers(db, t.orgId, { kind: 'entity', id: here.id }, closedOn);
    expect((await onHere('2025-06-01')).blocking).toEqual([{ kind: 'seats', count: 1 }]);
    expect((await onHere('2025-07-01')).blocking).toEqual([]);
    expect(
      (await closeBlockers(db, t.orgId, { kind: 'entity', id: there.id }, '2025-06-01')).blocking,
    ).toEqual([{ kind: 'seats', count: 1 }]);
  });

  it('N7: the bank permission is checked for the entity the bank belongs to', async () => {
    const ent = await entity('BK7');
    const actor = await t.actor('hradmin');
    const dhe = t.id('entity:DHE');
    const bankOnlyForDhe = {
      ...actor,
      grants: [
        ...actor.grants.filter((g) => g.permission !== 'core.bank_account.manage'),
        {
          permission: 'core.bank_account.manage',
          scopeType: 'entity' as const,
          scopeRef: dhe,
          departmentIds: [],
          roleKey: 'hr_admin',
        },
      ],
    };
    expect(
      await errorOf(
        withScope(db, bankOnlyForDhe, (s) =>
          proposeEntityChange(s, {
            kind: 'update',
            entityId: ent.id,
            salaryBank: {
              bankName: 'Second Bank',
              ifsc: 'SECB0000002',
              accountName: 'Review salary',
              accountNumber: NEW_ACCOUNT,
            },
          }),
        ),
      ),
    ).toBeInstanceOf(AccessDeniedError);
  });

  it('N9: closed_on changes only to the day the approved close names, and never back to open', async () => {
    const ent = await entity('CLS');
    const close = await as('hradmin', (s) =>
      proposeEntityChange(s, { kind: 'close', entityId: ent.id, closedOn: '2025-03-31' }),
    );
    await approve('admin', close.approvalRequestId);
    const underChange = (closedOn: string | null) =>
      dbMessage(
        as('admin', async (s) => {
          await s.tx.execute(
            sql`select set_config('solarhr.company_change', ${close.request.id}, true)`,
          );
          await s.tx.update(legalEntities).set({ closedOn }).where(eq(legalEntities.id, ent.id));
        }),
      );
    const refusal = 'closed_on changes only under a close approved by a second user';
    expect(await underChange('2025-04-30')).toContain(refusal);
    expect(await underChange(null)).toContain(refusal);
  });
});
