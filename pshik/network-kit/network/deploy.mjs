import fs from 'node:fs';
import { Contract, ContractFactory, JsonRpcProvider, Wallet, ZeroAddress, getAddress, getCreateAddress, keccak256 } from 'ethers';
import { compile } from '../scripts/compile.mjs';

const [identityFile, rolesFile, output] = process.argv.slice(2);
if (!output || !/^0x[\da-f]{64}$/i.test(process.env.PSH_GENESIS_HASH || '')) throw Error('Укажите identity.json, roles.json, файл результата и PSH_GENESIS_HASH из проверки сети');
const read = file => JSON.parse(fs.readFileSync(file));
const expected = read(identityFile);
const rpc = new JsonRpcProvider(process.env.PSH_RPC || 'http://127.0.0.1:8545');
const genesis = await rpc.getBlock(0);
const validators = (await rpc.send('qbft_getValidatorsByBlockNumber',['latest'])).map(v=>v.toLowerCase()).sort();
if ((await rpc.getNetwork()).chainId !== 734901n || genesis.hash !== process.env.PSH_GENESIS_HASH ||
    genesis.extraData !== expected.extraData || JSON.stringify(validators) !== JSON.stringify(expected.validators)) throw Error('Сеть отличается от принятой');
const {council, organizer, partner} = read(rolesFile);
if (!Array.isArray(council) || council.length !== 4) throw Error('Нужны четыре адреса совета');
const signer = new Wallet(process.env.PSH_DEPLOY_KEY, rpc);
const addresses = [...validators, ...council, organizer, partner, signer.address].map(getAddress);
if (addresses.includes(ZeroAddress) || new Set(addresses).size !== addresses.length) throw Error('Для каждой роли и развёртывания используйте отдельный адрес');
const artifact = await compile({force:true});
const factory = new ContractFactory(artifact.abi, artifact.bytecode, signer);
const args = [council, organizer, partner];
const tx = await factory.getDeployTransaction(...args);
// Выделенный адрес и фиксированный nonce дают одну и ту же транзакцию после прерывания.
const raw = await signer.signTransaction({...tx, nonce:0, chainId:734901, type:0, gasLimit:8000000, gasPrice:0});
const hash = keccak256(raw);
const address = getCreateAddress({from:signer.address,nonce:0});
let receipt = await rpc.getTransactionReceipt(hash);
if (!receipt) {
  if (!await rpc.getTransaction(hash)) {
    if (await rpc.getTransactionCount(signer.address,'pending') !== 0) throw Error('Адрес развёртывания уже использован для другой транзакции');
    if (fs.existsSync(output)) throw Error('Файл результата уже существует. Проверьте происхождение файла');
    await rpc.broadcastTransaction(raw);
  }
  receipt = await rpc.waitForTransaction(hash,1,120000);
}
if (receipt?.status !== 1 || receipt.contractAddress !== address) throw Error('Развёртывание не подтверждено');
const contract = new Contract(address,artifact.abi,rpc);
if ((await contract.organizer()) !== getAddress(organizer) || (await contract.partner()) !== getAddress(partner) ||
    !(await Promise.all(council.map(a=>contract.council(a)))).every(Boolean)) throw Error('Состав ролей не совпал');
const record = {chainId:734901, genesisHash:genesis.hash, address, block:receipt.blockNumber, blockHash:receipt.blockHash,
  transactionHash:hash, runtimeHash:keccak256(await rpc.getCode(address)), sourceHash:artifact.sourceHash, council, organizer, partner};
if (fs.existsSync(output)) {
  if (JSON.stringify(read(output)) !== JSON.stringify(record)) throw Error('Существующая запись отличается');
} else fs.writeFileSync(output,JSON.stringify(record,null,2)+'\n',{flag:'wx'});
console.log(address);
rpc.destroy();
