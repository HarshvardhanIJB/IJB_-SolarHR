import { channelVariables, crossChecks, envSchema, mergeEnvSource } from './env';
import { mailTransportFactory, type MailTransportFactory } from './notifications/config';

/*
 * Fail fast, and say why. A deployment with a missing or malformed variable used to start, show as
 * "Active" and print a stack trace per request. `checkConfig` lists exactly which variables are
 * missing or malformed (never their values), `exitOnBadConfig` prints that as one plain block and
 * exits non-zero, so the host marks the deployment failed instead of serving a half-working site.
 * Used at the start of the web server, the worker and the release step.
 */

export interface ConfigProblem {
  name: string;
  kind: 'missing' | 'malformed';
  /** What is expected, in words. Never contains the value. */
  expected: string;
}

const EXPECTED: Record<string, string> = {
  NODE_ENV: 'development, test or production',
  APP_URL: 'the site’s own address, https://… (type it as the literal address, not a reference)',
  DATABASE_URL:
    'a postgres://… address (on Railway the reference ${{Postgres.DATABASE_URL}}; the name before the dot must match the database service exactly, capitals included)',
  S3_ENDPOINT: 'the bucket’s address, https://… (on Railway ${{Bucket.ENDPOINT}})',
  S3_REGION: 'the bucket’s region (on Railway ${{Bucket.REGION}})',
  S3_BUCKET: 'the bucket’s name (on Railway ${{Bucket.BUCKET}})',
  S3_ACCESS_KEY_ID: 'the bucket’s access key (on Railway ${{Bucket.ACCESS_KEY_ID}})',
  S3_SECRET_ACCESS_KEY: 'the bucket’s secret key (on Railway ${{Bucket.SECRET_ACCESS_KEY}})',
  S3_FORCE_PATH_STYLE: 'true or false (false for a Railway bucket)',
  BETTER_AUTH_SECRET: 'a secret of at least 32 characters (openssl rand -base64 32)',
  AUTH_ORG_SLUG: 'the organisation’s short name, e.g. demo',
  FIELD_ENCRYPTION_KEYS:
    'one or more entries keyId:base64key separated by commas, each key 32 bytes in base64 (44 characters), e.g. k1:<output of openssl rand -base64 32>. Check for a stray quote at either end or a missing $ in a reference',
  BLIND_INDEX_KEY: 'a secret of at least 40 characters (openssl rand -base64 32)',
  WORKER_WAKE_TOKEN:
    'a secret of at least 16 characters (openssl rand -hex 24), the same on web and worker',
  WORKER_URL:
    'the worker’s private address, http://… (on Railway http://${{worker.RAILWAY_PRIVATE_DOMAIN}}:8080)',
  SITE_PASSWORD: 'at least 8 characters',
  SETUP_CODE:
    'a one-time code of at least 32 characters (openssl rand -base64 32), only until the setup screen has been used',
  QUIET_IDLE_MINUTES: 'a whole number of minutes, 1 to 240',
  WORKER_PORT: 'a port number, 1 to 65535',
  DEMO_MODE: 'true or false',
  BACKUP_ENCRYPTION_KEY:
    'the backup key, 32 bytes in base64 (44 characters): openssl rand -base64 32, optionally with an id before a colon (k1:…). Keep a copy outside the host; without it no backup can be read',
  BACKUP_S3_ENDPOINT:
    'the second bucket’s address, https://… (give all five BACKUP_S3_* values or none)',
  BACKUP_S3_REGION: 'the second bucket’s region (give all five BACKUP_S3_* values or none)',
  BACKUP_S3_BUCKET: 'the second bucket’s name (give all five BACKUP_S3_* values or none)',
  BACKUP_S3_ACCESS_KEY_ID:
    'the second bucket’s access key (give all five BACKUP_S3_* values or none)',
  BACKUP_S3_SECRET_ACCESS_KEY:
    'the second bucket’s secret key (give all five BACKUP_S3_* values or none)',
  BACKUP_S3_FORCE_PATH_STYLE: 'true or false',
  PG_BIN_DIR: 'a folder, e.g. /usr/lib/postgresql/17/bin',
  QUIET_WHEN_IDLE: 'true or false',
  SMTP_HOST: 'the mail server’s name (give SMTP_HOST, USER, PASSWORD and FROM together or none)',
  SMTP_PORT: 'a port number, 1 to 65535',
  SMTP_USER: 'the mail account’s name (give all four SMTP values or none)',
  SMTP_PASSWORD: 'the mail account’s password (give all four SMTP values or none)',
  SMTP_FROM: 'the sending e-mail address (give all four SMTP values or none)',
  SMS_GATEWAY_URL: 'the SMS gateway’s https://… address (with SMS_GATEWAY_AUTH_VALUE, or neither)',
  SMS_GATEWAY_AUTH_HEADER: 'a header name: letters, digits and hyphens',
  SMS_GATEWAY_AUTH_VALUE: 'the SMS gateway’s key (with SMS_GATEWAY_URL, or neither)',
  SMS_GATEWAY_SUCCESS:
    'what an accepting reply looks like: id:<place>, equals:<place>=<value> or text:<word>',
  SMS_GATEWAY_BODY: 'json or form',
  WHATSAPP_GATEWAY_URL:
    'the WhatsApp gateway’s https://… address (with WHATSAPP_GATEWAY_AUTH_VALUE, or neither)',
  WHATSAPP_GATEWAY_AUTH_HEADER: 'a header name: letters, digits and hyphens',
  WHATSAPP_GATEWAY_AUTH_VALUE: 'the WhatsApp gateway’s key (with WHATSAPP_GATEWAY_URL, or neither)',
  WHATSAPP_GATEWAY_SUCCESS:
    'what an accepting reply looks like: id:<place>, equals:<place>=<value> or text:<word>',
  WHATSAPP_GATEWAY_BODY: 'json, form or whatsapp-template',
  MICROSOFT_TENANT_ID:
    'the Microsoft 365 directory (tenant) id or domain (give all three MICROSOFT_* values or none)',
  MICROSOFT_CLIENT_ID: 'the Microsoft app’s client id (give all three MICROSOFT_* values or none)',
  MICROSOFT_CLIENT_SECRET:
    'the Microsoft app’s client secret (give all three MICROSOFT_* values or none)',
};

const generic = (name: string) => EXPECTED[name] ?? 'see .env.deploy.example';

/** A value that still carries a reference's marks, or whose address has no host. Never printed. */
export function looksUnresolved(value: string): boolean {
  if (/\$\{|\{\{|\}\}/.test(value)) return true;
  if (/(^|[^A-Za-z0-9])undefined([^A-Za-z0-9]|$)/i.test(value)) return true;
  // An address with an empty host: http://:8080, https:///path, postgres://user:pw@:5432/db
  return /^[a-z][a-z0-9+.-]*:\/\/([^/@]*@)?(:\d*)?(\/|$)/i.test(value);
}

/** Each field-encryption key must be a 32-byte base64 value; says which entry is wrong, never its value. */
function keyringProblem(value: string): string | null {
  const parts = value.split(',');
  for (const [index, part] of parts.entries()) {
    const separator = part.indexOf(':');
    const keyId = separator < 1 ? '' : part.slice(0, separator).trim();
    const key = separator < 0 ? '' : part.slice(separator + 1).trim();
    if (!/^[A-Za-z0-9_-]+$/.test(keyId))
      return `entry ${index + 1} has no valid key id before the ":"`;
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(key)) {
      return `the key in entry ${index + 1} is not plain base64 (stray quote, space or character?)`;
    }
    if (Buffer.from(key, 'base64').length !== 32) {
      return `the key in entry ${index + 1} must decode to 32 bytes`;
    }
  }
  return null;
}

/** The variables of a deployment that are missing or malformed, by name. Empty when all is well. */
export function checkConfig(
  source: Record<string, string | undefined> = process.env,
): ConfigProblem[] {
  const merged = mergeEnvSource(source);
  const problems = new Map<string, ConfigProblem>();
  const add = (problem: ConfigProblem) => {
    if (!problems.has(problem.name)) problems.set(problem.name, problem);
  };

  // What the schema knows: anything not shaped right.
  const result = envSchema.safeParse(merged);
  if (!result.success) {
    for (const issue of result.error.issues) {
      const name = String(issue.path[0] ?? '');
      if (!name) continue;
      add({
        name,
        kind: merged[name] === undefined ? 'missing' : 'malformed',
        expected: generic(name),
      });
    }
  }
  // A value that looks like a Railway reference that did not resolve, or has a stray quote, is named
  // in words (never printed). A reference only works when the name before the dot is the service's
  // exact name on the project canvas.
  for (const name of Object.keys(envSchema.shape)) {
    const value = merged[name];
    if (value === undefined) continue;
    if (looksUnresolved(value)) {
      problems.set(name, {
        name,
        kind: 'malformed',
        expected: `${generic(name)}. This looks like a Railway reference that did not resolve (an empty host, "undefined" or a leftover "{{" or "\${"): check the service name, which must be exactly the name shown on the project canvas, capitals included, or paste the literal value instead`,
      });
    } else if (/^["'`]|["'`]$/.test(value)) {
      add({
        name,
        kind: 'malformed',
        expected: `${generic(name)}. The value starts or ends with a quote character: remove it`,
      });
    }
  }
  if (merged['FIELD_ENCRYPTION_KEYS'] && !problems.has('FIELD_ENCRYPTION_KEYS')) {
    const reason = keyringProblem(merged['FIELD_ENCRYPTION_KEYS']);
    if (reason) {
      add({
        name: 'FIELD_ENCRYPTION_KEYS',
        kind: 'malformed',
        expected: `${generic('FIELD_ENCRYPTION_KEYS')}. Problem: ${reason}`,
      });
    }
  }
  if (result.success) {
    for (const issue of crossChecks(result.data)) {
      add({
        name: issue.name,
        kind: 'missing',
        expected: `${generic(issue.name)} (${issue.message})`,
      });
    }
  }
  return [...problems.values()];
}

/** The block printed when configuration is wrong. Plain text, one variable per line, no values. */
export function formatConfigProblems(problems: ConfigProblem[], who: string): string {
  const lines = problems.map((p) => `  - ${p.name}: ${p.kind}. Expected: ${p.expected}`);
  return [
    '',
    `================ SolarHR ${who} cannot start: configuration problem ================`,
    `${problems.length} variable${problems.length === 1 ? ' is' : 's are'} missing or malformed (values are never shown):`,
    ...lines,
    '',
    "What to do: set them on this service's Variables tab and deploy the change",
    '(Railway keeps variable changes staged until you press Deploy). See docs/DEPLOY.md.',
    '=====================================================================================',
    '',
  ].join('\n');
}

export type ExternalChannelName = 'email' | 'sms' | 'whatsapp';

/** A real site: production, and not a demo (whose messages stay in an in-memory outbox). */
const isRealSite = (merged: Record<string, string>) =>
  merged['NODE_ENV'] === 'production' && merged['DEMO_MODE'] !== 'true';

/**
 * The message channels this deployment cannot send on, by name: those whose variables are not set,
 * and e-mail also while this version has no mail library.
 */
export function missingChannels(
  source: Record<string, string | undefined> = process.env,
  factory: MailTransportFactory = mailTransportFactory,
): ExternalChannelName[] {
  const merged = mergeEnvSource(source);
  if (!isRealSite(merged)) return [];
  const [email, sms, whatsapp] = channelVariables.map((group) =>
    group.every((name) => merged[name] !== undefined),
  );
  return [
    ...(email && factory ? [] : (['email'] as const)),
    ...(sms ? [] : (['sms'] as const)),
    ...(whatsapp ? [] : (['whatsapp'] as const)),
  ];
}

/**
 * The channels a message written by hand cannot go on. A real SMS or WhatsApp gateway takes only
 * registered templates, so on a real site such a message has e-mail or nothing.
 */
export function channelsRefusingFreeText(
  source: Record<string, string | undefined> = process.env,
  factory: MailTransportFactory = mailTransportFactory,
): ExternalChannelName[] {
  if (!isRealSite(mergeEnvSource(source))) return [];
  return [...new Set([...missingChannels(source, factory), 'sms', 'whatsapp'] as const)];
}

/** One line naming the missing channels and what that means, or null when none is missing. */
export function missingChannelsLine(
  who: string,
  source: Record<string, string | undefined> = process.env,
): string | null {
  const missing = missingChannels(source);
  if (missing.length === 0) return null;
  return `[${who}] not set up on this site: ${missing.join(', ')}. Staff sign in with password and authenticator app; phone codes are refused in words; messages on these channels wait three days and are then marked not sent, never "sent".`;
}

/** Prints the block and exits with status 1 when the configuration is wrong; returns when it is fine. */
export function exitOnBadConfig(
  who: string,
  source: Record<string, string | undefined> = process.env,
): void {
  const problems = checkConfig(source);
  if (problems.length === 0) {
    const channels = missingChannelsLine(who, source);
    if (channels) console.warn(channels);
    return;
  }
  console.error(formatConfigProblems(problems, who));
  process.exit(1);
}

/** Prints one plain line and exits non-zero, so the host restarts the process instead of leaving a dead server up. */
export function stopProcess(line: string): never {
  console.error(line);
  process.exit(1);
}
