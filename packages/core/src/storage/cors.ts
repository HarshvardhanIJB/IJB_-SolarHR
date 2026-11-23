import type * as S3Sdk from '@aws-sdk/client-s3';
import type { S3StoreConfig } from './s3';

/*
 * The bucket's browser-upload rule. Documents are uploaded from the browser straight to the bucket
 * with a signed URL, so the bucket must allow the site's own address (CORS). A hosted deployment sets
 * it from the release step, once, for APP_URL: no command-line tool for the owner. The rule is
 * identified by an id so a repeat run changes nothing and a bucket's other rules are kept.
 */

export const CORS_RULE_ID = 'solarhr-app';

export interface CorsRule {
  ID?: string;
  AllowedOrigins: string[];
  AllowedMethods: string[];
  AllowedHeaders?: string[];
  ExposeHeaders?: string[];
  MaxAgeSeconds?: number;
}

/** The rule for one origin (scheme, host and port of APP_URL, no path). */
export function appCorsRule(origin: string): CorsRule {
  return {
    ID: CORS_RULE_ID,
    AllowedOrigins: [origin],
    AllowedMethods: ['GET', 'PUT', 'HEAD'],
    AllowedHeaders: ['*'],
    ExposeHeaders: ['ETag'],
    MaxAgeSeconds: 3000,
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The rules after adding ours (replacing an earlier one of ours), and whether anything changed. */
export function mergeCorsRules(
  existing: CorsRule[],
  origin: string,
): { rules: CorsRule[]; changed: boolean } {
  const ours = appCorsRule(origin);
  const current = existing.find((rule) => rule.ID === CORS_RULE_ID);
  if (current && same(normalise(current), normalise(ours)))
    return { rules: existing, changed: false };
  return { rules: [...existing.filter((rule) => rule.ID !== CORS_RULE_ID), ours], changed: true };
}

function normalise(rule: CorsRule) {
  return {
    ID: rule.ID,
    AllowedOrigins: [...rule.AllowedOrigins].sort(),
    AllowedMethods: [...rule.AllowedMethods].sort(),
    AllowedHeaders: [...(rule.AllowedHeaders ?? [])].sort(),
    ExposeHeaders: [...(rule.ExposeHeaders ?? [])].sort(),
    MaxAgeSeconds: rule.MaxAgeSeconds ?? 0,
  };
}

/** `https://host[:port]` of an address, or null when it is not an http(s) address. */
export function originOf(address: string): string | null {
  try {
    const url = new URL(address);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null;
  } catch {
    return null;
  }
}

/**
 * Makes sure the bucket allows browser uploads from `origin`. Returns `set` or `unchanged`; throws
 * when the storage refuses the call (callers report it and carry on).
 */
export async function ensureBucketCors(
  config: S3StoreConfig,
  origin: string,
): Promise<'set' | 'unchanged'> {
  const sdk: typeof S3Sdk = await import('@aws-sdk/client-s3');
  const client = new sdk.S3Client({
    region: config.region,
    endpoint: config.endpoint,
    forcePathStyle: config.forcePathStyle,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  let existing: CorsRule[] = [];
  try {
    const result = await client.send(new sdk.GetBucketCorsCommand({ Bucket: config.bucket }));
    existing = (result.CORSRules ?? []) as CorsRule[];
  } catch (error) {
    // No rules yet is the normal first state.
    if ((error as { name?: string }).name !== 'NoSuchCORSConfiguration') throw error;
  }
  const { rules, changed } = mergeCorsRules(existing, origin);
  if (!changed) return 'unchanged';
  await client.send(
    new sdk.PutBucketCorsCommand({
      Bucket: config.bucket,
      CORSConfiguration: { CORSRules: rules },
    }),
  );
  return 'set';
}
