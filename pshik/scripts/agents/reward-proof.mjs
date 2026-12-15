// Server-only adapter. Only look up an already recorded payment. No RPC
// method, URL, transaction id or contract address comes from the complaint.
import { ethers } from 'ethers';
import attendance from '../../web/js/attendance.js';

export function createRewardProofReader(net, request) {
  const iface = new ethers.Interface(net.abi);
  const contract = net.address;
  const organizer = net.roles.organizer.address;
  const at = (n) => ethers.toQuantity(n);
  const signedByOrganizer = row => ethers.getAddress(row.from) === organizer && ethers.getAddress(row.to) === contract;

  return async function readRewardProof(r, snap) {
    const p = snap.programs[r.program];
    if (r.status !== 'paid' || !ethers.isHexString(r.tx,32) || !ethers.isHexString(r.member,32) ||
        !Number.isSafeInteger(r.block) || r.block <= 0 || !Number.isSafeInteger(snap.block) || r.block > snap.block ||
        snap.contract !== contract || snap.me?.address !== r.address || snap.me.memberId !== r.member ||
        r.key !== 'report:'+r.program+':'+r.member || p?.my?.paid !== true || p.my.role !== r.role) return;
    const message = net.reportMessage(r.address,r.program,r.intervals);
    if (ethers.verifyMessage(message,r.signature) !== r.address) return;
    const {total,perSession} = attendance.normalize(r.intervals,p.sessions);
    const amount = attendance.payout(total,p.rate[r.role]);
    const evidence = ethers.id(JSON.stringify({v:2,program:r.program,member:r.member,intervals:r.intervals,perSession}));
    if (total !== r.seconds || JSON.stringify(perSession) !== JSON.stringify(r.perSession) ||
        !Number.isSafeInteger(amount) || amount <= 0 || amount !== r.amount || amount !== r.expected ||
        evidence !== r.evidence) return;

    const receipt = await request('eth_getTransactionReceipt',[r.tx]);
    if (!receipt || receipt.status !== '0x1' || receipt.transactionHash !== r.tx ||
        receipt.blockNumber !== at(r.block) || !signedByOrganizer(receipt)) return;
    const block = await request('eth_getBlockByNumber',[at(r.block),true]);
    const tx = block?.transactions[Number(receipt.transactionIndex)];
    const input = iface.encodeFunctionData('settle',[r.program,r.member,perSession,evidence]);
    if (!tx || block.number !== at(r.block) || block.hash !== receipt.blockHash ||
        tx.blockHash !== block.hash || tx.hash !== r.tx || !signedByOrganizer(tx) || tx.input !== input) return;

    const reward = iface.encodeEventLog('Reward',[r.member,r.program,total,amount,evidence]);
    const credit = iface.encodeEventLog('Flow',[r.address,3,amount,r.program]);
    const matches = (log,event) => !log.removed && ethers.getAddress(log.address) === contract &&
      log.transactionHash === r.tx && log.blockHash === block.hash && log.blockNumber === block.number &&
      log.data === event.data && JSON.stringify(log.topics) === JSON.stringify(event.topics);
    // LeafEconomy.settle emits exactly the account credit followed by Reward.
    if (receipt.logs.length !== 2 || !matches(receipt.logs[0],credit) || !matches(receipt.logs[1],reward)) return;
    const rows = await request('eth_getLogs',[{address:contract,topics:reward.topics,fromBlock:'0x0',toBlock:at(snap.block)}]);
    if (rows.length !== 1 || !matches(rows[0],reward) || rows[0].logIndex !== receipt.logs[1].logIndex) return;
    const head = await request('eth_getBlockByNumber',[at(snap.block),false]);
    if (!head || head.hash !== snap.blockHash) return;
    return {tx:r.tx,program:r.program,amount,seconds:total,evidence,block:r.block,blockHash:block.hash};
  };
}
