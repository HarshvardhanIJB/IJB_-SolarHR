import { createHash, timingSafeEqual } from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
import { and, eq, sql } from '@solarhr/db/orm';
import {
  accounts,
  legalEntities,
  orgs,
  roleAssignments,
  roles,
  users,
  type Database,
} from '@solarhr/db';
import { businessDate, systemActor } from '../access/actor';
import { writeAudit } from '../audit/audit';
import { defaultAuthPolicy, PHONE_E164 } from '../auth/auth';
import { databaseHoldsData, isDemoDatabase } from '../auth/demo-marker';
import type { FieldCipher } from '../crypto/field-cipher';
import { isValidSensitive, normalizeSensitive, sealSensitive } from '../crypto/sensitive';
import { ConflictError, ValidationError } from '../errors';
import {
  applyReferenceForRealSite,
  type ReferenceData,
  type ReferenceResult,
} from '../reference/index';

/*
 * First run of a real site: the setup screen (/setup) makes the first organisation, its first legal
 * entity and the first administrator, and applies every module's reference data, in ONE
 * transaction under an advisory lock, so it either all happens or nothing does.
 *
 * It is open only while the database holds no organisation, person or login, and only with the
 * one-time code from the SETUP_CODE variable. It refuses demo mode and a database marked as a demo.
 * The administrator's password is typed in the browser; only its hash is stored. The organisation
 * requires a second factor for staff, so the first sign-in is held at enrolment.
 *
 * Who appoints the next administrator is the owner's open question: nothing here does it.
 */

const SETUP_LOCK = 'solarhr:first-run-setup';

/** Indian state and union territory codes are two capital letters (MH, GJ, …). */
const STATE_CODE = /^[A-Z]{2}$/;
const PINCODE = /^[1-9]\d{5}$/;
const ENTITY_CODE = /^[A-Z0-9][A-Z0-9-]{0,15}$/;

export interface SetupInput {
  organisationName: string;
  entity: {
    code: string;
    legalName: string;
    pan: string;
    addressLine1: string;
    city: string;
    stateCode: string;
    pincode: string;
  };
  administrator: {
    name: string;
    email: string;
    phoneNumber?: string | null | undefined;
    password: string;
  };
}

export interface SetupOptions {
  /** AUTH_ORG_SLUG: the organisation this deployment signs people in to. */
  slug: string;
  cipher: FieldCipher;
  modules: readonly ReferenceData[];
  /** DEMO_MODE: setup refuses it. */
  demoMode: boolean;
  timezone?: string;
}

export interface SetupResult {
  orgId: string;
  userId: string;
  reference: ReferenceResult;
}

/** True while a real site has not been set up: no organisation, person or login, not a demo. */
export async function isSetupOpen(db: Database, options: { demoMode: boolean }): Promise<boolean> {
  if (options.demoMode) return false;
  if (await isDemoDatabase(db)) return false;
  return !(await databaseHoldsData(db));
}

/** Compares a typed setup code with the configured one in constant time (by their hashes). */
export function setupCodeMatches(typed: string, configured: string | undefined): boolean {
  if (!configured) return false;
  const a = createHash('sha256').update(typed, 'utf8').digest();
  const b = createHash('sha256').update(configured, 'utf8').digest();
  return timingSafeEqual(a, b);
}

/** The field errors of a setup form, as translation keys by field. Empty when it can be used. */
export function validateSetupInput(input: SetupInput): Record<string, string> {
  const errors: Record<string, string> = {};
  const text = (value: string, max = 200) => value.trim().length > 0 && value.trim().length <= max;
  if (!text(input.organisationName)) errors['organisationName'] = 'errors.setup.required';
  if (!ENTITY_CODE.test(input.entity.code.trim().toUpperCase()))
    errors['entity.code'] = 'errors.setup.entityCode';
  if (!text(input.entity.legalName)) errors['entity.legalName'] = 'errors.setup.required';
  if (!isValidSensitive('pan', normalizeSensitive('pan', input.entity.pan)))
    errors['entity.pan'] = 'errors.setup.pan';
  if (!text(input.entity.addressLine1, 300))
    errors['entity.addressLine1'] = 'errors.setup.required';
  if (!text(input.entity.city)) errors['entity.city'] = 'errors.setup.required';
  if (!STATE_CODE.test(input.entity.stateCode.trim().toUpperCase()))
    errors['entity.stateCode'] = 'errors.setup.stateCode';
  if (!PINCODE.test(input.entity.pincode.trim())) errors['entity.pincode'] = 'errors.setup.pincode';
  if (!text(input.administrator.name)) errors['administrator.name'] = 'errors.setup.required';
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(input.administrator.email.trim()))
    errors['administrator.email'] = 'errors.core.user.email';
  const phone = input.administrator.phoneNumber?.trim();
  if (phone && !PHONE_E164.test(phone))
    errors['administrator.phoneNumber'] = 'errors.core.user.phone';
  if (input.administrator.password.length < defaultAuthPolicy.minPasswordLength)
    errors['administrator.password'] = 'errors.setup.passwordLength';
  return errors;
}

/**
 * Creates the organisation, the first legal entity and the first administrator, and applies all
 * reference data. Throws ConflictError('errors.setup.done') when the database already holds an
 * organisation, a person or a login (a second run, or a database with an administrator), and
 * ConflictError('errors.setup.demo') in demo mode or on a database marked as a demo.
 */
export async function runSetup(
  db: Database,
  input: SetupInput,
  options: SetupOptions,
): Promise<SetupResult> {
  if (options.demoMode) throw new ConflictError('errors.setup.demo');
  const errors = validateSetupInput(input);
  if (Object.keys(errors).length > 0) throw new ValidationError('errors.setup.invalid');
  const passwordHash = await hashPassword(input.administrator.password);
  const timezone = options.timezone ?? 'Asia/Kolkata';

  return db.transaction(async (tx) => {
    const trusted = tx as unknown as Database;
    // One setup at a time; the second waits here and then finds the first one's organisation.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${SETUP_LOCK}))`);
    if (await isDemoDatabase(trusted)) throw new ConflictError('errors.setup.demo');
    if (await databaseHoldsData(trusted)) throw new ConflictError('errors.setup.done');

    const [org] = await tx
      .insert(orgs)
      .values({
        slug: options.slug,
        name: input.organisationName.trim(),
        timezone,
        requireStaffMfa: true,
        requireVerifiedRules: true,
      })
      .returning({ id: orgs.id });
    const orgId = org!.id;

    const pan = await sealSensitive(options.cipher, {
      orgId,
      kind: 'pan',
      purpose: 'legal_entities.pan',
      value: input.entity.pan,
    });
    const [entity] = await tx
      .insert(legalEntities)
      .values({
        orgId,
        code: input.entity.code.trim().toUpperCase(),
        legalName: input.entity.legalName.trim(),
        panEnc: pan.enc,
        panBidx: pan.bidx,
        panLast4: pan.last4,
        addressLine1: input.entity.addressLine1.trim(),
        city: input.entity.city.trim(),
        stateCode: input.entity.stateCode.trim().toUpperCase(),
        pincode: input.entity.pincode.trim(),
      })
      .returning({ id: legalEntities.id });

    const reference = await applyReferenceForRealSite(trusted, orgId, options.modules, 'setup');

    const phone = input.administrator.phoneNumber?.trim() || null;
    const [user] = await tx
      .insert(users)
      .values({
        orgId,
        name: input.administrator.name.trim(),
        email: input.administrator.email.trim().toLowerCase(),
        emailVerified: true,
        phoneNumber: phone,
        // Typed on the setup screen, not proved by a code: unverified until the person confirms it.
        phoneNumberVerified: false,
        userType: 'staff',
      })
      .returning({ id: users.id });
    const userId = user!.id;
    await tx.insert(accounts).values({
      orgId,
      userId,
      accountId: userId,
      providerId: 'credential',
      password: passwordHash,
    });
    const [adminRole] = await tx
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, orgId), eq(roles.key, 'admin')));
    if (!adminRole) throw new Error('Reference data did not create the administrator role');
    await tx.insert(roleAssignments).values({
      orgId,
      userId,
      roleId: adminRole.id,
      scopeType: 'all',
      effectiveFrom: businessDate(timezone),
    });

    // One entry for the whole setup; names and numbers are not repeated in it.
    await writeAudit(tx, systemActor(orgId), {
      action: 'setup.completed',
      entityType: 'core.org',
      entityId: orgId,
      metadata: {
        legalEntityId: entity!.id,
        administratorId: userId,
        referenceItems: reference.applied.length,
      },
    });
    return { orgId, userId, reference };
  });
}
