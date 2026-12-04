// Развёртывание LeafEconomy v2 в сети Besu пилота.
// Переменные окружения:
//   PSH_RPC                — RPC узла (по умолчанию http://127.0.0.1:8545)
//   PSH_DEPLOY_KEY         — ключ, которым подписывается развёртывание
//   PSH_COUNCIL_ADDRESSES  — JSON-массив из четырёх адресов совета
//   PSH_ORGANIZER, PSH_PARTNER — адреса организатора и партнёра
import fs from 'node:fs';
import {JsonRpcProvider, Wallet, ContractFactory, isAddress} from 'ethers';
import {compile} from '../scripts/compile.mjs';

const need = (k) => {
  if (!process.env[k]) throw new Error(`Не задана переменная ${k}`);
  return process.env[k];
};
const provider = new JsonRpcProvider(process.env.PSH_RPC || 'http://127.0.0.1:8545');
if ((await provider.getNetwork()).chainId !== 734901n) throw new Error('Неожиданный chainId: ожидалась сеть Besu 734901');
const validators = await provider.send('qbft_getValidatorsByBlockNumber', ['latest']);
if (validators.length !== 4) throw new Error('Ожидалось четыре валидатора QBFT');
const council = JSON.parse(need('PSH_COUNCIL_ADDRESSES'));
if (!Array.isArray(council) || council.length !== 4 || !council.every(isAddress)) throw new Error('PSH_COUNCIL_ADDRESSES — четыре адреса');
const artifact = await compile();
const sender = new Wallet(need('PSH_DEPLOY_KEY'), provider);
const factory = new ContractFactory(artifact.abi, artifact.bytecode, sender);
const contract = await factory.deploy(council, need('PSH_ORGANIZER'), need('PSH_PARTNER'), {type: 0, gasPrice: 0});
const receipt = await contract.deploymentTransaction().wait();
if (receipt.status !== 1) throw new Error('Развёртывание не прошло');
const record = {chainId: 734901, address: await contract.getAddress(), block: receipt.blockNumber, hash: receipt.hash, sourceHash: artifact.sourceHash};
fs.writeFileSync(new URL(`./deployment-${record.address}.json`, import.meta.url), JSON.stringify(record, null, 2), {flag: 'wx'});
console.log(record);
