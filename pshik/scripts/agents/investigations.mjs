import { dispatcher } from './dispatch.mjs';
import { digest, inspect, participantCase, revisionOf } from './analysis.mjs';
import { guidedTopics, disputeQuestion, isUnclearReceiptQuery, isReceiptClaim } from './intent.mjs';
import { reject } from './tool-protocol.mjs';

export const revisionKey = id => 'agent:conversation:v1:'+id;
export const open = c => participantCase(c) && Number.isSafeInteger(c.program) && c.program>=0;

// Button values come only from the server-generated token, never a body field.
const confirmsAbsence = row => row.selected==='missing' && row.viaButton===true || isReceiptClaim(row.text);

// A participant may reply before the operator confirms the very same signed
// timesheet. Only bridge that one transition. Never reuse an organizer answer,
// a stale button token or a reply about another version of the facts.
export function pendingBasis({c,r}) {
  if (!r?.signature) return;
  return digest([c.id,c.address,c.text,c.ref,c.program,c.evidence?.revision,
    r.key,r.address,r.signature,r.submittedAt,r.role,r.intervals,r.seconds,r.expected]);
}

export async function readThread(db,{c,r,revision}) {
  const row=await db.getSetting(revisionKey(c.id));
  if (!row || row.revision===revision) return row ?? null;
  // A verified payment can arrive after a participant clarifies non-receipt.
  // Never carry over an organizer's answer or issue a button for the old version.
  if (r?.status==='paid' && open(c) && row.pendingBasis && row.pendingBasis===pendingBasis({c,r}) &&
      confirmsAbsence(row)) {
    if (row.selected==='missing') return {...row,revision};
    if (isUnclearReceiptQuery(c.text)) return {revision,text:row.text,received:row.received};
  }
  const e=c.evidence;
  if (!e || !r || !open(c) || c.status!=='in_review' || !r.signature ||
      e.program!==c.program || e.key!==r.key || e.signature!==r.signature ||
      e.expected!==r.expected || e.paid!==(r.status==='paid') ||
      row.revision!==revisionOf({...c,evidence:undefined},r)) return null;
  return {revision,text:row.text,received:row.received};
}

// Resolve all identities from PostgreSQL. Neither Telegram nor MCP can provide
// a member id, an address or an arbitrary report key to the evidence reader.
export async function subject(repo,c) {
  if (!c) reject('report_not_found',404);
  const program = c.program ?? c.evidence?.program;
  if (!Number.isSafeInteger(program) || program<0) return {c,revision:revisionOf(c,null)};
  const member = (await repo.getProfile(c.address))?.memberId;
  const r = member ? await repo.getReport('report:'+program+':'+member) : undefined;
  const scoped = {...c,program};
  return {c:scoped,r,revision:revisionOf(scoped,r)};
}

export function investigations({repo,net,ledger,data,timeoutMs=3000}) {
  const queue=dispatcher({concurrency:3,capacity:48});
  const pending=new Map(), latest=new Map();
  // Several cases on one page often refer to the same wallet. Share only the
  // in-flight network read. Each claim still checks its own signature, block
  // hash, revision and receipt. Never cache a completed or failed snapshot.
  const views=new Map();
  const readNet=net && Object.assign(Object.create(net),{
    snapshot(address) {
      if (!views.has(address)) {
        const view=Promise.resolve().then(()=>net.snapshot(address))
          .finally(()=>views.delete(address));
        views.set(address,view);
      }
      return views.get(address);
    },
  });
  async function clarificationTopic(input) {
    if (!open(input.c) || !isUnclearReceiptQuery(input.c.text)) return;
    const thread='thread' in input ? input.thread : await readThread(repo,input);
    if (thread) return disputeQuestion(input.c.text,thread.text);
  }
  async function collect(input) {
    const {c,r,revision}=input;
    const topic=await clarificationTopic(input);
    // A reply can change the evidence required without changing the report.
    const key=revision+':'+(topic ?? '');
    if (pending.has(key)) return pending.get(key);
    let expired=false, timer;
    // The deadline includes queue time. Never start, or cache, an expired read.
    const task = new Promise((resolve,fail)=>{
      timer=setTimeout(()=>{
        expired=true;
        fail(Object.assign(Error('evidence_timeout'),{status:503,code:'evidence_timeout'}));
      },timeoutMs);
      queue.submit(async()=>{
        if (expired) return;
        const otherPaid=r?.status==='pending' ? (await repo.listReports(r.member))
          .filter(row=>row.key!==r.key && row.member===r.member && row.status==='paid')
          .flatMap(row=>row.intervals) : [];
        const facts=await inspect(c,r,readNet,ledger,data,otherPaid,topic);
        if (expired) return;
        const current=await subject(repo,await repo.getCase(c.id));
        if (expired) return;
        if (current.revision!==revision || await clarificationTopic(current)!==topic)
          reject('stale_investigation',409);
        if (expired) return;
        const result={report_id:c.id,revision,bundle_id:digest([revision,topic,facts]),collected_at:Date.now(),findings:facts};
        if (latest.size>=256) latest.delete(latest.keys().next().value);
        latest.set(c.id,{result,topic});
        resolve(result);
      },error=>fail(error.status ? error : Object.assign(Error('evidence_unavailable'),
        {status:503,code:'evidence_unavailable'})));
    }).finally(()=>{clearTimeout(timer);pending.delete(key);});
    pending.set(key,task);
    return task;
  }
  async function facts(input) {
    try {return (await collect(input)).findings;}
    catch {return {flags:['source_unavailable'],next:'verify_records'};}
  }
  async function investigation(name,args) {
    if (name==='list_investigations') {
      const items=[];
      for (const c of (await repo.listCases()).filter(participantCase)) {
        const {revision}=await subject(repo,c);
        items.push({report_id:c.id,revision,status:c.status});
      }
      return {items};
    }
    const input=await subject(repo,await repo.getCase(args.report_id));
    if (!participantCase(input.c)) reject('case_scope',403);
    if (input.revision!==args.revision) reject('stale_investigation',409);
    if (name==='get_case_audit') return collect(input);
    const cached=latest.get(args.report_id);
    const saved=cached?.result;
    if (cached && cached.topic!==await clarificationTopic(input)) reject('stale_bundle',409);
    const age=Date.now()-saved?.collected_at;
    if (!saved || saved.revision!==args.revision || age<0 || age>30000) reject('refresh_case_audit',409);
    if (args.bundle_id!==saved.bundle_id) reject('stale_bundle',409);
    const field={get_payment_history:'payments',get_attendance_history:'attendance',
      get_role_history:'roles',get_budget_status:'budget'}[name];
    const data=saved.findings[field];
    if (!data) reject('evidence_unavailable',409);
    return {...args,block:saved.findings.block,data};
  }
  return {facts,investigation};
}

// An explicit private confirmation is scoped to the current wallet, report,
// and signature. Recheck under lock when consuming a grant or closing a case.
export async function confirmedMissing(db,input,thread) {
  const {c,r,revision}=input;
  return !!(thread?.selected==='missing' && thread.binding && thread.uid && !thread.answer &&
    thread.revision===revision && c.source==='telegram' && !c.ref && !c.evidence &&
    c.status==='in_review' && r?.signature && r.address===c.address &&
    guidedTopics(c.text).includes('missing') && confirmsAbsence(thread) &&
    await db.getSetting('claim-signature:'+c.id)===r.signature &&
    (await db.lockTelegramBinding(thread.uid,c.address))?.binding_id===thread.binding);
}
