// Intervals use UTC epoch seconds, end exclusive. Gaps in sessions are unpaid.
export function attendance(visits,sessions,other=[]){
 const cuts=[];
 for(const [a,b,role] of visits){
  if(!Number.isSafeInteger(a)||!Number.isSafeInteger(b)||b<=a||![1,2,3].includes(role))throw Error('Проверьте вход, выход и роль');
  for(const [lo,hi] of sessions){const start=Math.max(a,lo),end=Math.min(b,hi);if(start<end)cuts.push([start,end,role])}
 }
 const bounds=[...new Set(cuts.flatMap(([a,b])=>[a,b]))].sort((a,b)=>a-b);
 const daily=new Map(),seconds=[0,0,0];
 for(let i=1;i<bounds.length;i++){
  let a=bounds[i-1];const b=bounds[i],roles=new Set(cuts.filter(([x,y])=>x<=a&&b<=y).map(v=>v[2]));
  if(!roles.size)continue;
  if(roles.size>1||other.some(([x,y])=>x<b&&a<y))throw Error('Пересечение табелей — требуется сверка');
  const role=[...roles][0];
  while(a<b){const day=Math.floor((a+18000)/86400),end=Math.min(b,(day+1)*86400-18000),used=daily.get(day)||0;
   const eligible=Math.min(end-a,21600-used);seconds[role-1]+=eligible;daily.set(day,used+eligible);a=end;}
 }
 const duration=seconds.reduce((a,b)=>a+b,0);
 return {seconds,duration,amount:duration<1800?0:Math.floor(seconds.reduce((s,n,i)=>s+n*[6,10,14][i],0)/3600)};
}
