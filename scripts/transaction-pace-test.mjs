import {test,mock} from 'node:test';
import assert from 'node:assert/strict';
import {transactionPace} from '../src/transaction-pace.ts';
import {observePageResource} from '../src/page-resource.ts';

const listeners={addEventListener(){},removeEventListener(){}};
globalThis.document??={hidden:false,...listeners};
globalThis.window??={...listeners};
const settle=()=>new Promise(resolve=>setImmediate(resolve));

test('a record of the node is read again quickly three times, then at the usual pace',()=>{
  const pace=transactionPace();
  pace.seen({is_pending_update:true});
  assert.deepEqual([pace.next(),pace.next(),pace.next(),pace.next()],[600,1200,1800,5000]);
  pace.seen({hash:'0x1'});assert.equal(pace.next(),5000);
  pace.seen(null);assert.equal(pace.next(),5000);
});

test('the first record of a fresh transaction is followed by a quick read, not the usual wait',async t=>{
  mock.timers.enable({apis:['setTimeout']});
  t.after(()=>mock.timers.reset());
  const pace=transactionPace(),answers=[{is_pending_update:true},{hash:'0x1'}];let loads=0;
  const stop=observePageResource({
    interval:pace.next,
    load:async()=>answers[Math.min(loads++,answers.length-1)],
    onStart(){},onError(error){throw error;},
    // As in useTransactionFollow: the pace learns of the value before the next delay is chosen.
    onValue:value=>pace.seen(value),
  });
  t.after(stop);
  await settle();assert.equal(loads,1);
  mock.timers.tick(599);await settle();assert.equal(loads,1);
  mock.timers.tick(1);await settle();assert.equal(loads,2,'read again after 0.6 s');
  mock.timers.tick(4999);await settle();assert.equal(loads,2);
  mock.timers.tick(1);await settle();assert.equal(loads,3,'complete records follow the usual pace');
});
