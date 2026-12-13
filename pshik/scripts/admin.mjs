import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadEnvFile } from 'node:process';
import { connectDb } from '../server/db.mjs';

const [action, input] = process.argv.slice(2);
if (!['grant', 'revoke'].includes(action) || !input) throw Error('node scripts/admin.mjs grant|revoke LOGIN');
const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (fs.existsSync(envFile)) loadEnvFile(envFile);
const login = input.toLowerCase();
const db = await connectDb();
try {
  const account = await db.repo.getAccount(login);
  if (!account) throw Error('Сначала зарегистрируйте этот логин в Пшике');
  if (action === 'grant') await db.repo.grantOperator(account.address);
  else await db.repo.revokeOperator(account.address);
  console.log(login + (action === 'grant' ? ' получил права администратора' : ' переведён в участники'));
} finally {
  await db.close();
}
