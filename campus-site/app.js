import {icon,emblem,eventFeed,catalog,terminal,pick} from './showcase.js';
const $=s=>document.querySelector(s), view=$('#view'),status=$('#status');
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const items=['Напиток','Стикерпак','Мерч института','Обед в столовой'],prices=[10,20,60,30],art=['☕','✿','◈','♨'];
const roles=['','Участник','Волонтёр','Ведущий'],rates=[0,6,10,14],stage=['','Торги открыты','К выдаче','Выдан','Раунд закрыт','Возвращено'];
let w,signer,busy=false;
const call=async(action,data={})=>{const r=await fetch('/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});const j=await r.json();if(!r.ok)throw Error(j.error);return j};
const btn=(a,t,cls='')=>'<button class="'+cls+'" data-action="'+a+'">'+t+'</button>';
const link=(a,t)=>'<a class="btn light" href="#'+a+'">'+t+'</a>';
const field=(id,label,value,min,max)=>'<label>'+label+'<input type="number" id="'+id+'" value="'+value+'" min="'+min+'" max="'+max+'" required></label>';
const heading=(text,sub='')=>'<h1>'+text+'</h1>'+(sub?'<p>'+sub+'</p>':'');
const section=(t,body)=>'<section class="panel"><h2>'+t+'</h2>'+body+'</section>';
const money=v=>BigInt(v).toLocaleString('ru-RU')+' PSH';
const deadline=s=>new Date(Number(s)*1000).toLocaleString('ru-RU',{timeZone:'Asia/Yekaterinburg'});
function consent(text){const d=$('#confirm');$('#details').textContent=text;d.returnValue='no';d.showModal();return new Promise(ok=>d.addEventListener('close',()=>ok(d.returnValue==='yes'),{once:true}))}

document.querySelectorAll('nav a').forEach(a=>a.insertAdjacentHTML('afterbegin',icon(a.hash.slice(1))));
let board=null;
async function readBoard(){board=await call('board')}
function hero(title,big,sub){return '<section class="hero"><div class="herocopy"><span class="overline"><i></i> ИРИТ–РТФ / УРФУ</span><p>'+title+'</p><strong>'+big+'</strong><p>'+sub+'</p></div><div class="heroart"><div class="sun"></div><img src="/assets/mascot/st-coins.png" alt="Маскот Листик Пшик"></div></section>'}
function profileDashboard(){
 const free=BigInt(w.available),locked=BigInt(w.blocked),all=free+locked;
 const pct=all?Number(locked*1000n/all)/10:0;
 const recent=w.history.slice(0,4);
 // Count visible wallet records by block ranges, including zero-activity ranges.
 const end=Math.max(0,...w.history.map(t=>t.block)),step=Math.max(1,Math.ceil((end+1)/12));
 const bins=Array.from({length:12},(_,i)=>w.history.filter(t=>Math.floor(t.block/step)===i).length);
 const peak=Math.max(1,...bins);
 const bars=bins.map((n,i)=>'<div class="barCol" title="Блоки '+i*step+'–'+Math.min((i+1)*step-1,end)+': '+n+'"><span style="height:'+Math.max(2,100*n/peak)+'%"></span></div>').join('');
 const rows=recent.map(t=>'<details class="txn"><summary><i>'+icon(t.label==='Зачисление'?'down':'history')+'</i><span>'+esc(t.label)+'<small>Блок '+t.block+'</small></span><b>'+money(t.sum)+'</b></summary><code>'+esc(t.tx)+'</code></details>').join('');
 const nick=esc(w.name),short=w.addr.slice(0,6)+'…'+w.addr.slice(-4);
 return '<div class="vault"><div class="vaultTop"><div><small>ПРОФИЛЬ УЧАСТНИКА</small><h1>Мой кошелёк</h1></div><div class="userPill">'+icon('user')+' '+nick+'</div></div><div class="vaultGrid"><div class="plastic"><div class="cardTop"><b>'+emblem+' пшик</b><span>CAMPUS CARD</span></div><div class="chipMark" aria-hidden="true"></div><div class="fundLabel">Доступно на карте</div><strong>'+money(free)+'</strong><div class="cardFoot"><span>'+nick+'</span><span>•••• '+w.addr.slice(-4)+'</span></div></div><section class="vaultBox activity"><div class="boxHeader"><h2>Активность кошелька</h2>'+icon('market')+'</div><strong>'+w.history.length+'</strong><small>записей в истории</small><div class="bars" role="img" aria-label="Количество записей истории по диапазонам блоков">'+bars+'</div><div class="axis"><span>Блок 0</span><span>Блок '+end+'</span></div></section><section class="vaultBox shortcuts"><h2>Быстрые действия</h2>'+[['send','up','Перевести'],['receive','down','Получить'],['market','market','Перейти на биржу']].map(([route,k,t])=>'<a href="#'+route+'">'+icon(k)+' '+t+'<span>↗</span></a>').join('')+'</section><section class="vaultBox allocation"><h2>Мои листики</h2><div class="holdings"><div class="ring" style="--pct:'+pct+'%">'+emblem+'</div><div><p>Доступно <b>'+money(free)+'</b></p><p>В резерве <b>'+money(locked)+'</b></p></div></div><div class="substat">Лично заработано <b>'+money(w.earned)+'</b></div></section><section class="vaultBox ledger"><div class="boxHeader"><h2>Последние операции</h2><a href="#history">Все ↗</a></div>'+(rows||'Операций пока нет.')+'</section><section class="vaultBox identity"><h2>Мой профиль</h2><p>Адрес кошелька</p><button class="copyAddr" data-action="copy" aria-label="Скопировать адрес кошелька">'+short+' ⧉</button><div class="settingsLinks"><a href="#orders">Мои заказы ↗</a><a href="#support">Обращения ↗</a><a href="#operator">Рабочий кабинет ↗</a></div>'+btn('backup','Скачать копию ключа','lockBtn')+' · '+btn('lock','Заблокировать','lockBtn')+'</section></div></div><div class="striphead belowVault"><h2>Афиша кампуса</h2><a href="#events">Все события ↗</a></div>'+eventFeed(true);
}
function render(){
 const aliases={'/':'wallet','/wallet':'profile','/wallet/send':'send','/wallet/receive':'receive','/wallet/scan':'catalog','/activity':'history','/events/school':'school','/join':'unlock-profile','/inbox':'history'};
 const legacy=location.hash.slice(1);
 if(legacy.startsWith('/')){
  const parts=legacy.split('/');
  if(parts[1]==='activity' && parts[2]){location.replace('#receipt-'+encodeURIComponent(parts[2]));return;}
  const route=aliases[legacy]||({'activity':'history','orders':'orders','market':'market','catalog':'catalog','events':'events'}[parts[1]])||parts[1];
  location.replace('#'+route);return;
 }
 const page=location.hash.slice(1)||'wallet',logged=!!(w&&signer);
 document.querySelectorAll('nav a').forEach(a=>{const current=a.hash==='#'+page||(page==='school'&&a.hash==='#events');a.classList.toggle('current',current);if(current)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current')});
 if(page==='events'){view.innerHTML=heading('Афиша кампуса','Ближайшие встречи, практикумы и события с наградой за участие.')+eventFeed();return}
 if(page==='catalog'){view.innerHTML=heading('Каталог кампуса','Еда и мерч, на которые можно потратить листики.')+catalog(board?.stock,logged)+(logged?link('orders','Мои заказы'):'');return}
 if(page==='market'){view.innerHTML=heading('Биржа кампуса')+terminal(board,logged?w:null,field,btn,deadline,stage);return}
 if(!logged&&page==='wallet'){
 view.innerHTML=hero('Студенческий кошелёк','Твой вклад<br>виден.','Участвуй в событиях и трать заработанные листики в кампусе.')+'<div class="actionbar"><a class="btn" href="#unlock-profile">Открыть кошелёк '+icon('arrow')+'</a><a href="#events">Найти событие ↗</a></div><div class="striphead"><h2>В фокусе кампуса</h2><a href="#events">Вся афиша ↗</a></div>'+eventFeed(true);return;
 }
 if(!logged){
 const existing=localStorage.getItem('leaf-keystore');
 view.innerHTML=hero('Студенческий кошелёк','Твой вклад виден','Листики за участие в жизни института.')+section(existing?'Открыть кошелёк':'Новый демо-кошелёк','<form class="compact" id="unlock">'+(existing?'':'<label>Имя в демо<input id="name" maxlength="40"></label><details><summary>Восстановить кошелёк из файла</summary><label>Зашифрованный JSON<input type="file" id="restore" accept=".json,application/json"></label></details>')+'<label>Пароль этого устройства<input id="pass" type="password" minlength="8" required></label><p>Ключ хранится в зашифрованном виде в этом браузере. В демо совет подтверждает допуск и выделяет 164 PSH из тестовой казны.</p><button>Продолжить</button></form>');return;
 }
 if(page==='wallet')view.innerHTML=hero('Доступно в кошельке',money(w.available),'В резерве '+money(w.blocked)+' · заработано '+money(w.earned))+'<div class="actionbar">'+link('profile',icon('wallet')+' Мой кошелёк')+link('send',icon('up')+' Перевести')+link('receive',icon('down')+' Получить')+link('history',icon('history')+' Квитанции')+'</div><div class="striphead"><h2>В фокусе кампуса</h2><a href="#events">Вся афиша ↗</a></div>'+eventFeed(true);
 else if(page==='school')view.innerHTML=heading('События')+section('Школа прототипирования','<span class="tag">Правило №1 · фонд 1 200 PSH</span><p>Проектная лаборатория · два дня, с 10:00 до 13:00 по Екатеринбургу. Организатор подтверждает фактическое время. Минимум — 30 минут за программу.</p>'+(w.role?'<h3>'+roles[w.role]+' · '+rates[w.role]+' PSH/ч</h3>'+(w.paid?'<p>Начислено '+money(w.earned)+'</p>':field('first','День 1 · фактические минуты',w.report?.[0]??90,0,180)+field('second','День 2 · фактические минуты',w.report?.[1]??120,0,180)+btn('report','Передать время организатору')+(w.report?'<p>На проверке · '+w.report.join(' + ')+' мин</p>':'')):['Участник','Волонтёр'].map((r,i)=>'<p>'+r+' · '+rates[i+1]+' PSH/ч · свободно '+w.seats[i]+' мест '+btn('enroll:'+ (i+1),'Записаться')+'</p>').join(''))+'<p>'+link('support','Уточнить время')+'</p>');
 else if(page==='send')view.innerHTML=heading('Перевести PSH')+section('Получатель','<label>Адрес допущенного кошелька<input id="to" value="'+w.peer+'"></label><small>Предзаполнен адрес второго тестового студента.</small>'+field('amount','Сумма в PSH',5,1,100000)+btn('transfer','Проверить перевод'));
 else if(page==='receive')view.innerHTML=heading('Получить PSH')+section('Адрес в тестовой сети 734903','<code>'+w.addr+'</code><p>'+btn('copy','Скопировать адрес')+'</p>');
 else if(page.startsWith('receipt-')){
  const entry=w.history.find(t=>t.tx===page.slice(8));
  view.innerHTML=heading('Квитанция')+(entry?section(esc(entry.label),'<strong>'+money(entry.sum)+'</strong><p>Подтверждено в блоке '+entry.block+'</p><code>'+esc(entry.tx)+'</code>'):section('Операция не найдена','Проверьте историю открытого кошелька.'))+link('history','К истории');
 }
 else if(page==='history')view.innerHTML=heading('Квитанции')+section('Подтверждённые операции',w.history.map(t=>'<details class="line"><summary>'+t.label+' · '+money(t.sum)+'</summary>Блок '+t.block+'<br><code>'+t.tx+'</code><p><a href="#receipt-'+t.tx+'">Открыть квитанцию ↗</a></p></details>').join('')||'Пока пусто');
 else if(page==='orders')view.innerHTML=heading('Мои заказы')+section('Получение в кампусе',w.books.map(o=>'<p class="line">№'+o.id+' · '+items[o.item]+' · '+money(o.amount)+(o.rub!=='0'?' + '+Number(o.rub)/100+' ₽ (тестовый чек)':'')+' · '+['','К выдаче','Выдан','Возвращён'][o.stage]+'</p>').join('')||'Заказов пока нет.');
 else if(page==='support')view.innerHTML=heading('Обращение')+section('Сверка табеля','<label>Что нужно проверить?<input id="appeal" maxlength="500" value="'+esc(w.appeal)+'"></label>'+btn('appeal','Сохранить обращение'));
 else if(page==='operator')view.innerHTML=heading('Рабочий кабинет','Демонстрационные роли доступны на этом локальном компьютере.')+section('Организатор',w.report?'<p>'+esc(w.name)+' · табель '+w.report.join(' + ')+' мин · ставка '+rates[w.role]+' PSH/ч</p>'+(w.paid?'Выплата подтверждена':btn('settle','Подтвердить выплату')):'Студент ещё не передал время.')+section('Партнёр · выдача',w.books.filter(o=>o.stage===1).map(o=>'<p>Заказ №'+o.id+' · '+items[o.item]+' '+btn('issue:'+o.id,'Подтвердить выдачу')+' '+btn('refund:'+o.id,'Вернуть PSH','light')+'</p>').join('')||'Нет ожидающих заказов.')+section('Ведение торгов',w.market.filter(l=>l.stage<=2).map(l=>'<p>Лот №'+l.id+' · '+stage[l.stage]+' '+(l.stage===1?btn('rival:'+l.id,'Лимит соперника 125','light')+' '+btn('finish:'+l.id,'До полуночи и закрыть раунд'):btn('deliver:'+l.id,'Подтвердить выдачу')+' '+btn('cancelLot:'+l.id,'Вернуть оплату','light'))+'</p>').join('')+btn('new:0','Добавить НКИ','light')+' '+btn('new:1','Добавить место','light'))+section('Казна','Выпуск '+money(w.supply)+' · свободно '+money(w.treasury)+' · остаток фонда программы '+money(w.fund));
 else view.innerHTML=profileDashboard();
}
async function refresh(){w=await call('state');await readBoard();if(location.hash.startsWith('#unlock-')){location.hash=location.hash.slice(8)||'wallet'}render()}
async function signed(method,args,text){
 if(!await consent(text))return;
 const data=new ethers.Interface(w.abi).encodeFunctionData(method,args);
 const {nonce}=await call('nonce');
 const raw=await signer.signTransaction({to:w.contract,data,nonce,type:0,gasPrice:0,gasLimit:1200000,chainId:734903});
 localStorage.setItem('leaf-pending',raw);
 const r=await call('submit',{raw});localStorage.removeItem('leaf-pending');status.textContent='Подтверждено в блоке '+r.block+' · '+r.hash;
}
const numeric=id=>{const input=document.getElementById(id);if(!input.checkValidity()||!/^\d+$/.test(input.value))throw Error('Проверьте сумму или количество');return BigInt(input.value)};
const op=()=>ethers.hexlify(ethers.randomBytes(32));
async function execute(action){
 const [a,k]=action.split(':'),n=Number(k);
 if(a==='backup'){
  const blob=new Blob([localStorage.getItem('leaf-keystore')],{type:'application/json'});
  const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='pshik-wallet-'+w.addr+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);return;
 }
 if(a==='copy'){await navigator.clipboard.writeText(w.addr);status.textContent='Адрес скопирован';return}
 if(a==='lock'){signer=null;w=null;location.hash='wallet';render();return}
 if(a==='enroll')await signed('enroll',[n],'Записаться в роли «'+roles[n]+'» по тарифу '+rates[n]+' PSH/ч?');
 if(a==='report')await call('attendance',{first:Number(numeric('first')),second:Number(numeric('second'))});
 if(a==='settle')await call('confirm');
 if(a==='appeal')await call('appeal',{text:$('#appeal').value});
 if(a==='transfer'){const amount=numeric('amount'),to=ethers.getAddress($('#to').value);await signed('transfer',[to,amount,op()],'Перевести '+amount+' PSH на '+to+'?')}
 if(a==='order'){const disc=n===3?numeric('discount'):0n;await signed('order',[n,disc,op()],'Зарезервировать '+(n===3?disc:prices[n])+' PSH за «'+items[n]+'»?'+(n===3?' Остаток тестового чека '+(250-Number(disc))+' ₽.':''))}
 if(a==='bid'){const limit=numeric('limit'+n),lot=w.market.find(l=>l.id===n),after=BigInt(w.available)+BigInt(lot.hold)-limit;if(after<0n)throw Error('Недостаточно свободных PSH');await signed('bid',[n,limit],(limit<BigInt(lot.start)?'Предложить цену для следующего раунда':'Лимит ставки')+': '+limit+' PSH. При резерве останется '+after+' PSH.')}
 if(a==='issue'||a==='refund')await call('resolve',{id:n,issue:a==='issue'});
 if(a==='deliver'||a==='cancelLot')await call('deliver',{id:n,issue:a==='deliver'});
 if(a==='new')await call('openlot',{kind:n});
 if(a==='rival')await call('rival',{id:n});
 if(a==='finish'&&await consent('Перевести часы общей демонстрационной сети к завершению раунда и провести расчёт?'))await call('finish',{id:n});
 await refresh();
}
async function task(fn){if(busy)return;busy=true;status.textContent='Обработка…';try{await fn();if(status.textContent==='Обработка…')status.textContent=''}catch(e){status.textContent=e.message}finally{busy=false}}
view.addEventListener('click',e=>{const b=e.target.closest('[data-action]');if(b)task(()=>execute(b.dataset.action))});
view.addEventListener('submit',e=>{e.preventDefault();if(e.target.id!=='unlock')return;task(async()=>{
 const pass=$('#pass').value,stored=localStorage.getItem('leaf-keystore'),name=$('#name')?.value;
 const file=document.querySelector('#restore')?.files?.[0];
 if(file?.size>1000000)throw Error('Слишком большой файл ключа');
 const vault=stored||(file?await file.text():null);
 const key=vault?await ethers.Wallet.fromEncryptedJson(vault,pass):ethers.Wallet.createRandom();
 if(!stored)localStorage.setItem('leaf-keystore',vault||await key.encrypt(pass));
 const {message}=await call('challenge',{addr:key.address});
 await call('login',{addr:key.address,signature:await key.signMessage(message),name});signer=key;
 const pending=localStorage.getItem('leaf-pending');if(pending){try{await call('submit',{raw:pending});localStorage.removeItem('leaf-pending')}catch(e){status.textContent='Предыдущая операция требует сверки: '+e.message}}
 await refresh();
 })});
addEventListener('hashchange',()=>{status.textContent='';render();scrollTo(0,0)});render();
view.addEventListener('click',e=>{const b=e.target.closest('[data-ui]');if(!b)return;pick(b.dataset.ui,b.dataset.value);render()});
view.addEventListener('change',e=>{if(e.target.id==='chooseLot'){pick('lot',e.target.value);render()}});
let reading=false;
async function updateBoard(){
 if(reading||busy||document.hidden)return;
 reading=true;
 try{await readBoard();const page=location.hash.slice(1);if(page==='market'&&!view.contains(document.activeElement)||page==='catalog'&&!view.contains(document.activeElement))render()}catch(e){if(location.hash==='#market')status.textContent='Не удалось обновить котировки.'}finally{reading=false}
}
updateBoard();setInterval(()=>{if(location.hash==='#market')updateBoard()},20000);
