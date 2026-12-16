import { randomBytes, createHmac } from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fail } from './management-db.mjs';
import { requiresReview } from '../scripts/agents/intent.mjs';

const key = randomBytes(32);
const clean = text => text.normalize('NFKC').toLowerCase().replace(/ё/g,'е').replace(/\s+/gu,' ').trim();
const words = text => ' ' + clean(text).replace(/[^\p{L}\p{N}]+/gu,' ').trim() + ' ';
const includes = (line,value) => value && words(value).trim() && words(line).includes(words(value));
const signature = input => createHmac('sha256',key).update(JSON.stringify(input)).digest('hex');

export function canIssue(admin,event) {
  return event.chain_program_id != null && !admin.disabled_at && (admin.can_manage_admins || event.created_by === admin.id);
}

// A draft only selects a signed attendance record. Text and attachments never
// supply a rate, duration, destination address or authorization to transfer.
export function preview(admin,event,text,expires=Date.now()+300000) {
  if (!canIssue(admin,event)) fail(403,'event_access_required','Нужен создатель мероприятия или главный администратор');
  const lines=text.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  if (!lines.length || lines.length>25) fail(422,'invalid_batch','Нужно от 1 до 25 непустых строк');
  const selected=new Set();
  return lines.map((reason,i)=>{
    const bad=message=>fail(422,'clarify_request','Строка '+(i+1)+'. '+message);
    if (reason.length>400 || requiresReview(reason) || /^[=+@-]/.test(reason) ||
        /\d+\s*(?:psh|пш|монет|листик|час|минут)|\b0x[\da-f]{40}\b.*\b0x[\da-f]{40}\b/iu.test(reason))
      bad('Укажите участника и основание. Размер награды определяется табелем.');
    const matches=event.reports.filter(r=>includes(reason,r.address) || includes(reason,r.student_name));
    if(matches.length!==1) bad('Нужен один участник с подписанным табелем. Укажите точное имя или адрес кошелька.');
    const [r]=matches;
    if(!r.actions.confirm || selected.has(r.key)) bad('Табель уже выбран или недоступен для подтверждения.');
    selected.add(r.key);
    const rate=event.roles[r.role-1]?.rate_psh;
    if(!rate || !r.signature || !r.expected || Math.floor(rate*r.seconds/3600)!==r.expected)
      bad('Сначала проверьте ставку и подпись табеля.');
    const item={event:event.title,program:event.chain_program_id,student:r.student_name,address:r.address,
      role:r.role_name,seconds:r.seconds,rate,amount:r.expected,reason,expires};
    return {...item,token:signature([admin.id,event.id,r.key,r.signature,item])};
  });
}

export async function confirmDraft(events,admin,event,{reason,expires,token}) {
  if(expires<Date.now()) fail(409,'draft_expired','Сформируйте заявку заново');
  const [draft,...rest]=preview(admin,event,reason,expires);
  if(rest.length || token!==draft.token) fail(409,'draft_changed','Табель или заявка изменились');
  const r=event.reports.find(x=>x.address===draft.address);
  const c=await events.attendanceAction(admin.id,'confirm',r.key,undefined,event.id,{reason,signature:r.signature});
  return {id:c.id,status:c.status};
}

let importing=false;
export async function importLocal(kind,encoded) {
  if (importing) fail(429,'import_busy','Дождитесь обработки предыдущего файла');
  if (!['xlsx','voice'].includes(kind) || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length>800000)
    fail(422,'invalid_file');
  if (kind==='voice' && !process.env.PSH_VOSK_MODEL)
    fail(503,'speech_unavailable','На сервере не настроена локальная модель Vosk');
  const python=process.env.PSH_IMPORT_PYTHON || (process.platform==='win32'?'python':'python3');
  const helper=fileURLToPath(new URL('./issuer_input.py',import.meta.url));
  importing=true;
  try {
    return await new Promise((resolve,reject)=>{
      const child=execFile(python,['-I',helper,kind],{timeout:30000,maxBuffer:64000,windowsHide:true,
        env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,PSH_VOSK_MODEL:process.env.PSH_VOSK_MODEL}},
        (error,stdout)=>{
          if(error || !stdout.trim() || stdout.length>10000){
            const unavailable=error?.code==='ENOENT' || error?.code===3;
            reject(Object.assign(Error(unavailable?'Проверьте локальный обработчик файлов':'Не удалось прочитать файл. Проверьте формат и содержимое.'),
              {status:unavailable?503:422,code:unavailable?'import_unavailable':'invalid_file'}));
          } else resolve({text:stdout.trim()});
        });
      child.stdin.on('error',()=>{});
      child.stdin.end(Buffer.from(encoded,'base64'));
    });
  } finally { importing=false; }
}
