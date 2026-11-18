import { z } from 'zod';

/**
 * The only place that reads process.env. Everything else calls getEnv().
 * Keep .env.example in sync with this schema.
 */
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
  S3_FORCE_PATH_STYLE: z.enum(['true', 'false']).transform((value) => value === 'true'),
});

export type Env = z.infer<typeof envSchema>;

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
} as const;

export function parseEnv(source: Record<string, string | undefined>): Env {
  const nodeEnv = source.NODE_ENV || 'development';
  const defaults = nodeEnv === 'production' ? {} : developmentDefaults;
  const merged: Record<string, string> = { ...defaults, NODE_ENV: nodeEnv };
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && value !== '') merged[key] = value;
  }
  const result = envSchema.safeParse(merged);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${problems}\nSee .env.example.`);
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
