// A discrepancy in the exported reward list is not proof of a payment.
// Use only the server's signed report, pinned contract state and raw RPC reads.
import { ethers } from 'ethers';

const hash = value => ethers.isHexString(value,32);
const same = (a,b) => a.length===b.length && a.every((v,i)=>v===b[i]);
const sameRow = (a,b) => a.tx===b.tx && a.member===b.member && a.program===b.program &&
  a.amount===b.amount && a.seconds===b.seconds;

function discrepancy(rows,r) {
  if (!rows.length || rows.length>2 || rows.some(x=>x.seconds!==r.seconds || !hash(x.tx) ||
      !Number.isSafeInteger(x.amount) || x.amount<=0)) return;
  if (rows.length===1)
    return rows[0].tx===r.tx && rows[0].amount!==r.amount ? 'amount' : undefined;
  if (!rows.some(x=>x.tx===r.tx) || rows.some(x=>x.amount!==r.amount)) return;
  return rows.every(x=>x.tx===r.tx) ? 'repeated_row' : 'extra_hash';
}

// An unknown hash is not disproved by a null receipt. Look for it in the
// canonical transaction lists from publication through the pinned head.
// Bound the exceptional path on long-running networks and defer if incomplete.
async function absentFromProgram(request,view,publication,extra,proof) {
  const start=ethers.toNumber(publication.blockNumber);
  if (view.block-start>1024) return false;
  const [tx,receipt] = await Promise.all([
    request('eth_getTransactionByHash',[extra]), request('eth_getTransactionReceipt',[extra]),
  ]);
  if (tx!==null || receipt!==null) return false;
  let expected=view.blockHash;
  for (let height=view.block;height>=start;height--) {
    const tag=ethers.toQuantity(height);
    const [block,count]=await Promise.all([
      request('eth_getBlockByNumber',[tag,false]), request('eth_getBlockTransactionCountByNumber',[tag]),
    ]);
    if (block?.hash!==expected || block.number!==tag || !hash(block.parentHash) ||
        !Array.isArray(block.transactions) || count!==ethers.toQuantity(block.transactions.length) ||
        !block.transactions.every(hash) ||
        block.transactions.some(id=>id.toLowerCase()===extra.toLowerCase())) return false;
    if (height===start && (block.hash!==publication.blockHash ||
        !block.transactions.includes(publication.transactionHash))) return false;
    if (height===proof.block && (block.hash!==proof.blockHash || !block.transactions.includes(proof.tx))) return false;
    expected=block.parentHash;
  }
  return true;
}

export function createExportReader(net,rpc) {
  const iface=new ethers.Interface(net.abi);
  const address=net.address;
  async function verify(r,view,snapshot,proof,request) {
    const p=view.programs[r.program];
    if (!proof || view.contract!==address || view.chainId!==net.chainId || view.codeHash!==net.codeHash ||
        !hash(view.blockHash) || view.stats?.audit!==true || snapshot.balanced!==true ||
        snapshot.blockHash!==view.blockHash || snapshot.block!==view.block || p.id!==r.program) return;
    const all=snapshot.payments.filter(x=>x.program===r.program);
    const rows=all.filter(x=>x.member===r.member);
    const kind=discrepancy(rows,r);
    if (!kind) return;
    const tag=ethers.toQuantity(view.block);
    async function read(name,args=[]) {
      const data=iface.encodeFunctionData(name,args);
      const raw=await request('eth_call',[{to:address,data},tag]);
      return iface.decodeFunctionResult(name,raw)[0];
    }
    function logs(name,args) {
      const topics=iface.encodeFilterTopics(name,args);
      return request('eth_getLogs',[{address,topics,fromBlock:'0x0',toBlock:tag}]);
    }
    const [program,balanced,published,rewards,flows,closed,terms,wallet,role,paid]=await Promise.all([
      read('program',[p.id]),read('audit'),logs('ProgramPublished',[p.id]),
      logs('Reward',[null,p.id]),logs('Flow',[r.address,3]),logs('ProgramClosed',[p.id]),
      net.getProgram(p.id), read('wallet',[r.member]), read('roleOf',[p.id,r.member]), read('paid',[p.id,r.member]),
    ]);
    if (!balanced || wallet!==r.address || Number(role)!==r.role || !paid) return;
    if (!terms || terms.key!==p.key || !same(terms.rate,p.rate) ||
        program.open!==p.open || Number(program.budget)!==p.budget || Number(program.left)!==p.left ||
        Number(program.dayCap)!==p.dayCap || Number(program.dayCount)!==p.dayCount ||
        !same(program.rate.map(ethers.toNumber),p.rate) || !same(program.seats.map(ethers.toNumber),p.seats)) return;
    const valid=log=>!log.removed && ethers.getAddress(log.address)===address && hash(log.transactionHash) &&
      hash(log.blockHash) && Number(log.blockNumber)>0 && Number(log.blockNumber)<=view.block;
    if (![...published,...rewards,...flows,...closed].every(valid) ||
        published.length!==1 || closed.length!==(p.open?0:1)) return;
    const event=iface.decodeEventLog('ProgramPublished',published[0].data,published[0].topics);
    const start=ethers.toNumber(published[0].blockNumber);
    if (Number(event.id)!==p.id || Number(event.budget)!==p.budget || start>r.block) return;

    // enroll/withdraw mutate the remaining seats. Check original capacity
    // against the publish call, and remaining seats against the pinned state.
    const publication=await request('eth_getTransactionByHash',[published[0].transactionHash]);
    if (publication?.hash!==published[0].transactionHash || publication.blockHash!==published[0].blockHash ||
        ethers.getAddress(publication.from)!==net.roles.organizer.address || ethers.getAddress(publication.to)!==address ||
        publication.input!==iface.encodeFunctionData('publish',[terms.rate,terms.seats,p.dayCount,p.dayCap])) return;

    // All the other members of this program must match the export exactly.
    const peers=all.filter(x=>x.member!==r.member);
    const byTx=new Map(peers.map(x=>[x.tx,x]));
    if (byTx.size!==peers.length || rewards.length!==peers.length+1) return;
    const members=new Set();
    let spent=0;
    for (const log of rewards) {
      const args=iface.decodeEventLog('Reward',log.data,log.topics);
      const row={tx:log.transactionHash,member:args.person,program:ethers.toNumber(args.program),
        seconds:ethers.toNumber(args.secondsPaid),amount:ethers.toNumber(args.amount)};
      if (members.has(row.member) || row.program!==p.id || Number(log.blockNumber)<start) return;
      members.add(row.member);
      if (row.member===r.member) {
        if (!sameRow(row,r) || args.evidence!==r.evidence || log.blockHash!==proof.blockHash ||
            Number(log.blockNumber)!==proof.block) return;
      } else {
        if (!byTx.has(row.tx) || !sameRow(row,byTx.get(row.tx)) || row.tx===r.tx) return;
        byTx.delete(row.tx);
      }
      spent+=row.amount;
    }
    if (byTx.size || !members.has(r.member) || !Number.isSafeInteger(spent) || spent>p.budget) return;
    let returned=0;
    if (closed.length) {
      const end=iface.decodeEventLog('ProgramClosed',closed[0].data,closed[0].topics);
      if (Number(end.id)!==p.id || Number(closed[0].blockNumber)<r.block) return;
      returned=ethers.toNumber(end.returned);
    }
    if (p.budget-spent!==p.left+returned || (!p.open && p.left!==0)) return;

    const credits=flows.filter(log=>iface.decodeEventLog('Flow',log.data,log.topics).ref===BigInt(p.id));
    const credit=iface.encodeEventLog('Flow',[r.address,3,r.amount,p.id]);
    if (credits.length!==1 || credits[0].transactionHash!==r.tx || credits[0].blockHash!==proof.blockHash ||
        credits[0].data!==credit.data || !same(credits[0].topics,credit.topics)) return;
    if (Number(credits[0].blockNumber)!==proof.block) return;
    if (kind==='extra_hash') {
      const extra=rows.find(x=>x.tx!==r.tx).tx;
      if (snapshot.payments.some(x=>x.tx===extra && (x.program!==p.id || x.member!==r.member)) ||
          !await absentFromProgram(request,view,published[0],extra,proof)) return;
    }
    const [head,chain]=await Promise.all([request('eth_getBlockByNumber',['latest',false]),request('eth_chainId',[])]);
    if (head?.number!==tag || head.hash!==view.blockHash || ethers.toNumber(chain)!==net.chainId) return;
    return {kind,exported:rows.map(({tx,amount,seconds})=>({tx,amount,seconds})),proof,
      chainId:view.chainId,contract:address,block:view.block,blockHash:view.blockHash,
      publication:published[0].transactionHash,spent,returned,left:p.left,budget:p.budget};
  }

  return async (r,view,snapshot,proof)=>{
    const deadline=AbortSignal.timeout(5000);
    const request=(...args)=>{ deadline.throwIfAborted(); return rpc(...args); };
    const timeout=new Promise(resolve=>deadline.addEventListener('abort',()=>resolve(undefined),{once:true}));
    return Promise.race([verify(r,view,snapshot,proof,request),timeout]);
  };
}
