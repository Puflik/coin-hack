import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import { bootstrapConfiguredAdmin } from './admin-auth.mjs';
import { connectDb } from './db.mjs';
import { managementDb } from './management-db.mjs';

for (const file of ['../.env', '../../.env']) {
  const path = fileURLToPath(new URL(file, import.meta.url));
  if (existsSync(path)) loadEnvFile(path);
}

const db = await connectDb();
try {
  await bootstrapConfiguredAdmin(managementDb(db.pool), { required: true });
  console.log('Основной администратор есть в базе.');
} finally {
  await db.close();
}
