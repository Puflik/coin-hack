// Read-only. A pair is a server record of the participant's selection, never
// inferred from two similar complaints, their order, or a model response.
import { ethers } from 'ethers';
import attendance from '../../web/js/attendance.js';
import { digest, inspect, participantCase, revisionOf } from './analysis.mjs';
import { publication } from './funding.mjs';
import { subject } from './investigations.mjs';

const natural=n=>Number.isSafeInteger(n) && n>=0;
const pinned=(a,b)=>natural(a?.block) && a.block===b?.block && a.blockHash && a.blockHash===b.blockHash;
const ref=({c,revision})=>({id:c.id,program:c.program,revision});

async function closure(net,provider,program,view) {
  if (!provider) return;
  const iface=new ethers.Interface(net.abi);
  const topics=iface.encodeFilterTopics('ProgramClosed',[program]);
  const logs=await provider.request({method:'eth_getLogs',params:[{address:net.address,topics,
    fromBlock:'0x0',toBlock:ethers.toQuantity(view.block)}]});
  const [log]=logs;
  if (logs.length!==1 || log.removed || ethers.getAddress(log.address)!==net.address ||
      !ethers.isHexString(log.transactionHash,32) || Number(log.blockNumber)>view.block) return;
  const args=iface.decodeEventLog('ProgramClosed',log.data,log.topics);
  if (ethers.toNumber(args.id)!==program) return;
  return {tx:log.transactionHash,amount:ethers.toNumber(args.returned),program,
    block:view.block,blockHash:view.blockHash};
}

export function venueSources({repo,net,ledger,data,provider,readPair}) {
  return {
    claim:async id=>subject(repo,await repo.getCase(id)),
    binding:address=>repo.telegramStatus(address),
    readPair,
    snapshot:address=>net.snapshot(address),
    rewards:()=>ledger.rewardSnapshot(),
    async review({c,r},view,log) {
      const p=view.programs[c.program];
      const facts=await inspect(c,r,{...net,snapshot:async()=>view},{...ledger,rewardSnapshot:async()=>log},data);
      const published=await publication(p,data,net);
      const reports=(await repo.listProgramReports(p.id)).filter(x=>x.status==='paid');
      const proofs=[];
      for (const row of reports) {
        const owner=row.address===c.address?view:await net.snapshot(row.address);
        if (!pinned(view,owner) || view.contract!==owner.contract) return {stale:true};
        const proof=await ledger.readRewardProof(row,owner);
        if (!proof || proof.tx!==row.tx || proof.block!==row.block || proof.evidence!==row.evidence ||
            proof.program!==p.id || proof.seconds!==row.seconds || proof.amount!==row.amount) return {incomplete:true};
        proofs.push({...proof,member:row.member});
      }
      const returned=p.open?undefined:await closure(net,provider,p.id,view);
      return {facts,published,proofs,returned};
    },
  };
}

async function assessProgram(input,view,log,sources) {
  const {c,r}=input,p=view.programs[c.program];
  const base=ref(input);
  const fail=(status,reason)=>({...base,status,reasons:[reason]});
  const need=reason=>fail('need_evidence',reason);
  const conflict=reason=>fail('conflict',reason);
  if (!r) return need('missing_timesheet');
  if (p?.id!==c.program || !p.key || !r.signature || r.address!==c.address || r.member!==view.me?.memberId ||
      r.program!==p.id || r.key!=='report:'+p.id+':'+r.member || !natural(r.expected) ||
      !['pending','paid'].includes(r.status)) return conflict('basis_mismatch');
  const review=await sources.review(input,view,log);
  if (review?.stale) return need('stale_snapshot');
  if (!review || review.incomplete) return need('missing_proof');
  const {facts:f,published,proofs,returned}=review;
  if (published?.status==='conflict') return conflict('publication_conflict');
  if (published?.status!=='matched' || f?.budget?.publication?.status!=='matched')
    return need('publication_required');
  if (!Array.isArray(proofs) || !Array.isArray(f.flags) || f.block!==view.block || !f.attendance?.signed_intervals)
    return need('incomplete_history');
  if (f.flags.some(x=>x!=='budget_shortfall' && !(x==='program_unavailable' && !p.open)))
    return {...base,status:'conflict',reasons:f.flags.filter(x=>x!=='budget_shortfall')};
  if (!natural(p.budget) || !natural(p.left) || published.reserved!==p.budget ||
      f.budget.available!==p.left || f.expected!==r.expected || typeof p.open!=='boolean')
    return conflict('budget_conflict');
  const payments=log.payments.filter(x=>x.program===p.id);
  if (payments.length!==proofs.length) return need('incomplete_history');
  const members=new Set();
  let spent=0;
  for (const row of payments) {
    const proof=proofs.find(x=>x.tx===row.tx);
    if (!proof || !row.member || !ethers.isHexString(row.tx,32) || members.has(row.member) ||
        !natural(row.amount) || !row.amount || !natural(row.seconds) || !row.seconds ||
        proof.program!==p.id || proof.member!==row.member || proof.amount!==row.amount || proof.seconds!==row.seconds)
      return conflict('reward_conflict');
    members.add(row.member);
    spent+=row.amount;
  }
  if (!p.open && (!pinned(view,returned) || returned.program!==p.id ||
      !ethers.isHexString(returned.tx,32) || !natural(returned.amount))) return need('return_required');
  const back=p.open?0:returned.amount;
  if (!natural(spent) || spent>p.budget || (!p.open && p.left!==0) ||
      p.budget-spent-back!==p.left || f.budget.reconciled!==true) return conflict('budget_conflict');
  const mine=payments.find(x=>x.member===r.member);
  if (r.status==='paid' ? (!mine || mine.tx!==r.tx || mine.amount!==r.expected || mine.amount!==r.amount ||
      mine.seconds!==r.seconds || f.payments?.confirmed!==true || f.payments.revision_mismatch) :
      (mine || f.payments?.confirmed || r.tx)) return conflict('receipt_conflict');
  const result={...base,block:view.block,blockHash:view.blockHash,reserved:p.budget,spent,left:p.left,
    returned:back,returnTx:returned?.tx,expected:r.expected,paid:!!mine,tx:mine?.tx};
  if (!mine && !p.open) return {...result,status:'need_evidence',reasons:['closed_unpaid']};
  if (!mine && p.left<r.expected) {
    const missing=r.expected-p.left;
    return {...result,status:'funding_required',reasons:['budget_shortfall'],
      action:{kind:'request_funding_review',program:p.id,missing,
        text:'Организатору нужно проверить резерв. Доступно '+p.left+' из '+r.expected+' PSH, не хватает '+missing+' PSH.'}};
  }
  return {...result,status:'verified',reasons:[]};
}

export async function assessVenues({claims,facts,sources}) {
  const programs=[];
  function result(status,reason,extra={}) {
    // Don't propose a follow-up on an unlinked, stale or conflicting pair.
    if (status!=='funding_required') for (const p of programs) delete p.action;
    const reasons=new Set(programs.flatMap(p=>p.reasons));
    if (reason) reasons.add(reason);
    return {status,programs,reasons:[...reasons],...extra};
  }
  const conflict=reason=>result('conflict',reason);
  const need=reason=>result('need_evidence',reason);
  if (!Array.isArray(claims) || !claims.length) return need('claim_required');
  if (claims.length>2 || claims.some(x=>!x?.c?.id || !x.revision) ||
      new Set(claims.map(x=>x.c.id)).size!==claims.length) return conflict('duplicate_claim');
  try {
    const inputs=await Promise.all(claims.map(x=>sources.claim(x.c.id)));
    const owner=inputs[0].c.address;
    for (const [i,{c,r,revision}] of inputs.entries()) {
      if (!participantCase(c) || !natural(c.program) || c.address!==owner || c.id!==claims[i].c.id ||
          revision!==claims[i].revision || revisionOf(c,r)!==revision) return conflict('claim_changed');
    }
    const binding=await sources.binding(owner);
    if (!binding?.binding_id || !binding.uid || !facts?.binding_id || !facts.uid) return need('binding_required');
    if (binding.binding_id!==facts.binding_id || binding.uid!==String(facts.uid)) return conflict('binding_changed');
    const [first,second]=inputs;
    if (second && first.c.program===second.c.program)
      return result('conflict','same_program',{text:'Для двух зон одного мероприятия укажите интервалы в одном обращении.'});
    const pair=second && await sources.readPair?.(first.c.id);
    if (second && !pair) return need('pair_required');
    if (second && (pair.revoked!==false || !pair.id || !natural(pair.version) || !pair.version ||
        pair.binding_id!==binding.binding_id || pair.uid!==binding.uid || pair.address!==owner ||
        !Array.isArray(pair.claims) || pair.claims.length!==2 ||
        inputs.some(({c,revision},i)=>pair.claims[i]?.id!==c.id || pair.claims[i]?.revision!==revision ||
          pair.claims[i]?.program!==c.program))) return conflict('pair_changed');
    const stamp=digest([binding,pair]);
    const [view,log]=await Promise.all([sources.snapshot(owner),sources.rewards()]);
    if (!pinned(view,log) || (facts.block!=null && !pinned(view,facts))) return need('stale_snapshot');
    if (view.me?.address!==owner || !view.me.memberId) return conflict('owner_mismatch');
    if (!Array.isArray(log.payments)) return need('incomplete_history');
    if (log.balanced!==true || new Set(log.payments.map(x=>x.tx)).size!==log.payments.length)
      return conflict('ledger_conflict');
    const logStamp=digest(log);
    const options=view.programs.filter(p=>p.title && p.id!==first.c.program && (p.open || p.my?.report || p.my?.paid))
      .map(p=>({id:p.id,title:p.title.slice(0,160)}));
    for (const input of inputs) programs.push(await assessProgram(input,view,log,sources));
    if (second && inputs.every(x=>x.r)) {
      if (view.programs[first.c.program]?.key===view.programs[second.c.program]?.key) return conflict('same_event');
      const [a,b]=inputs.map(({r})=>attendance.normalize(r.intervals,view.programs[r.program].sessions).paidIntervals);
      if (a.some(([x,y])=>b.some(([l,h])=>x<h && y>l))) return conflict('overlap');
    }
    const fresh=await sources.rewards();
    if (!pinned(view,fresh) || digest(fresh)!==logStamp ||
        stamp!==digest([await sources.binding(owner),second && await sources.readPair(first.c.id)]) ||
        (await Promise.all(inputs.map(x=>sources.claim(x.c.id)))).some((x,i)=>x.revision!==inputs[i].revision)) {
      programs.length=0;
      return need('sources_changed');
    }
    if (!second) return result('ask_venue','second_venue_required',{options,
      text:'Это две зоны одного мероприятия или два разных события? Для зон укажите часы, для разных событий выберите второе мероприятие и часы.'});
    for (const status of ['conflict','need_evidence','funding_required'])
      if (programs.some(p=>p.status===status)) return result(status);
    return result('verified');
  } catch {
    programs.length=0;
    return need('source_unavailable');
  }
}
