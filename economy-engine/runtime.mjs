import {readFileSync} from 'node:fs';
import {ContractFactory,Contract,ZeroAddress,ZeroHash,id,randomBytes,hexlify} from 'ethers';
export const artifact=JSON.parse(readFileSync(new URL('./artifact.json',import.meta.url)));
export async function initialize(provider,saved,save){
 const signers=await Promise.all(Array.from({length:7},(_,i)=>provider.getSigner(i)));
 const [first,,,,org,partner,rival]=signers;
 let c;
 if(saved)c=new Contract(saved,artifact.abi,first);
 else{c=await new ContractFactory(artifact.abi,artifact.evm.bytecode.object,first).deploy(signers.slice(0,4).map(s=>s.address),org.address,partner.address);await c.waitForDeployment();save(await c.getAddress())}
 const mined=async tx=>(await(await tx).wait());
 async function decision(addr,person,amount){
 const t=(await provider.getBlock('latest')).timestamp;
 const r=await mined(c.propose(addr,person,amount,t+86400));
 const n=r.logs.find(l=>l.fragment?.name==='Decision').args.id;
 for(const s of signers.slice(1,3))await mined(c.connect(s).approve(n));
 }
 async function admit(addr){if(!await c.active(addr))await decision(addr,id(addr),0)}
 if(await c.supply()===0n)await decision(ZeroAddress,ZeroHash,10000);
 if(!await c.published())await mined(c.connect(org).publish());
 if(!await c.active(rival.address)){await admit(rival.address);await decision(rival.address,ZeroHash,200)}
 let [,n]=await c.counts();for(let i=Number(n);i<2;i++)await mined(c.connect(partner).createLot(i));
 return {c,org,partner,rival,decision,admit,mined};
}
export const op=()=>hexlify(randomBytes(32));
