import { getAddress } from 'ethers';
import { digest } from './analysis.mjs';
import { subject, readThread } from './investigations.mjs';
import { assessParticipation, participationSources } from './participation-evidence.mjs';
import { guidedTopics, disputeQuestion, requiresReview } from './intent.mjs';
import { reject } from './tool-protocol.mjs';

const invalid=()=>reject('invalid_record',422);
const changed=()=>reject('record_changed',409);
const denied=()=>reject('review_forbidden',403);

// Telegram and spreadsheets use the same local time as attendance.js.
export function shiftTimes(value) {
  const match=/^(\d{4}-\d\d-\d\d) ([01]\d|2[0-3]):([0-5]\d) ([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) return;
  const [,day,h,m,j,n]=match;
  const date=Date.parse(day+'T00:00:00Z');
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0,10)!==day) return;
  const start=date/1000+(Number(h)-5)*3600+m*60;
  const end=date/1000+(Number(j)-5)*3600+n*60;
  if (end>start) return [start,end];
}

// One entry attests the full event, not one punch in a partial journal.
// Replacements require the latest version. A batch is all-or-nothing.
export async function registerRecords({repo,data},uid,owner,items) {
  if (!Array.isArray(items) || !items.length || items.length>25) invalid();
  return repo.transaction(async db=>{
    const binding=(await db.lockTelegramBinding(uid,owner))?.binding_id;
    if (!binding) denied();
    const seen=new Set(),versions=[];
    for (const {kind,program,wallet,role,period,version,revoke,complete} of items) {
      if (!revoke && complete!==true) invalid();
      if (!['visit','assignment'].includes(kind) || !Number.isSafeInteger(program) || program<0 ||
          program>2147483647 || !Number.isSafeInteger(version) || version<0 || version>=2147483647) invalid();
      if (!await db.disputes.lockReviewer(program,binding)) denied();
      let address;
      try { address=getAddress(wallet); } catch { invalid(); }
      if (address===owner) denied();
      const member=(await db.getProfile(address))?.memberId;
      const event=await data.getEventByProgram(program);
      if (!member || !event || event.chain_pending || !['published','closed'].includes(event.status)) invalid();
      const key=[kind,program,member].join(':');
      if (seen.has(key)) invalid();
      seen.add(key);
      await db.disputes.lockRecords(program,member);
      const old=await db.disputes.latestRecord(program,member,kind);
      if ((old?.version??0)!==version || (revoke && (!old || old.revoked))) changed();
      const times=revoke?[Number(old.start_at),Number(old.end_at)]:shiftTimes(period);
      const position=revoke?old.role_number:role;
      const rate=event.roles[position-1]?.rate_psh;
      const from=Date.parse(event.starts_at)/1000,to=Date.parse(event.ends_at)/1000;
      if (!times || !Number.isInteger(position) || position<1 || position>3 || !Number.isInteger(rate) ||
          !Number.isFinite(from+to) || times[0]>=to || times[1]<=from ||
          (kind==='visit' && !revoke && Math.max(to,times[1])>Date.now()/1000)) invalid();
      const row=await db.disputes.record({kind,program,member,role:position,start:times[0],end:times[1],
        version:version+1,from:Math.min(from,times[0]),to:Math.max(to,times[1]),rate,author:owner,binding,revoked:!!revoke});
      if (!row) changed();
      versions.push(row.version);
    }
    return {versions};
  });
}

function readers(db) {
  const read=kind=>async key=>{
    const {program,member,range,...rest}=key;
    const row=await db.disputes.latestRecord(program,member,kind);
    if (!row?.active || row.revoked) return;
    const interval=[Number(row.start_at),Number(row.end_at)];
    const common={...rest,program,member,version:row.version,id:row.id,role:row.role_number,
      origin:digest(row.author_wallet),revoked:false,replacedBy:null};
    const details=kind==='visit'?{intervals:[interval]}:{valid:interval,rate:row.rate_psh,authority:row.author_binding};
    return {complete:true,coverage:[Number(row.coverage_start),Number(row.coverage_end)],
      records:[{...common,...details}]};
  };
  return {readAttendance:read('visit'),readAssignment:read('assignment')};
}

export const assessmentKey=id=>'participation-assessment:'+id;

// Only a narrow participant clarification identifies the disputed interval or
// asks to verify assignment. A free-text reply never supplies a trusted record.
export async function reconcileParticipation(ports,c) {
  const {repo}=ports;
  if (!repo.disputes || c.source!=='telegram' || c.status!=='in_review' || c.evidence || c.ref ||
      c.topic!=='reward' || requiresReview(c.text)) return false;
  if (/перевод|не (?:получ|приш|поступил)/iu.test(c.text) || !guidedTopics(c.text).length) return false;
  const claim=await subject(repo,c),{r,revision}=claim;
  if (!r || r.status!=='paid') return false;
  const thread=await readThread(repo,claim);
  if (!thread?.binding || thread.answer || thread.uid==null) return false;
  const options=guidedTopics(c.text);
  if (thread.selected && !options.includes(thread.selected)) return false;
  const topic=thread.selected==='role' ? 'amount' : thread.selected || disputeQuestion(c.text);
  if (!['duration','amount'].includes(topic)) return false;
  if (topic==='duration') {
    const interval=shiftTimes(thread.text);
    if (!interval) return false;
    claim.intervals=[interval];
  } else if (!/^проверить роль$/iu.test(thread.text) || (thread.selected!=='role' && !/ставк|рол[ьи]|помогал/iu.test(c.text))) return false;
  const sources=participationSources({...ports,...readers(repo)});
  const outcome=await assessParticipation({subject:topic,claim,sources});
  if (topic==='amount' && outcome.status==='explained') {
    const event=await ports.data.getEventByProgram(c.program);
    const role=event?.roles?.[r.role-1];
    if (!role || role.rate_psh!==outcome.rate) return false;
    outcome.text+=' Роль в программе — '+role.name.slice(0,100)+'.';
  }
  return repo.transaction(async db=>{
    await db.lockCase(c.id);
    await db.disputes.lockRecords(r.program,r.member);
    await db.disputes.lockEvidence(r.program,r.member);
    if ((await db.lockTelegramBinding(thread.uid,c.address))?.binding_id!==thread.binding) return false;
    const fresh=await subject(db,await db.getCase(c.id));
    if (fresh.revision!==revision || digest(await readThread(db,fresh))!==digest(thread) ||
        await db.getSetting('claim-signature:'+c.id)!==r.signature) return false;
    for (const ref of outcome.refs.filter(x=>x.kind)) {
      const row=await db.disputes.latestRecord(r.program,r.member,ref.kind==='attendance'?'visit':'assignment');
      if (!row?.active || row.revoked || row.id!==ref.id || !await db.disputes.lockReviewer(r.program,row.author_binding) ||
          !(await db.disputes.latestRecord(r.program,r.member,row.kind))?.active)
        return false;
    }
    const key=assessmentKey(c.id);
    const audit={revision,...outcome};
    const previous=await db.getSetting(key);
    if (!previous || digest(previous)!==digest(audit)) await db.setSetting(key,audit);
    if (outcome.status!=='explained') return false;
    await db.recordResolution(c.id,'arbiter',outcome.text);
    await db.saveCase({...fresh.c,status:'resolved',tx:r.tx,amount:r.amount,answer:outcome.text});
    return true;
  });
}

// Read-only inbox. An adjustment is not an issuer grant. LeafEconomy cannot
// settle a second Reward for the same program and member.
export async function corrections(repo) {
  const items=[];
  for (const c of await repo.listCases({reconciliation:true})) {
    const record=await repo.getSetting(assessmentKey(c.id));
    if (record?.status!=='correction_required') continue;
    const {r,revision}=await subject(repo,c);
    if (!r || record.revision!==revision) continue;
    let active=true;
    for (const ref of record.refs.filter(x=>x.kind)) {
      const row=await repo.disputes.latestRecord(r.program,r.member,ref.kind==='attendance'?'visit':'assignment');
      if (!row?.active || row.revoked || row.id!==ref.id) active=false;
    }
    if (active) items.push({report_id:c.id,revision,program:c.program,paid:r.amount,expected:record.expected,
      difference:record.expected-r.amount,reason:record.reasons[0]});
  }
  return {items};
}
