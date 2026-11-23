import { createHash } from 'node:crypto';
import { assertDemoDatabase, getEnv } from '@solarhr/core';
import { ensureBucketCors, originOf } from '@solarhr/core/storage';
import { and, eq } from '@solarhr/db/orm';
import { orgs, rolePermissions, roles, type Database } from '@solarhr/db';
import { DEMO_ROLE_GRANTS } from './permissions';

/*
 * What a demo deployment needs on top of the normal demo seed (run by `release-run.ts` only when
 * DEMO_MODE is on): the suggestion permissions on the admin roles, and no second factor for staff
 * on the demo organisation (the "sign in as" panel starts a session without a password, and a
 * reviewer has no authenticator app). Both are idempotent and only touch the demo organisation.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:demo-mode:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

/** Gives the admin roles the suggestion permissions. Returns how many grants were added. */
export async function grantDemoPermissions(db: Database, orgId: string): Promise<number> {
  await assertDemoDatabase(db);
  let added = 0;
  for (const [roleKey, permissions] of Object.entries(DEMO_ROLE_GRANTS)) {
    const [role] = await db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, orgId), eq(roles.key, roleKey)));
    if (!role) continue;
    for (const permission of permissions) {
      const inserted = await db
        .insert(rolePermissions)
        .values({
          id: demoId(`role-permission:${roleKey}:${permission}`),
          orgId,
          roleId: role.id,
          permission,
        })
        .onConflictDoNothing()
        .returning({ id: rolePermissions.id });
      added += inserted.length;
    }
  }
  return added;
}

/** Turns off the staff second-factor requirement for the demo organisation (an organisation setting). */
export async function prepareDemoOrg(db: Database, orgId: string): Promise<void> {
  await assertDemoDatabase(db);
  await db.update(orgs).set({ requireStaffMfa: false }).where(eq(orgs.id, orgId));
}

/**
 * Lets browsers upload to the bucket from APP_URL (a CORS rule), through the storage client the app
 * already has. Idempotent and never fatal: the result is returned (and logged by the caller) so a
 * bucket that refuses the call is reported clearly without stopping a release.
 */
export async function configureBucketCors(): Promise<{
  status: 'set' | 'unchanged' | 'failed' | 'skipped';
  detail: string;
}> {
  const env = getEnv();
  const origin = originOf(env.APP_URL);
  if (!origin) return { status: 'skipped', detail: `APP_URL is not an http(s) address` };
  try {
    const status = await ensureBucketCors(
      {
        endpoint: env.S3_ENDPOINT,
        region: env.S3_REGION,
        bucket: env.S3_BUCKET,
        accessKeyId: env.S3_ACCESS_KEY_ID,
        secretAccessKey: env.S3_SECRET_ACCESS_KEY,
        forcePathStyle: env.S3_FORCE_PATH_STYLE,
      },
      origin,
    );
    return { status, detail: `bucket ${env.S3_BUCKET} allows uploads from ${origin}` };
  } catch (error) {
    const name = (error as { name?: string }).name ?? 'error';
    return {
      status: 'failed',
      detail: `the bucket refused the upload rule (${name}); set it by hand, see "Storage settings" in docs/DEPLOY.md`,
    };
  }
}
