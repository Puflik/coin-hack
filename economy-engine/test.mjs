import assert from 'node:assert/strict';
import ganache from 'ganache';
import {BrowserProvider,ZeroHash,id} from 'ethers';
import {initialize,op} from './runtime.mjs';
import {attendance} from './attendance.mjs';
const role=1;
assert.equal(attendance([[0,3600,role],[1800,5400,role]],[[0,10800]]).amount,9);
for(const [sec,amount] of [[1799,0],[1800,3]])assert.equal(attendance([[0,sec,1]],[[0,10800]]).amount,amount);
const g=ganache.provider({logging:{quiet:true},chain:{hardfork:'berlin'}});
try{
 const p=new BrowserProvider(g,undefined,{cacheTimeout:-1});p.pollingInterval=35;
 const {c,org,partner,rival,admit,decision,mined}=await initialize(p,null,()=>{});
 const user=await p.getSigner(7),u=c.connect(user);await admit(user.address);await decision(user.address,ZeroHash,164);
 await mined(u.bid(0,140));assert.equal(await c.balance(user.address),24n);
 await mined(c.connect(rival).bid(0,125));assert.equal((await c.lots(0)).price,126n);
 await g.request({method:'evm_increaseTime',params:[86400]});await g.request({method:'evm_mine',params:[]});
 await mined(c.finish(0));assert.equal(await c.balance(user.address),38n);await mined(c.connect(partner).deliver(0,true));
 await mined(u.enroll(1));await mined(c.connect(org).settle(id(user.address),5400,7200,id('checked')));assert.equal(await c.earned(id(user.address)),21n);
 await assert.rejects(c.connect(org).settle.staticCall(id(user.address),5400,7200,id('checked')));
 await mined(u.order(3,30,op()));assert.equal((await c.orders(0)).rubKop,22000n);await mined(c.connect(partner).resolve(0,false));assert.equal(await c.balance(user.address),59n);
 assert.equal(await c.treasury()+await c.fund()+await c.reserved()+await c.balance(user.address)+await c.balance(rival.address)+await c.balance(partner.address),await c.supply());
 console.log('PASS duration, quorum-funded program, auction 140/125, refund, payout and conservation');
}finally{await g.disconnect()}
