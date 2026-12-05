import path from 'node:path';
import os from 'node:os';
import { getAddress } from 'ethers';
import { createStore } from './store.js';

const [action, input] = process.argv.slice(2);
if (!['grant', 'revoke'].includes(action) || !input) throw Error('node scripts/admin.mjs grant|revoke LOGIN');
const data = path.resolve(process.env.PSH_LOCAL_DATA || path.join(process.env.LOCALAPPDATA || os.homedir(), 'PshikLocalV2'));
const store = createStore(data);
const login = input.toLowerCase();
const row = store.get('login:' + login);
if (!row) throw Error('Сначала зарегистрируйте этот логин в Пшике');
const address = getAddress(JSON.parse(row.keystore).address);
if (action === 'grant') store.set('admin:' + address, { login, grantedAt: Date.now() });
else store.del('admin:' + address);
console.log(login + (action === 'grant' ? ' получил права администратора' : ' переведён в участники'));
