// Общие средства тестов: Ganache в памяти, кошельки ролей, отправка подписанных транзакций.
import ganache from 'ganache';
import {ethers} from 'ethers';
import {compile} from '../scripts/compile.mjs';

export const CHAIN_ID = 734903;
export const MNEMONIC = 'test test test test test test test test test test test junk';

export function startChain(extra = {}) {
  return ganache.provider({
    logging: {quiet: true},
    wallet: {mnemonic: MNEMONIC, totalAccounts: 12},
    chain: {chainId: CHAIN_ID, hardfork: 'berlin', time: new Date('2026-12-02T05:00:00Z')},
    miner: {defaultGasPrice: 0, timestampIncrement: 1},
    ...extra,
  });
}

export function wallets(count = 12) {
  const hd = ethers.HDNodeWallet.fromPhrase(MNEMONIC, undefined, "m/44'/60'/0'/0");
  return Array.from({length: count}, (_, i) => hd.deriveChild(i));
}

export async function deploy(g) {
  const artifact = await compile();
  const iface = new ethers.Interface(artifact.abi);
  const req = (method, params = []) => g.request({method, params});
  const w = wallets();
  const [c0, c1, c2, c3, org, partner] = w;
  const args = iface.encodeDeploy([[c0.address, c1.address, c2.address, c3.address], org.address, partner.address]);
  const raw = await c0.signTransaction({data: artifact.bytecode + args.slice(2), nonce: 0, gasLimit: 8_000_000, gasPrice: 0, chainId: CHAIN_ID, type: 0});
  const hash = await req('eth_sendRawTransaction', [raw]);
  const receipt = await req('eth_getTransactionReceipt', [hash]);
  if (receipt.status !== '0x1') throw new Error('deploy failed');
  const address = receipt.contractAddress;

  async function nextTime(at) {
    if (at == null) return;
    const latest = await req('eth_getBlockByNumber', ['latest', false]);
    if (at <= Number(latest.timestamp)) throw new Error('time must move forward');
    await req('evm_setTime', [(at - 1) * 1000]);
  }

  // Предпроверка eth_call идёт по метке времени последнего блока, поэтому при перемотке
  // времени (at) её пропускаем, а причину отказа читаем повторным вызовом на блоке сбоя.
  async function simulate(wallet, data, fn) {
    try {
      await req('eth_call', [{from: wallet.address, to: address, data, gas: '0x2dc6c0'}, 'latest']);
    } catch (e) {
      const m = /revert\s+([a-z]+)/i.exec(e.message);
      const err = new Error(`${fn} reverted: ${m ? m[1] : e.message}`);
      err.code = m ? m[1] : 'unknown';
      throw err;
    }
  }

  async function send(wallet, fn, args = [], {at} = {}) {
    const data = iface.encodeFunctionData(fn, args);
    await nextTime(at);
    if (at == null) await simulate(wallet, data, fn);
    const nonce = Number(await req('eth_getTransactionCount', [wallet.address, 'latest']));
    const raw = await wallet.signTransaction({to: address, data, nonce, gasLimit: 3_000_000, gasPrice: 0, chainId: CHAIN_ID, type: 0});
    const h = await req('eth_sendRawTransaction', [raw]);
    const r = await req('eth_getTransactionReceipt', [h]);
    if (r.status !== '0x1') {
      await simulate(wallet, data, fn);
      throw Object.assign(new Error(`${fn} failed on chain`), {code: 'unknown'});
    }
    return {receipt: r, logs: r.logs.map((l) => iface.parseLog(l)).filter(Boolean)};
  }

  async function call(fn, args = [], tag = 'latest') {
    const out = await req('eth_call', [{to: address, data: iface.encodeFunctionData(fn, args)}, tag]);
    const res = iface.decodeFunctionResult(fn, out);
    return res.length === 1 ? res[0] : res;
  }

  async function now() {
    return Number((await req('eth_getBlockByNumber', ['latest', false])).timestamp);
  }

  return {artifact, iface, address, req, w, send, call, now};
}

export async function rejects(promise, code) {
  try {
    await promise;
  } catch (e) {
    if (code && e.code !== code) throw new Error(`expected revert "${code}", got "${e.code}": ${e.message}`);
    return;
  }
  throw new Error(`expected revert "${code}"`);
}
