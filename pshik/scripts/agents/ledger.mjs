// Server composition supplies only this reader to the agent API. Never forward
// user input as an RPC method, contract address, log filter or block number.
import { ethers } from 'ethers';
import { createExportReader } from './receipt-export.mjs';
import { createRewardProofReader } from './reward-proof.mjs';

export function agentLedger(net, provider) {
  const request = (method,params) => provider.request({method,params});
  const iface = new ethers.Interface(net.abi);
  const topic = iface.getEvent('Reward').topicHash;
  const audit = iface.encodeFunctionData('audit');
  const readRewardProof = createRewardProofReader(net,request);
  let reading;
  async function snapshot() {
    const head = await request('eth_getBlockByNumber',['latest',false]);
    if (!ethers.isHexString(head?.hash,32)) throw Error('missing_head');
    const [logs,raw] = await Promise.all([
      request('eth_getLogs',[{address:net.address,topics:[topic],fromBlock:'0x0',toBlock:head.number}]),
      request('eth_call',[{to:net.address,data:audit},head.number]),
    ]);
    const end = await request('eth_getBlockByNumber',[head.number,false]);
    if (head.hash !== end?.hash) throw Error('stale_head');
    const payments = logs.map(log=>{
      if (log.removed || ethers.getAddress(log.address) !== ethers.getAddress(net.address) ||
          Number(log.blockNumber)>Number(head.number) || !ethers.isHexString(log.transactionHash,32))
        throw Error('invalid_reward');
      const args=iface.decodeEventLog('Reward',log.data,log.topics);
      return {member:args.person,program:ethers.toNumber(args.program),seconds:ethers.toNumber(args.secondsPaid),
        amount:ethers.toNumber(args.amount),tx:log.transactionHash};
    });
    return {block:ethers.toNumber(head.number),blockHash:head.hash,
      balanced:iface.decodeFunctionResult('audit',raw)[0],payments};
  }
  return {readRewardProof, verifyExport:createExportReader(net,request), rewardSnapshot() {
    return reading ??= snapshot().finally(()=>{reading=undefined;});
  }};
}
