import fs from 'node:fs';
import { isAbsolute } from 'node:path';
import { Wallet } from 'ethers';

const file = process.argv[2];
if (!file || !isAbsolute(file)) throw Error('Укажите абсолютный путь к новому файлу ключа на сервере');
const wallet = Wallet.createRandom();
fs.writeFileSync(file, wallet.privateKey.slice(2), { flag: 'wx', mode: 0o600 });
console.log(wallet.signingKey.publicKey.slice(4));
