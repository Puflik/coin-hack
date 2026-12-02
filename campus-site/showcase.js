const icons={
 wallet:'<rect x="3" y="6" width="18" height="14" rx="3"/><path d="M3 9V6l13-3v3m5 7h-5v4h5"/>',
 events:'<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v5m10-5v5M3 11h18m-14 4h3"/>',
 catalog:'<path d="M4 9h16l-1 12H5zM8 9V7a4 4 0 018 0v2"/>',
 market:'<path d="M3 20h18M5 15l4-5 4 3 6-8m-4 0h4v4"/>',
 arrow:'<path d="M5 12h14m-6-6 6 6-6 6"/>',up:'<path d="M5 18 18 5m-9 0h9v9"/>',
 down:'<path d="M19 6 6 19m9 0H6v-9"/>',history:'<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
 user:'<circle cx="12" cy="8" r="4"/><path d="M4 21c0-8 16-8 16 0"/>',bookmark:'<path d="M6 3h12v18l-6-4-6 4z"/>'
};
export const icon=k=>'<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+icons[k]+'</svg>';
const leaf='<path d="M3 19C0 9 10 5 21 3c0 11-2 17-11 17l7-12z" fill="currentColor"/>';
export const emblem='<svg viewBox="0 0 24 24" aria-hidden="true">'+leaf+'</svg>';
function drawing(content){return '<svg viewBox="0 0 300 180" aria-hidden="true" focusable="false">'+content+'</svg>'}
const artwork=[
 '<g transform="rotate(-13 150 100)"><path d="M110 54h83l-12 106h-58z" fill="#eee7cf" stroke="#38291f" stroke-width="3"/><path d="m115 85 74-1-4 42h-65z" fill="#426d3d"/><path d="M106 52h90l2 11h-94zm10-11h70l5 11h-81z" fill="#392f26"/><path d="M140 112q-3-18 25-22-2 25-25 22" fill="#e8efc3"/></g>',
 '<g stroke="#fff9ee" stroke-width="7"><path d="m93 29 10 17 20-3-7 19 14 15-21 2-8 19-9-18-21-1 13-16-7-19 20 2z" fill="#f4d34f"/><rect x="130" y="39" width="86" height="60" rx="16" transform="rotate(12 170 69)" fill="#f3abb6"/><path d="M98 142q-2-58 78-64-4 65-78 64" fill="#5ea646"/></g><text x="142" y="77" fill="#3c2a20" font-size="24" font-weight="900" transform="rotate(12 170 69)">PSH</text>',
 '<path d="M115 58q0-50 26-50t25 50m-35 0q1-42 23-42t24 42" stroke="#796648" fill="none" stroke-width="7"/><path d="m98 53 89 1 11 103q-44 10-103-3z" fill="#e9ddbd" stroke="#705f47" stroke-width="3"/><path d="m186 54 11 103-12-5-5-97" fill="#b9a887"/><path d="M126 117q0-30 43-38-2 40-43 38" fill="#3e6b38"/><text x="125" y="138" font-size="13" fill="#3c2a20" font-weight="800">пшик</text>',
 '<ellipse cx="149" cy="146" rx="84" ry="12" fill="#bdad91"/><path d="M57 81q8 70 91 70t91-70" fill="#fff6e7" stroke="#544235" stroke-width="3"/><ellipse cx="148" cy="83" rx="91" ry="35" fill="#f0c943" stroke="#544235" stroke-width="3"/><g fill="#4a733f"><ellipse cx="119" cy="76" rx="22" ry="10" transform="rotate(-24 119 76)"/><ellipse cx="166" cy="93" rx="23" ry="9"/></g><g fill="#d47c52"><circle cx="166" cy="69" r="10"/><circle cx="137" cy="87" r="8"/></g><path d="m190 81 31-60" stroke="#72583c" stroke-width="6"/>'
];
const covers=[
 '<g stroke="#c7e89a" fill="none" stroke-width="2">'+Array.from({length:13},(_,i)=>'<path d="m'+(32+i*5)+' '+(90-i*3)+' 88-44 88 44-88 44z"/>').join('')+'</g>',
 '<g fill="#3c2a20"><path d="M45 32h120v62h-60l-23 23v-23H45z"/><path d="M137 92h105v56h-22v20l-28-20h-55z" fill="#537e50"/></g><g fill="#f4d34f"><circle cx="76" cy="63" r="6"/><circle cx="100" cy="63" r="6"/><circle cx="124" cy="63" r="6"/></g>',
 '<g fill="none" stroke="#3c2a20" stroke-width="2">'+Array.from({length:13},(_,i)=>'<ellipse cx="150" cy="88" rx="82" ry="32" transform="rotate('+i*14+' 150 88)"/>').join('')+'</g>',
 '<g stroke="#badd97" stroke-width="3" fill="none">'+Array.from({length:8},(_,i)=>'<path d="M0 '+(72+i*8)+'Q75 '+(-20+i*8)+' 150 '+(76+i*8)+'T300 '+(76+i*8)+'"/>').join('')+'</g>'
];
const programs=[
 {type:'Практикум',name:'Школа прототипирования',date:'Демо-программа',meta:'2 дня · по 3 часа',place:'Проектная лаборатория',url:'#school',action:'Условия и запись'},
 {type:'Мастер-класс',name:'Управление переговорами',date:'9 декабря 2026',meta:'19:00 — 22:00',place:'Бизнес-школа УрФУ',url:'https://t.me/s/mbaurfu_news',action:'Анонс организатора'},
 {type:'Курс',name:'AI-ассистент руководителя',date:'3 февраля 2027',meta:'Онлайн · 5 встреч',place:'Бизнес-школа УрФУ',url:'https://t.me/s/mbaurfu_news',action:'Программа у организатора'},
 {type:'Афиша',name:'Вселенная ИРИТ–РТФ',date:'Даты у организатора',meta:'Мастер-классы и выставки',place:'ИРИТ–РТФ УрФУ',url:'https://priem-rtf.urfu.ru/universe2026/',action:'Открыть афишу'}
];
const products=['Напиток','Стикерпак','Мерч института','Обед в столовой'];
export let eventFilter='Все',category='Все',selectedLot=null;
const saved=()=>{try{return JSON.parse(localStorage.getItem('psh-pins')||'[]')}catch{return []}};
export function pick(type,value){
 if(type==='events')eventFilter=value;
 if(type==='catalog')category=value;
 if(type==='lot')selectedLot=Number(value);
 if(type==='pin'){const ids=saved(),n=Number(value);localStorage.setItem('psh-pins',JSON.stringify(ids.includes(n)?ids.filter(i=>i!==n):[...ids,n]))}
}
function tabs(group,names,active){return '<div class="filters" aria-label="Фильтр">'+names.map(n=>'<button data-ui="'+group+'" data-value="'+n+'" aria-pressed="'+(active===n)+'">'+n+'</button>').join('')+'</div>'}
export function eventFeed(short=false){
 const pins=saved();let cards='';
 programs.forEach((v,i)=>{
 if(short&&i>1||!short&&eventFilter==='Сохранённые'&&!pins.includes(i)||!short&&eventFilter==='С наградой'&&i!==0)return;
 const external=v.url.startsWith('http');
 cards+='<article class="eventTile t'+i+'"><div class="poster"><span>'+v.type+'</span>'+'<img loading="lazy" alt="" src="/assets/img/'+['cover-school.png','cover-external.png','cover-science.png','cover-opendoors.png'][i]+'">'+'<button class="pin" aria-label="'+(pins.includes(i)?'Убрать из сохранённых':'Сохранить событие')+'" aria-pressed="'+pins.includes(i)+'" data-ui="pin" data-value="'+i+'">'+icon('bookmark')+'</button></div><div class="tiletext"><small>'+v.date+' · '+v.meta+'</small><h3>'+v.name+'</h3><p>'+v.place+'</p><a href="'+v.url+'" '+(external?'target="_blank" rel="noopener noreferrer"':'')+'>'+v.action+' ↗</a></div></article>'
 });
 return (short?'':tabs('events',['Все','С наградой','Сохранённые'],eventFilter))+'<div class="feed '+(short?'short':'')+'">'+(cards||'<p class="panel">Сохраните событие закладкой на его обложке.</p>')+'</div>';
}
export function catalog(stock,logged){
 return tabs('catalog',['Все','Столовая','Магазин'],category)+'<div class="shelf">'+products.map((name,i)=>{
 const food=i===0||i===3;if(category==='Столовая'&&!food||category==='Магазин'&&food)return '';
 return '<article class="product tile'+i+'"><div class="productArt">'+'<img loading="lazy" alt="" src="/assets/img/'+['prod-coffee.png','prod-stickers.png','prod-hoodie.svg','prod-lunch.png'][i]+'">'+'</div><div class="tiletext"><small>'+ (food?'Столовая':'Магазин института')+(stock?' · '+stock[i]+' шт.':'')+'</small><h3>'+name+'</h3><strong>'+['10 PSH','20 PSH','60 PSH','250 ₽'][i]+'</strong>'+(i===3?'<label>Скидка до 50 PSH<input type="number" id="discount" min="1" max="50" value="30"></label>':'')+(logged?'<button data-action="order:'+i+'">Оформить заказ</button>':'<a class="btn" href="#unlock-catalog">Войти для заказа</a>')+'</div></article>'
 }).join('')+'</div>';
}
export function terminal(board,w,field,btn,deadline,stages){
 if(!board)return '<section class="panel">Загрузка котировок…</section>';
 const lots=board.lots,l=lots.find(x=>x.id===selectedLot)||lots.find(x=>x.stage===1)||lots[0];if(!l)return '<p>Открытых лотов пока нет.</p>';
 const name=x=>x.kind?'Место на мастер-классе':'Именной НКИ';
 const own=w?.market.find(x=>x.id===l.id),prices=[Number(l.start),...l.points.map(p=>Number(p.price))],low=Math.min(...prices),high=Math.max(...prices),margin=Math.max(2,Math.ceil((high-low)*.15)),top=high+margin,bottom=low-margin;
 const W=640,H=195,coords=prices.map((v,i)=>[12+i*(W-75)/Math.max(prices.length-1,1),12+(top-v)/(top-bottom)*(H-35)]);
 const pts=coords.map(p=>p.join(',')).join(' '),end=coords.at(-1),delta=Number(l.price)-Number(l.start);
 const grid=Array.from({length:5},(_,i)=>{const y=12+i*(H-35)/4;return '<path d="M12 '+y+'h570" stroke="#dce3da"/><text x="590" y="'+(y+4)+'">'+(top-(top-bottom)*i/4).toFixed(1)+'</text>'}).join('');
 return '<div class="marketSelect"><label>Инструмент<select id="chooseLot">'+lots.map(x=>'<option value="'+x.id+'" '+(l.id===x.id?'selected':'')+'>'+name(x)+' · №'+x.id+'</option>').join('')+'</select></label></div><div class="terminalLayout"><section class="chartPanel"><small>PSH / '+(l.kind?'МЕСТО':'НКИ')+' · ЛОТ №'+l.id+'</small><h2>'+name(l)+'</h2><strong class="quotePrice">'+l.price+' <small>PSH</small></strong><span class="change">+'+delta+' от старта</span><p>'+stages[l.stage]+' · до '+deadline(l.end)+' ЕКБ</p><div class="chartTitle">Цена лота <span>Весь раунд · по заявкам</span></div><svg class="chart" viewBox="0 0 640 195" role="img" aria-label="Цена лота в PSH по подтверждённым заявкам"><defs><linearGradient id="area" x2="0" y2="1"><stop stop-color="#5ea646" stop-opacity=".33"/><stop offset="1" stop-color="#5ea646" stop-opacity="0"/></linearGradient></defs>'+grid+'<polygon points="12,183 '+pts+' '+end[0]+',183" fill="url(#area)"/><polyline points="'+pts+'" fill="none" stroke="#3e6b38" stroke-width="3"/><circle cx="'+end[0]+'" cy="'+end[1]+'" r="4" fill="#3e6b38"/></svg><div class="axis"><span>Старт · '+l.start+' PSH</span><span>'+l.points.length+' подтверждённых заявок</span></div></section><aside class="ticket"><h2>Заявка на лот</h2><p>Шаг цены <b>1 PSH</b></p>'+(own?'<p>Ваш резерв <b>'+own.hold+' PSH</b></p>':'')+'<p>Выдаёт <b>'+(l.kind?'Организатор':'Институт')+'</b></p>'+(l.stage===1?(w?field('limit'+l.id,'Предельная сумма, PSH',l.price,1,100000)+btn('bid:'+l.id,'Проверить ставку'):'<a class="btn" href="#unlock-market">Войти для ставки</a>'):'<p>'+stages[l.stage]+'</p>')+'<small>Резервируется ваш лимит. При одном участнике итог равен старту, при конкуренции — максимум соперника плюс шаг в пределах вашего лимита.</small></aside></div>';
}

