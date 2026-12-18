import { venueCard } from './venue-workflow.mjs';
import { assessmentKey } from './participation-journal.mjs';
import { summary } from '../integration.mjs';
import { lockedSelection, receiptChoices } from './choice-receipt.mjs';
import { digest } from './analysis.mjs';
import { open, subject, revisionKey, readThread, pendingBasis } from './investigations.mjs';
import { guidedTopics, disputeQuestion, isReceiptClaim, multipleVenues, isUnclearReceiptQuery, requiresReview, subjectOf } from './intent.mjs';
import { documentRequest } from './evidence.mjs';
import { reviewTogether } from './review-team.mjs';
import { reject } from './tool-protocol.mjs';

export function reviewerGrants(raw) {
  const grants=new Map();
  if (!raw) return grants;
  const parsed=JSON.parse(raw);
  if (!parsed || typeof parsed!=='object' || Array.isArray(parsed)) throw Error('Invalid PSH_REVIEWERS');
  for (const [key,ids] of Object.entries(parsed)) {
    if (!/^(0|[1-9]\d*)$/.test(key) || !Number.isSafeInteger(Number(key)) ||
        !Array.isArray(ids) || !ids.every(n=>Number.isSafeInteger(n)&&n>0)) throw Error('Invalid PSH_REVIEWERS');
    grants.set(Number(key),new Set(ids));
  }
  return grants;
}

const questions = {
  duration:'Укажите дату и фактическое время начала и окончания смены.',
  amount:'Какую роль и ставку нужно проверить? Кто подтвердит вашу работу?',
  clarify:'Уточните своими словами, что нужно проверить по этому мероприятию.',
};
function reason(c,thread) {
  if (multipleVenues(c.text)) return;
  if (thread?.selected==='role') return 'amount';
  if (!thread && guidedTopics(c.text).includes('missing') && !isReceiptClaim(c.text)) return 'clarify';
  if (['amount','duration'].includes(thread?.selected)) return thread.selected;
  return disputeQuestion(c.text,thread?.text) || (subjectOf(c.text)==='clarify'?'clarify':undefined);
}
function details(facts,topic) {
  if (facts.flags.length || !facts.payments?.confirmed) return {};
  if (topic==='duration') return {time_breakdown:facts.attendance.breakdown};
  const history=facts.roles.registration;
  if (topic!=='amount' || history?.status!=='consistent') return {};
  const roles=history.events.filter(e=>e.action==='enroll').map(e=>e.role);
  const before=roles.at(-2),after=roles.at(-1);
  const managed=facts.budget.publication.status==='matched';
  return before && before!==after && after===facts.roles.recorded
    ? {registration_change:{before,after,...(managed && {managed})}} : {};
}
const pending = facts => facts.flags.some(flag=>['source_unavailable','stale_snapshot'].includes(flag));

function discrepancy(facts) {
  const request=documentRequest(facts);
  if (request?.kind==='adjustment') return {kind:'amount',expected:request.expected,recorded:request.recorded};
  if (request?.kind==='grounds') return {kind:'multiple'};
  if (request?.kind==='funding') return {kind:'budget'};
  if (facts.flags.length===1 && facts.flags[0]==='repeated_row') return {kind:'repeat'};
}

export function conversations({repo,net,ledger,reviewers,data},reader) {
  const choices=receiptChoices({repo,net,ledger,data});
  const assigned=(c,programs,owner)=>open(c) && c.address!==owner && programs.has(c.program);
  async function linked(db,uid,owner) {
    if (!owner || await db.linkedWallet(uid)!==owner) reject('wallet_not_found',404);
  }
  async function authorize(db,uid,owner) {
    await linked(db,uid,owner);
    const programs = await db.reviewPrograms?.(uid) ?? new Set();
    if (await db.isAdmin(owner)) {
      for (const [program, ids] of reviewers) {
        if (ids.has(uid) && !await data?.getEventByProgram?.(program)) programs.add(program);
      }
    }
    if (!programs.size) reject('review_forbidden',403);
    return programs;
  }
  async function describe(c,uid) {
    const result=summary(c);
    if (['already_paid','approved'].includes(c.status) && /^0x[0-9a-f]{64}$/i.test(c.tx)) result.tx=c.tx;
    // recordRecommendation closes a non-receipt claim without creating a new
    // payout row on that case. Show the original receipt only after a fresh check.
    if (c.status==='already_paid' && c.evidence?.paid && !result.tx &&
        ['site','telegram'].includes(c.source) && c.topic==='reward') {
      const current=await subject(repo,c);
      const facts=await reader.facts(current);
      if (facts.payments?.confirmed && !facts.flags.length && current.r.amount===c.evidence.expected &&
          (!c.ref || c.ref.toLowerCase()===current.r.tx.toLowerCase()))
        Object.assign(result,{amount:current.r.amount,tx:current.r.tx});
    }
    if (c.status==='resolved' && c.tx && /^0x[0-9a-f]{64}$/i.test(c.tx)) result.tx=c.tx;
    if (!open(c)) return result;
    const input=await subject(repo,c);
    const thread=await readThread(repo,input);
    const facts=await reader.facts({...input,thread});
    if (c.status==='in_review') {
      result.discrepancy=discrepancy(facts);
      if (facts.next==='explain_minimum' && isReceiptClaim(c.text))
        result.minimum_time={seconds:facts.attendance.seconds,required:facts.attendance.minimum};
      if (multipleVenues(c.text)) result.venue_program=c.program;
    }
    if (multipleVenues(c.text) || (repo.disputes && await repo.disputes.pair(c.id)))
      await venueCard(repo,input,uid,result);
    if (facts.payments?.revision_mismatch) result.payment_revision_mismatch=true;
    if (pending(facts)) result.check_pending=true;
    const offer=thread ? undefined : await choices.offer(input,uid);
    if (offer?.buttons) result.receipt_choices=offer.buttons;
    if (offer?.selected || thread?.selected) result.selected_subject=offer?.selected || thread.selected;
    const topic=reason(c,thread ?? offer);
    if (facts.payments?.confirmed && !facts.flags.length) {
      if (isReceiptClaim(c.text) || (topic==='clarify' && isUnclearReceiptQuery(c.text) && thread &&
          isReceiptClaim(thread.text))) result.matched_reward={amount:input.r.amount,tx:input.r.tx};
      Object.assign(result,details(facts,topic));
    }
    if (thread) {
      result.clarification_received=true;
      if (['duration','amount'].includes(topic) && ((reviewers.get(c.program)?.size && !await data?.getEventByProgram?.(c.program)) || (await repo.eventReviewers?.(c.program))?.length) &&
          !facts.flags.length && facts.payments?.confirmed) {
        result.team_answered=!!thread.answer;
        result.team_advice=thread.recommendation || (topic==='duration'?'ask_duration':'ask_rate');
      }
    } else if (topic && (topic==='clarify' || offer?.selected || facts.payments?.confirmed) && !result.discrepancy) {
      result.question=questions[topic];
      if (repo.disputes && !requiresReview(c.text)) {
        if (topic==='duration') result.question+=' Формат ГГГГ-ММ-ДД ЧЧ:ММ ЧЧ:ММ по Екатеринбургу.';
        if (topic==='amount' && /ставк|рол[ьи]|помогал/iu.test(c.text)) result.question+=' Для сверки назначения ответьте «проверить роль».';
      }
      result.revision=input.revision;
    }
    if (repo.disputes && thread) {
      const audit=await repo.getSetting(assessmentKey(c.id));
      if (audit?.revision===input.revision) result.evidence_note=audit.text;
    }
    return result;
  }
  async function reports(uid,owner,params,limit) {
    const code=params.get('reply_code')?.toLowerCase(), id=params.get('report_id');
    if ((code!=null && (!/^[a-f0-9]{8}$/.test(code) || id!==null || params.getAll('reply_code').length!==1)) ||
        (id!==null && (!/^[a-zA-Z0-9._-]{1,64}$/.test(id) || params.getAll('report_id').length!==1)))
      reject('invalid_report',422);
    const page=params.get('page');
    if (page!==null && (code!=null || id!==null || params.getAll('page').length!==1 ||
        !/^(?:0|[1-9][0-9]{0,3})$/.test(page))) reject('invalid_page',422);
    const start=Number(page ?? 0)*limit;
    let more=false;
    let list=(await repo.listCases({wallet:owner})).filter(c=>['telegram','site'].includes(c.source));
    if (id!==null) list=list.filter(c=>c.id===id);
    else if (code) {
      const match=[];
      for (const c of list.filter(open)) {
        const {revision}=await subject(repo,c);
        if (revision.startsWith(code)) match.push(c);
      }
      list=match.length===1?match:[];
    } else {
      more=list.length>start+limit;
      list=list.slice(start,start+limit);
    }
    const items=await Promise.all(list.map(c=>describe(c,uid)));
    await linked(repo,uid,owner);
    return {items:code?items.filter(i=>i.revision?.startsWith(code)):items,...(more && {more})};
  }
  async function clarify(uid,owner,{id,revision,text}) {
    if (typeof id!=='string' || typeof revision!=='string' || typeof text!=='string' ||
        !text.trim() || text.length>800) reject('invalid_report',422);
    const c=await repo.getCase(id);
    if (!open(c) || c.address!==owner) reject('report_not_found',404);
    const current=await describe(c,uid);
    if (!current.question || current.revision!==revision) reject('stale_question',409);
    await repo.transaction(async db=>{
      await db.lockCase(id);
      await linked(db,uid,owner);
      const input=await subject(db,await db.getCase(id));
      if (input.revision!==revision || input.c.address!==owner || await readThread(db,input))
        reject('stale_question',409);
      const binding=(await db.lockTelegramBinding?.(uid,owner))?.binding_id;
      if (db.disputes && !binding) reject('link_changed',409);
      if (binding && await lockedSelection(db,input,uid,binding)!==current.selected_subject)
        reject('stale_question',409);
      const selected=current.selected_subject ||
        (input.r?.signature && binding && !c.ref && !c.evidence && isReceiptClaim(text) &&
         guidedTopics(c.text).includes('missing') && !isUnclearReceiptQuery(c.text) ? 'missing' : undefined);
      await db.setSetting(revisionKey(id),{revision,uid,binding,selected,text:text.trim(),received:Date.now(),
        pendingBasis:input.r?.status==='pending' ? pendingBasis(input) : undefined});
    });
    const result=await describe(await repo.getCase(id),uid);
    await linked(repo,uid,owner);
    return result;
  }
  async function entry(c) {
    if (!open(c)) return;
    const input=await subject(repo,c);
    const thread=await readThread(repo,input);
    const topic=reason(c,thread);
    if (!thread || !['amount','duration'].includes(topic)) return;
    return {...input,thread,topic,token:digest([input.revision,thread.text,thread.received]).slice(0,24)};
  }
  async function candidates(uid,owner) {
    const programs=await authorize(repo,uid,owner);
    return (await repo.listCases()).filter(c=>assigned(c,programs,owner));
  }
  async function inbox(uid,owner,page,route) {
    if (!Number.isSafeInteger(page) || page<0 || page>10000) reject('invalid_page',422);
    const checks=route==='reviews/checks',answered=route==='reviews/answered';
    const binding=checks && repo.telegramStatus ? (await repo.telegramStatus(owner))?.binding_id : undefined;
    if (checks && repo.telegramStatus && !binding) reject('review_forbidden',403);
    const list=[];
    for (const c of await candidates(uid,owner)) {
      if (checks) {
        if (['in_review','needs_review'].includes(c.status)) list.push(c);
      } else {
        const item=await entry(c);
        if (item && (answered ? item.thread.actor===owner : !item.thread.answer)) list.push(item);
      }
      if (list.length>page*3+3) break;
    }
    let incomplete=false;
    const items=await Promise.all(list.slice(page*3,page*3+3).map(async candidate=>{
      // Skip earlier pages without reading all their profiles and reports again.
      const item=checks?await subject(repo,candidate):candidate;
      const {c,r,thread,token}=item;
      const title=(await net.getProgram(c.program))?.title?.slice(0,160);
      if (!title) {
        incomplete=true;
        return;
      }
      const facts=await reader.facts(item);
      if (pending(facts)) {
        incomplete=true;
        return;
      }
      if (checks) {
        const request=documentRequest(facts);
        return request?{report_id:c.id,title,request}:undefined;
      }
      if (!facts.payments?.confirmed || facts.flags.length) return;
      const {topic}=item;
      return {report_id:c.id,title,token,subject:topic,seconds:r.seconds,role:r.role,
        managed:facts.budget.publication.status==='matched',rate:facts.roles.rate,
        amount:r.amount,claim:c.text,clarification:thread.text,answer:thread.answer,
        recommendation:thread.recommendation,...details(facts,topic)};
    }));
    const allowed = await authorize(repo,uid,owner);
    if (binding && (await repo.telegramStatus(owner))?.binding_id!==binding) reject('review_forbidden',403);
    if (list.slice(page*3,page*3+3).some(item=>!assigned(item.c ?? item,allowed,owner))) reject('review_forbidden',403);
    return {items:items.filter(Boolean),more:list.length>page*3+3,...(incomplete && {incomplete})};
  }
  async function answer(uid,owner,{token,choice,minutes}) {
    if (!/^[a-f0-9]{24}$/.test(token)) reject('invalid_review',422);
    const found=[];
    for (const c of await candidates(uid,owner)) {
      const item=await entry(c);
      if (item?.token===token) found.push(item);
    }
    if (found.length!==1) reject('review_changed',409);
    const item=found[0],{c,r,topic}=item;
    if (!['matches','manual',topic==='duration'?'minutes':'different'].includes(choice) ||
        (choice==='minutes'? !Number.isSafeInteger(minutes)||minutes<0||minutes>44640 : minutes!==undefined))
      reject('invalid_review',422);
    const answer={choice,...(choice==='minutes'?{minutes}:{})};
    const facts=await reader.facts(item);
    if (facts.flags.length || !facts.payments?.confirmed) reject('review_changed',409);
    const evidence={hourly_rate:facts.roles.rate,expected:r.expected,seconds:r.seconds};
    const result=await reviewTogether({subject:topic,report:r,evidence},
      {issuer:()=>net.snapshot(c.address),auditor:ledger.rewardSnapshot},answer);
    const recommendation=result.arbiter.recommendation;
    if (recommendation==='retry_checks') reject('review_unavailable',503);
    return repo.transaction(async db=>{
      await db.lockCase(c.id);
      const allowed=await authorize(db,uid,owner);
      const current=await subject(db,await db.getCase(c.id));
      const thread=await readThread(db,current);
      if (!assigned(current.c,allowed,owner) || !thread ||
          digest([current.revision,thread.text,thread.received]).slice(0,24)!==token) reject('review_changed',409);
      if (thread.answer) {
        if (thread.actor!==owner || thread.answer.choice!==choice || thread.answer.minutes!==minutes)
          reject('review_changed',409);
        return {recommendation:thread.recommendation};
      }
      await db.setSetting(revisionKey(c.id),{...thread,answer,actor:owner,recommendation,answered:Date.now()});
      return {recommendation};
    });
  }
  async function choose(uid,owner,token) {
    const id=await choices.choose(uid,owner,token);
    const c=await repo.getCase(id);
    const result=await describe(c,uid);
    await linked(repo,uid,owner);
    return {...result,choice_program:c.program};
  }
  return {reports,clarify,inbox,answer,linked,choose};
}
