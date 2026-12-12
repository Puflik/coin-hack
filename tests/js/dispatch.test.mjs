import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatcher } from '../../arbiter_demo/js/dispatch.mjs';
import { setImmediate } from 'node:timers/promises';

test('при 250 обращениях параллельность ограничена, отказ не блокирует очередь', async () => {
  const queue = dispatcher({ concurrency:4, capacity:16 });
  let active=0, peak=0, failed=0;
  const order=[];
  for(let i=0;i<250;i++) {
    queue.submit(async () => {
      order.push(i);
      peak=Math.max(peak,++active);
      await setImmediate();
      active--;
      if(i===2) throw Error('unavailable');
    },()=>failed++);
  }
  assert.equal(queue.stats().waiting,16);
  while (queue.stats().active) await setImmediate();
  assert.equal(peak,4);
  assert.equal(failed,231);
  assert.deepEqual(order,Array.from({length:20},(_,i)=>i));
  assert.deepEqual(queue.stats(),{active:0,waiting:0,concurrency:4,capacity:16,completed:19,failed:1,refused:230});
});
