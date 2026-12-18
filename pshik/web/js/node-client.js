window.PSH = window.PSH || {};

async function studentRequest(path, body) {
  let response;
  try {
    response = await fetch('/api/v1/' + path, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  } catch {
    throw Object.assign(new Error('Нет связи с сервером'), { code: 'transport' });
  }
  if (response.status === 204) return;
  const result = await response.json();
  if (!response.ok) throw new Error(result.message || 'Запрос отклонён');
  return result;
}

PSH.node = {
  running:false, acquire:async()=>true, start(){this.running=true;}, stop(){this.running=false;}, on(){return ()=>{};},
  async call(method,...args){
    const [input] = args;
    switch (method) {
      case 'account': return studentRequest('auth/keystore', input);
      case 'challenge': return studentRequest('auth/challenge', { address: input });
      case 'join': return input.login ? studentRequest('auth/register', input)
        : studentRequest('auth/login', { address: input.address, signature: input.signature });
      case 'logout': return studentRequest('auth/logout', {});
      case 'appeals': return studentRequest('student/appeals');
      case 'appeal': {
        const { address, ...body } = input;
        return studentRequest('student/appeals', body);
      }
    }
    const headers={'Content-Type':'application/json'};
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
