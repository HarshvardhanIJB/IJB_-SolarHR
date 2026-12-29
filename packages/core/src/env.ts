import { z } from 'zod';
import { SUCCESS_RULE } from './notifications/gateway-reply';

/**
 * The only place that reads process.env. Everything else calls getEnv().
 * Keep .env.example in sync with this schema.
 */
const flag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']),
  APP_URL: z.url(),
  DATABASE_URL: z
    .string()
    .refine((value) => /^postgres(ql)?:\/\//.test(value), 'must be a postgres:// connection URL'),
  S3_ENDPOINT: z.url(),
  S3_REGION: z.string().min(1),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  /** Address browsers use for signed upload/download URLs when it differs from S3_ENDPOINT. */
  S3_PUBLIC_ENDPOINT: z.url().optional(),
  S3_FORCE_PATH_STYLE: z.enum(['true', 'false']).transform((value) => value === 'true'),
  /** Signs and encrypts Better Auth cookies and TOTP secrets. At least 32 characters. */
  BETTER_AUTH_SECRET: z.string().min(32),
  /** Org whose users this deployment authenticates (candidates sign up into it). */
  AUTH_ORG_SLUG: z.string().min(1),
  /**
   * Field-encryption keyring: comma-separated `keyId:base64(32 bytes)`. The first key encrypts;
   * all keys decrypt, so rotation is: prepend a new key, re-encrypt, then drop the old one.
   */
  FIELD_ENCRYPTION_KEYS: z
    .string()
    .regex(/^[A-Za-z0-9_-]+:[A-Za-z0-9+/=]+(,[A-Za-z0-9_-]+:[A-Za-z0-9+/=]+)*$/, 'keyId:base64,…'),
  /** HMAC key (base64, 32 bytes) for blind indexes. Changing it requires re-indexing. */
  BLIND_INDEX_KEY: z.string().min(40),
  /** Password given to seeded demo users. Development only; seed refuses to run in production. */
  SEED_PASSWORD: z.string().min(12).optional(),
  /** `true` makes the S3 storage test fail instead of skipping when MinIO is unreachable. */
  TEST_REQUIRE_STORAGE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  /** `true` makes database-backed tests fail instead of skipping when Postgres is unreachable. */
  TEST_REQUIRE_DB: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  /**
   * Dev-site switch (off by default): the worker and the web app go quiet when nobody is using the
   * site, so a host that sleeps idle services can sleep them. See docs/DEPLOY.md.
   */
  QUIET_WHEN_IDLE: flag,
  /** Minutes the worker keeps working after the last "someone is here" call. */
  QUIET_IDLE_MINUTES: z.coerce.number().int().min(1).max(240).default(5),
  /** Where the web app reaches the worker's wake endpoint, e.g. http://worker.railway.internal:8080. */
  WORKER_URL: z.url().optional(),
  /** Shared secret for the wake call (web → worker). At least 16 characters. */
  WORKER_WAKE_TOKEN: z.string().min(16).optional(),
  /** Port of the worker's wake and health endpoint (only listening when QUIET_WHEN_IDLE is true). */
  WORKER_PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  /**
   * Demo mode (off by default): banner, codes shown on screen, "sign in as" panel, suggestions.
   * For a hosted dev site with invented data only. See docs/DEPLOY.md.
   */
  DEMO_MODE: flag,
  /**
   * One-time setup code of a real site: the setup screen (/setup) asks for it before it creates the
   * first organisation and administrator. Useless after setup; delete the variable then.
   */
  SETUP_CODE: z.string().min(32).optional(),
  /** When set, the whole site asks for this password once, before any page or API route. */
  SITE_PASSWORD: z.string().min(8).optional(),
  /**
   * Nightly backup (WP-64): the key that seals each dump before it leaves the worker (base64, 32 bytes; `id:base64` entries
   * separated by commas, the first seals and the others still open older backups). Kept outside the database on purpose. Without it a real site has no backup and says so.
   */
  BACKUP_ENCRYPTION_KEY: z
    .string()
    .regex(
      /^([A-Za-z0-9_-]{1,32}:)?[A-Za-z0-9+/]{43}=(,([A-Za-z0-9_-]{1,32}:)?[A-Za-z0-9+/]{43}=)*$/,
      'keyId:base64 (32 bytes), or just base64; more keys separated by commas',
    )
    .optional(),
  /** A second bucket for dumps and uploaded documents (all five BACKUP_S3_* values together, or none). */
  BACKUP_S3_ENDPOINT: z.url().optional(),
  BACKUP_S3_REGION: z.string().min(1).optional(),
  BACKUP_S3_BUCKET: z.string().min(1).optional(),
  BACKUP_S3_ACCESS_KEY_ID: z.string().min(1).optional(),
  BACKUP_S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  BACKUP_S3_FORCE_PATH_STYLE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  /** Folder holding pg_dump and pg_restore (version 17), when they are not on the PATH. */
  PG_BIN_DIR: z.string().min(1).optional(),
  /*
   * Message delivery (docs/DEPLOY.md). Keys and passwords live only here: never in the database,
   * a log or an error. TLS is always required and checked; there is no switch for that.
   */
  /** E-mail by SMTP submission: give all of HOST, USER, PASSWORD and FROM, or none. */
  SMTP_HOST: z.string().min(1).optional(),
  /** 465 is TLS from the start; any other port must offer STARTTLS. */
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_USER: z.string().min(1).optional(),
  SMTP_PASSWORD: z.string().min(1).optional(),
  SMTP_FROM: z.email().optional(),
  /** SMS gateway: give URL (https) and AUTH_VALUE, or neither. */
  SMS_GATEWAY_URL: z.url({ protocol: /^https$/ }).optional(),
  SMS_GATEWAY_AUTH_HEADER: z
    .string()
    .regex(/^[A-Za-z0-9-]+$/)
    .default('Authorization'),
  SMS_GATEWAY_AUTH_VALUE: z.string().min(1).optional(),
  SMS_GATEWAY_BODY: z.enum(['json', 'form']).default('json'),
  /** What an accepting reply looks like (docs/DEPLOY.md); the shape has a default. */
  SMS_GATEWAY_SUCCESS: z.string().regex(SUCCESS_RULE).optional(),
  /** WhatsApp gateway: the same, with one more body shape. */
  WHATSAPP_GATEWAY_URL: z.url({ protocol: /^https$/ }).optional(),
  WHATSAPP_GATEWAY_AUTH_HEADER: z
    .string()
    .regex(/^[A-Za-z0-9-]+$/)
    .default('Authorization'),
  WHATSAPP_GATEWAY_AUTH_VALUE: z.string().min(1).optional(),
  WHATSAPP_GATEWAY_BODY: z.enum(['json', 'form', 'whatsapp-template']).default('json'),
  WHATSAPP_GATEWAY_SUCCESS: z.string().regex(SUCCESS_RULE).optional(),
  /**
   * The Microsoft app that writes people's own items into their Microsoft 365 calendar: give all
   * three, or none. Never stored, logged or shown.
   */
  MICROSOFT_TENANT_ID: z
    .string()
    .max(253)
    // The directory's id, or one of its domain names: one path segment of the sign-in address.
    .regex(/^[A-Za-z0-9]+([.-][A-Za-z0-9]+)*$/)
    .optional(),
  MICROSOFT_CLIENT_ID: z.string().min(1).optional(),
  MICROSOFT_CLIENT_SECRET: z.string().min(1).optional(),
});

export type Env = z.infer<typeof envSchema>;

/** Rules that span several variables; applied by parseEnv and the configuration check. */
export function crossChecks(env: Env): { name: string; message: string }[] {
  const problems: { name: string; message: string }[] = [];
  if (env.QUIET_WHEN_IDLE && !env.WORKER_WAKE_TOKEN) {
    problems.push({
      name: 'WORKER_WAKE_TOKEN',
      message: 'required when QUIET_WHEN_IDLE is true',
    });
  }
  if (env.WORKER_URL && !env.WORKER_WAKE_TOKEN) {
    problems.push({ name: 'WORKER_WAKE_TOKEN', message: 'required when WORKER_URL is set' });
  }
  const second = [
    'BACKUP_S3_ENDPOINT',
    'BACKUP_S3_REGION',
    'BACKUP_S3_BUCKET',
    'BACKUP_S3_ACCESS_KEY_ID',
    'BACKUP_S3_SECRET_ACCESS_KEY',
  ] as const;
  const given = second.filter((name) => env[name] !== undefined);
  if (given.length > 0 && given.length < second.length) {
    for (const name of second.filter((n) => env[n] === undefined)) {
      problems.push({ name, message: 'required when another BACKUP_S3_* value is set' });
    }
  }
  for (const group of [...channelVariables, calendarVariables]) {
    const set = group.filter((name) => env[name] !== undefined);
    if (set.length === 0 || set.length === group.length) continue;
    for (const name of group.filter((n) => env[n] === undefined)) {
      problems.push({ name, message: `required when ${set.join(' or ')} is set` });
    }
  }
  return problems;
}

/** The Microsoft calendar app's variables, given together or not at all. */
export const calendarVariables = [
  'MICROSOFT_TENANT_ID',
  'MICROSOFT_CLIENT_ID',
  'MICROSOFT_CLIENT_SECRET',
] as const;

/** Per channel, the variables that are given together or not at all. */
export const channelVariables = [
  ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD', 'SMTP_FROM'],
  ['SMS_GATEWAY_URL', 'SMS_GATEWAY_AUTH_VALUE'],
  ['WHATSAPP_GATEWAY_URL', 'WHATSAPP_GATEWAY_AUTH_VALUE'],
] as const;

// Local-development values that match docker-compose.yml. Never applied in production.
const developmentDefaults = {
  APP_URL: 'http://localhost:3000',
  DATABASE_URL: 'postgres://solarhr:solarhr@localhost:5433/solarhr',
  S3_ENDPOINT: 'http://localhost:9000',
  S3_REGION: 'us-east-1',
  S3_BUCKET: 'solarhr-dev',
  S3_ACCESS_KEY_ID: 'solarhr',
  S3_SECRET_ACCESS_KEY: 'solarhr-dev-secret',
  S3_FORCE_PATH_STYLE: 'true',
  // Development-only secrets. Production has no defaults, so these can never be used there.
  BETTER_AUTH_SECRET: 'dev-only-better-auth-secret-not-for-production',
  AUTH_ORG_SLUG: 'demo',
  FIELD_ENCRYPTION_KEYS: 'dev1:tCS9NvKXLackOtyct/Ub87zatJyR6D/tda3YuWIF6U0=',
  BLIND_INDEX_KEY: 'PEN5ony641ZwOswHoeRTpLo1URARke0X7U/wue/LaFU=',
  SEED_PASSWORD: 'solarhr-demo-password',
} as const;

/** The variables as the schema sees them: development defaults outside production, empty values dropped. */
export function mergeEnvSource(source: Record<string, string | undefined>): Record<string, string> {
  const nodeEnv = source.NODE_ENV || 'development';
  const defaults = nodeEnv === 'production' ? {} : developmentDefaults;
  const merged: Record<string, string> = { ...defaults, NODE_ENV: nodeEnv };
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && value !== '') merged[key] = value;
  }
  return merged;
}

export function parseEnv(source: Record<string, string | undefined>): Env {
  const merged = mergeEnvSource(source);
  const result = envSchema.safeParse(merged);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${problems}\nSee .env.example.`);
  }
  const crossProblems = crossChecks(result.data);
  if (crossProblems.length) {
    throw new Error(
      `Invalid environment configuration:\n${crossProblems.map((p) => `  - ${p.name}: ${p.message}`).join('\n')}\nSee .env.example.`,
    );
  }
  return result.data;
}

let cached: Env | undefined;

export function getEnv(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}

export function resetEnvCache(): void {
  cached = undefined;
}
