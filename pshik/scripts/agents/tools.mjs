import { corrections } from './participation-journal.mjs';
import { eligibleReward } from './settlement.mjs';
import { randomUUID, createHash, timingSafeEqual } from 'node:crypto';
import { reconcile } from './reconciliation.mjs';
import { reject, validate } from './tool-protocol.mjs';
import { subject, readThread } from './investigations.mjs';
import { isReceiptClaim, isUnclearReceiptQuery } from './intent.mjs';
import attendance from '../../web/js/attendance.js';

const hash = text=>createHash('sha256').update(text).digest();
export function authorize(req,role,env) {
  const tokens={arbiter:env.PSH_ARBITER_MCP_TOKEN,issuer:env.PSH_ISSUER_TOKEN,auditor:env.PSH_AUDITOR_TOKEN,
    login:env.PSH_TELEGRAM_LINK_TOKEN,api:env.HACK_COIN_API_TOKEN,review:env.PSH_ARBITER_TOKEN};
  const key=tokens[role];
  const supplied=/^Bearer ([^\s]+)$/i.exec(req.headers.authorization || '')?.[1];
  if (!key || key.length<32 || key===env.PSH_CHAT_TOKEN || !supplied || Object.values(tokens).filter(t=>t===key).length!==1 ||
      !timingSafeEqual(hash(key),hash(supplied))) reject('unauthorized',401);
}

const ownerRole = c=>['organizer','event_attendance'].includes(c.source)?'issuer':'arbiter';
const investigationTools = new Set(['get_case_audit','list_investigations','get_payment_history',
  'get_attendance_history','get_role_history','get_budget_status']);
const auditKey='agent:audit:v1';
export function agentTools({repo,ledger,core},reader) {
  let running;
  async function audit() {
    if (!ledger) reject('source_unavailable',503);
    const [reports,cases,snapshot] = await Promise.all([repo.listReports(),repo.listCases(),ledger.rewardSnapshot()]);
    const a=reconcile({...snapshot,reports,cases,now:Math.floor(Date.now()/1000),grace:300});
    const info={audit_id:randomUUID(),block:a.block,checked_at:a.checkedAt,balanced:a.balanced,
      eligible:a.eligible,payments:a.paid,waiting:a.waiting.length,issues:a.issues.length};
    // Keep at most thirty summaries. No transaction ids, addresses or raw report keys.
    const groups=a.groups.map(g=>({...g,case_ids:[...new Set(a.issues
      .filter(i=>i.kind===g.kind && i.program===g.program).flatMap(i=>i.caseIds))]}));
    const previous=await repo.getSetting(auditKey);
    await repo.setSetting(auditKey,{info,groups,history:previous?[previous.info,...previous.history].slice(0,29):[]});
    return info;
  }
  async function auditor(name,args) {
    if (name==='get_audit_snapshot') return running ??= audit().finally(()=>{running=undefined;});
    const a=await repo.getSetting(auditKey);
    if (name==='get_audit_history') return {items:a?[a.info,...a.history]:[]};
    if (!a || args.audit_id!==a.info.audit_id) reject('stale_audit',409);
    if (name==='get_discrepancies') return {groups:a.groups.map(({case_ids,...g})=>g)};
    const group=a.groups[args.group ?? args.first];
    if (!group) reject('unknown_group');
    if (name==='get_related_cases') return {case_ids:group.case_ids};
    const focus=['balance','duplicate','orphan'].includes(group.kind)?'ledger':
      ['overlap','changed','unverified'].includes(group.kind)?'attendance':'receipts';
    if (args.focus!==focus) reject('invalid_focus');
    if (a.info.priority && a.info.priority.first!==args.first) reject('priority_recorded',409);
    a.info.priority={first:args.first,focus};
    await repo.setSetting(auditKey,a);
    return {audit_id:args.audit_id,priority:a.info.priority};
  }
  return async function invoke(role,name,args) {
    validate(role,name,args);
    if (role==='auditor') return auditor(name,args);
    if (role==='issuer' && name==='list_corrections') return corrections(repo);
    if (investigationTools.has(name)) return reader.investigation(name,args);
    if (name==='list_cases' || name==='list_applications')
      return {items:(await repo.listCases({queue:true})).filter(c=>ownerRole(c)===role).map(core.evidence)};
    const input=await subject(repo,await repo.getCase(args.report_id));
    const {c,r}=input;
    if (ownerRole(c)!==role) reject('case_scope',403);
    const e=c.evidence;
    if (!e || c.status!=='in_review' || !r || r.key!==e.key || e.signature!==r.signature ||
        (args.revision && e.revision!==args.revision)) reject('stale_evidence',409);
    const brief={report_id:c.id,revision:e.revision,status:c.status};
    if (name==='get_evidence') return core.evidence(c);
    if (name==='get_application') return {...brief,role:r.role,program:e.program};
    if (name==='get_attendance') return {seconds:r.seconds,sessions:r.perSession};
    if (['get_applicable_rules','get_reward_rules'].includes(name))
      return {minimum_seconds:attendance.MIN_SECONDS,hourly_rate:e.hourly_rate,rounding:'floor_total_seconds'};
    const facts=await reader.facts(input);
    const paid=facts.payments?.confirmed===true;
    const eligible=eligibleReward(r,e,facts);
    let direct=role==='issuer' || isReceiptClaim(c.text);
    if (!direct && isUnclearReceiptQuery(c.text)) {
      const thread=await readThread(repo,input);
      direct=typeof thread?.text==='string' && isReceiptClaim(thread.text);
    }
    const permitted=direct && paid && e.paid && e.expected===r.amount ? 'already_paid'
      : direct && eligible ? 'recommend_payment' : null;
    if (name==='get_operation') return {paid,amount:paid?r.amount:null,verified:!facts.flags.length,
      permitted,...(facts.payments?.revision_mismatch && {revision_mismatch:true})};
    if (name==='check_eligibility') return {eligible,paid,expected:e.expected};
    // Only the existing revision-aware backend can persist a recommendation.
    const outcome=args.outcome || 'needs_review';
    if (outcome!=='needs_review' && outcome!==permitted) reject('independent_review_required',409);
    const result=await core.recordRecommendation(c.id,{revision:e.revision,source:'external',outcome,
      explanation:args.explanation || 'Нужна проверка организатора.'});
    return {...brief,status:result.status};
  };
}
