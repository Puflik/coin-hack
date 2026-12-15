// Test data only. No signing key, wallet or network endpoint comes from a chat.
import { createRequire } from 'node:module';
import seed from '../pshik/scripts/demo-seed.cjs';

const {ethers}=createRequire(new URL('../pshik/package.json',import.meta.url))('ethers');

export async function makeFixture(repo,s,uid,histories) {
  const wallet=ethers.Wallet.createRandom(), address=wallet.address, member=ethers.id(s.id+":"+uid);
  const seconds=s.minutes*60, intervals=[[0,seconds]], perSession=[seconds];
  const message=JSON.stringify({address,intervals,program:0});
  const evidence=ethers.id(JSON.stringify({v:2,program:0,member,intervals,perSession}));
  const paid=s.recordedPaid ?? s.receipts.length>0;
  const tx=n=>ethers.id(member+'-'+n);
  const report={address,member,program:0,role:1,intervals,perSession,seconds,message,expected:s.amount,
    submittedAt:1700000000,signature:await wallet.signMessage(message),status:paid?'paid':'pending',
    ...(paid && {amount:s.receipts[0]??s.amount,evidence,tx:tx(0),block:1,confirmedAt:1700000001})};
  await repo.transaction(async db=>{
    await db.saveProfile(address,{memberId:member,name:s.id,group:'test',joinedAt:1700000000});
    await db.telegramLink(uid,address);
    await db.saveReport(report);
  });
  const rewards=s.receipts.map((amount,i)=>({member,program:0,tx:tx(i),evidence,amount,
    seconds:(s.receiptMinutes??s.minutes)*60}));
  const source=histories.find(item=>item.id===s.id);
  const payments=source?source.ledger.map(p=>({member,program:0,amount:p.amount,seconds:p.minutes*60,
    tx:tx(p.transaction)})):[...rewards];
  const left=s.budget??1000;
  const p={id:0,key:seed.programs[0].key,open:true,my:{role:1,paid},sessions:[{start:0,end:21600}],
    left,dayCap:21600,dayCount:1,rate:[0,s.rate],budget:left+payments.reduce((sum,r)=>sum+r.amount,0)};
  const head={block:2,blockHash:ethers.id('head')};
  const net={getProgram:async()=>p,reportMessage:(a,id,intervals)=>JSON.stringify({address:a,intervals,program:id}),
    snapshot:async()=>({...head,programs:[p],me:{address,memberId:member,active:true},rewards,
      history:payments.map(row=>({kind:'reward',ref:0,delta:row.amount,tx:row.tx}))})};
  const ledger={rewardSnapshot:async()=>({...head,balanced:true,payments}),readRewardProof:async()=>report};
  return {wallet,address,member,seconds,message,report,rewards,source,payments,tx,net,ledger};
}
