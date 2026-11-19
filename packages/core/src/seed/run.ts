import '../../../../scripts/assert-node.mjs';
import { createDb } from '@solarhr/db';
import { getEnv } from '../env';
import { getFieldCipher } from '../crypto/sensitive';
import { seedDemo } from './seed';

try {
  process.loadEnvFile('../../.env');
} catch {
  // No .env file: development defaults apply.
}

const env = getEnv();
if (env.NODE_ENV === 'production') {
  console.error('Refusing to seed demo data in production.');
  process.exit(1);
}
if (!env.SEED_PASSWORD) throw new Error('SEED_PASSWORD is required');

const client = createDb(env.DATABASE_URL, { max: 2 });
try {
  const result = await seedDemo(client.db, {
    password: env.SEED_PASSWORD,
    cipher: getFieldCipher(),
  });
  console.info(
    `Seeded demo org ${result.orgId}: ${result.users.map((user) => user.email).join(', ')}`,
  );
} finally {
  await client.close();
}
