// Only the server constructs these readers. Never spread a complaint or model
// response into sources. Independent records are optional, not inferred.
import attendance from '../../web/js/attendance.js';
import { digest, inspect, participantCase, revisionOf } from './analysis.mjs';
import { subject as loadClaim } from './investigations.mjs';
import { explainAttendance } from './evidence.mjs';

const positive=n=>Number.isSafeInteger(n) && n>0;
const interval=v=>Array.isArray(v) && v.length===2 && Number.isSafeInteger(v[0]) &&
  v[0]>=0 && Number.isSafeInteger(v[1]) && v[1]>v[0] && v[1]<=253402282799;
const same=(a,b)=>digest(a)===digest(b);

export function participationSources({repo,net,ledger,data,readAttendance,readAssignment}) {
  return {
    async read(id,topic) {
      const current=await loadClaim(repo,await repo.getCase(id));
      const {c,r}=current;
      if (!r) return;
      const other=(await repo.listReports(r.member)).filter(x=>x.status==='paid' && x.key!==r.key)
        .flatMap(x=>x.intervals);
      const view=await net.snapshot(c.address);
      const log=await ledger.rewardSnapshot();
      if (!log.blockHash || view.block!==log.block || view.blockHash!==log.blockHash) return;
      const facts=await inspect(c,r,{...net,snapshot:async()=>view},{...ledger,rewardSnapshot:async()=>log},
        data,other,topic);
      const event=await data?.getEventByProgram(c.program);
      return {...current,facts,other,program:view.programs[c.program],rates:event?.roles.map(x=>x.rate_psh),
        blockHash:view.blockHash};
    },
    readAttendance,readAssignment,
  };
}

export async function assessParticipation({subject,facts,claim,sources}) {
  const refs=[];
  const result=(status,reason,text,details={})=>({status,reasons:[reason],refs,text,...details});
  const need=(code,text,details)=>result('need_evidence',code,text,details);
  const conflict=(code,text)=>result('conflict',code,text);
  const unavailable=()=>need('source_unavailable','Не удалось сверить актуальные версии источников.');
  const topic=subject==='role'?'amount':subject;
  if (!['amount','duration'].includes(topic) || !claim?.c?.id || !claim.revision || !sources?.read)
    return need('claim_required','Уточните обращение и предмет проверки.');
  try {
    const current=await sources.read(claim.c.id,topic);
    if (!current) return unavailable();
    const stamp=digest(current);
    const {c,r,revision,program:p,other,rates,facts:f}=current;
    if (!r || !participantCase(c) || c.id!==claim.c.id || revision!==claim.revision ||
        revisionOf(c,r)!==revision || c.program!==p?.id || r.program!==p.id || r.address!==c.address ||
        r.key!=='report:'+c.program+':'+r.member || !r.signature || !p.key ||
        (facts && (facts.block!==f.block || facts.revision && facts.revision!==revision ||
          facts.report_id && facts.report_id!==c.id || facts.flags?.length)))
      return conflict('revision_mismatch','Нужно перечитать дело и подписанный табель одной версии.');
    refs.push({report_id:c.id,revision,program:p.id,block:f.block,tx:r.tx});
    if (f.flags?.length) return {status:'conflict',reasons:f.flags,refs,text:'Обнаружено расхождение в проверке табеля и квитанции.'};
    if (!Array.isArray(f.flags) || !f.payments?.confirmed || f.payments.revision_mismatch ||
        r.status!=='paid' || !r.tx || r.amount!==r.expected || r.amount!==f.expected ||
        f.budget?.publication?.status!=='matched' || f.budget.reconciled!==true)
      return need('receipt_required','Нужны подтверждённая публикация и квитанция по этому табелю.');
    const rate=role=>positive(role) && positive(p.seats?.[role]) && positive(p.rate?.[role]) &&
      rates?.[role-1]===p.rate[role] ? p.rate[role] : null;
    if (!rate(r.role) || f.roles?.rate!==rate(r.role))
      return need('rate_required','Нужна опубликованная ставка по роли в табеле.');
    if (!Array.isArray(other) || !other.every(interval) || !p.sessions?.length ||
        !p.sessions.every(s=>interval([s.start,s.end]))) return unavailable();
    let signed;
    try { signed=attendance.normalize(r.intervals,p.sessions,other); }
    catch {return conflict('invalid_shift','Проверьте интервалы табеля и пересечения с другими выплатами.');}
    if (signed.total!==r.seconds || !same(signed.perSession,r.perSession) ||
        attendance.payout(signed.total,rate(r.role))!==r.amount)
      return conflict('calculation_mismatch','Расчёт табеля расходится с выплатой.');
    const recorded={seconds:r.seconds,rate:rate(r.role),paid:r.amount};
    const requested=claim.intervals;
    if (requested && (!Array.isArray(requested) || !requested.length || !requested.every(interval)))
      return need('intervals_required','Укажите дату и время начала и окончания каждой смены.',recorded);
    const periods=[...r.intervals,...(requested??[]),...p.sessions.map(s=>[s.start,s.end])];
    const range=[Math.min(...periods.map(v=>v[0])),Math.max(...periods.map(v=>v[1]))];
    const key={report_id:c.id,revision,member:r.member,program:p.id,event:p.key};
    const reads=[];
    async function evidence(read,kind) {
      const query={...key,range:[...range]};
      const log=await read?.(query);
      if (!log || !Array.isArray(log.records) || !log.records.length)
        return need(kind+'_missing',kind==='attendance'?'Нужны независимые отметки входа и выхода за всю смену.':
          'Нужно назначение на роль со сроком действия и ответственным.',recorded);
      if (log.records.length!==1) return conflict(kind+'_ambiguous','Есть несколько версий события. Нужно установить действующую.');
      const [row]=log.records;
      if (!row || Object.keys(key).some(k=>row[k]!==key[k]))
        return conflict(kind+'_mismatch','Запись относится к другому человеку, мероприятию или версии дела.');
      if (!row.id || !row.origin || !positive(row.version) || row.revoked!==false || row.replacedBy!==null ||
          log.complete!==true || !interval(log.coverage) || log.coverage[0]>range[0] || log.coverage[1]<range[1])
        return need(kind+'_incomplete','Нужна действующая запись и полный журнал за спорный период.',recorded);
      refs.push({kind,id:row.id,version:row.version,origin:row.origin});
      reads.push({read,query,stamp:digest(log)});
      return {row,coverage:log.coverage};
    }
    const marks=await evidence(sources.readAttendance,'attendance');
    if (!marks.row) return marks;
    const {intervals,role}=marks.row;
    if (!Array.isArray(intervals) || !intervals.length || !intervals.every(interval) ||
        intervals.some(([a,b])=>a<marks.coverage[0] || b>marks.coverage[1]))
      return need('marks_incomplete','Нужны парные отметки входа и выхода.',recorded);
    if (intervals.some(([a,b],i)=>intervals.slice(i+1).some(([x,y])=>a<y && b>x)))
      return conflict('shift_overlap','В журнале пересекаются две смены.');
    let actual;
    try { actual=attendance.normalize(intervals,p.sessions,other); }
    catch {return conflict('paid_overlap','Часть времени пересекается с другой оплаченной программой.');}
    const breakdown=explainAttendance(requested??intervals,p.sessions,actual);
    if (!breakdown || actual.perSession.some(n=>n>p.dayCap))
      return conflict('time_mismatch','Время не согласуется с расписанием и ограничениями.');
    if (topic==='duration' && !requested)
      return need('intervals_required','Укажите дату и интервалы спорной смены.',{...recorded,breakdown});
    if (requested && !same(attendance.normalize(requested,p.sessions).paidIntervals,actual.paidIntervals))
      return conflict('claimed_time_mismatch','Отметки и заявленное время дают разные оплачиваемые интервалы.');
    let effective=r.role;
    if (topic==='amount' || (role!=null && role!==r.role)) {
      const assignment=await evidence(sources.readAssignment,'assignment');
      if (!assignment.row) return assignment;
      const a=assignment.row;
      if (!positive(role) || !a.authority || !interval(a.valid) || marks.row.origin===a.origin)
        return need('work_required','Нужны независимые сведения о выполненной работе и назначении.');
      if (a.role!==role || intervals.some(([x,y])=>x<a.valid[0] || y>a.valid[1]))
        return conflict('assignment_mismatch','Назначение не совпадает с ролью или сроком работы.');
      if (!rate(role) || rate(role)!==a.rate)
        return need('rate_required','Нужна подтверждённая ставка для назначенной роли.');
      effective=role;
    }
    if (stamp!==digest(await sources.read(c.id,topic))) return unavailable();
    for (const {read,query,stamp} of reads) {
      const fresh=await read(query);
      if (!fresh || digest(fresh)!==stamp) return need('source_changed','Журнал исправлен во время проверки. Повторите сверку.');
    }
    const expected=attendance.payout(actual.total,rate(effective));
    const details={...recorded,breakdown,actualRole:effective,expected};
    if (!same(actual.paidIntervals,signed.paidIntervals) || effective!==r.role || expected!==r.amount)
      return result('correction_required',expected>r.amount?'underpayment':'basis_changed',
        'Основание выплаты отличается от табеля. Нужна проверка исправления организатором.',details);
    return result('explained','matched',
      'Учтено '+actual.total/60+' мин по ставке '+rate(effective)+' PSH/ч. Выплачено '+r.amount+' PSH. '+
      'Вне расписания '+breakdown.outside/60+' мин, сверх лимита '+breakdown.capped/60+' мин.'+
      (topic==='amount'?' Назначение и работа по роли № '+effective+' подтверждены.':''),details);
  } catch {return unavailable();}
}
