window.PSH = window.PSH || {};
PSH.node = {
  running:false, acquire:async()=>true, start(){this.running=true;}, stop(){this.running=false;}, on(){return ()=>{};},
  async call(method,...args){
    const headers={'Content-Type':'application/json'};
    if(['operator','operatorView'].includes(method)) headers['X-Pshik-Operator']=sessionStorage.getItem('pshik-operator') || '';
    let response;
    try{response=await fetch('/api',{method:'POST',headers,body:JSON.stringify({method,args})});}
    catch{throw Object.assign(new Error('Нет связи с локальным сервером'),{code:'transport'});}
    const data=await response.json();
    if(!response.ok)throw Error(data.error || 'Запрос отклонён');
    return data.result;
  }
};
PSH.loginProof=async function(login,password){
  const encode=new TextEncoder();
  const key=await crypto.subtle.importKey('raw',encode.encode(password),'PBKDF2',false,['deriveBits']);
  const bits=await crypto.subtle.deriveBits({name:'PBKDF2',salt:encode.encode('pshik-local-login-v1/'+login.toLowerCase()),iterations:210000,hash:'SHA-256'},key,256);
  return ethers.hexlify(new Uint8Array(bits)).slice(2);
};
