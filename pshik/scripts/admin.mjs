import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { getAddress } from 'ethers';

const [action, input] = process.argv.slice(2);
if (!['grant','revoke'].includes(action) || !input) throw Error('node scripts/admin.mjs grant|revoke LOGIN');
const data = path.resolve(process.env.PSH_LOCAL_DATA || path.join(process.env.LOCALAPPDATA || os.homedir(),'PshikLocalV2'));
const db = new DatabaseSync(path.join(data,'accounts.sqlite'));
db.exec('PRAGMA busy_timeout=5000');
try {
  const login=input.toLowerCase(), row=db.prepare('SELECT v FROM kv WHERE k=?').get('login:'+login);
  if (!row) throw Error('Сначала зарегистрируйте этот логин в Пшике');
  const address=getAddress(JSON.parse(JSON.parse(row.v).keystore).address);
  if (action==='grant') db.prepare('INSERT OR REPLACE INTO kv VALUES(?,?)').run('admin:'+address,JSON.stringify({login,grantedAt:Date.now()}));
  else db.prepare('DELETE FROM kv WHERE k=?').run('admin:'+address);
  console.log(login + (action==='grant'?' получил права администратора':' переведён в участники'));
} finally {db.close();}

