import assert from 'node:assert/strict';
import test from 'node:test';
import {AGGREGATE_LIMIT_SECONDS,checkActivity,checkCounters,checkIndexOnly,checkOverview,checkSources,checkStats,followClosure} from '../scripts/monitor-checks.mjs';

const counters=(total,seconds='1.0')=>({counters:[{id:'totalBlocks',value:String(total)},{id:'averageBlockTime',value:seconds},{id:'newTxns24h',value:'1'},{id:'totalAccounts',value:'2'}]});
const head=64514383;
test('a total refreshed every two hours is never late between two refreshes',()=>{
  // The largest lag seen from 2026-12-18 to 2026-12-23 was 7,230 s. The former limit was 3,600 s.
  for(const lag of [0,3600,3601,7230])assert.equal(checkCounters(counters(head-lag),{head}).lagSeconds,lag);
  assert.throws(()=>checkCounters(counters(head-AGGREGATE_LIMIT_SECONDS-1),{head}),/missed a refresh/);
  assert.throws(()=>checkCounters(counters(head+61),{head}),/run ahead/);
});
test('a total cannot be judged without the head of our node',()=>{
  assert.throws(()=>checkCounters(counters(head),{head:undefined}),/node head unavailable/);
  assert.throws(()=>checkCounters({counters:[]},{head}),/invalid/);
  assert.equal(checkStats({total_blocks:String(head),average_block_time:1000},{head}).lagSeconds,0);
  assert.throws(()=>checkStats({total_blocks:null,average_block_time:1000},{head}),error=>error.details.aggregateHeight===null);
});
test('recent activity stays strict whatever the index does',()=>{
  const now=Date.now(),row=age=>({height:1,timestamp:new Date(now-age).toISOString(),_ink_source:'node'});
  assert.equal(checkActivity({items:[row(1000)]},{now}).source,'node');
  for(const data of [{},{items:[]},{items:[row(16*60000)]},{items:[{timestamp:null}]}])assert.throws(()=>checkActivity(data,{now}));
  const overview={blocks:[row(1000)],transactions:[{}],network:{chainId:57073}};
  assert.equal(checkOverview(overview,{chainId:57073,now}).blocks,1);
  for(const change of [{blocks:[]},{transactions:[]},{network:{chainId:1}}])assert.throws(()=>checkOverview({...overview,...change},{chainId:57073,now}));
});
test('a closed index is a fact, an unreadable status a failure',()=>{
  const node={online:true};
  assert.equal(checkSources({index:{state:'closed',reason:'challenge',since:'2026-12-22T10:05:00.000Z'},node}).reason,'challenge');
  for(const data of [{},{index:{state:'maybe'},node},{index:{state:'closed',reason:'why'},node},{index:{state:'open'}}])assert.throws(()=>checkSources(data));
});
test('an index-only route answers, or names the closure',()=>{
  const refusal={status:503,retryAfter:null,data:{error:'indexUnavailable',reason:'challenge'}};
  assert.equal(checkIndexOnly(refusal,'closed').reason,'challenge');assert.equal(checkIndexOnly({status:200,data:{items:[]}},'open').count,0);
  assert.throws(()=>checkIndexOnly(refusal,'open'));assert.throws(()=>checkIndexOnly({...refusal,status:502},'closed'));
  assert.throws(()=>checkIndexOnly({...refusal,retryAfter:'60'},'closed'));assert.throws(()=>checkIndexOnly({status:200,data:{}},'open'));
});
test('a closure keeps its beginning through restarts and silences',()=>{
  const at=(state,since,reason='challenge')=>({state,since,reason}),t1='2026-12-22T10:05:00.000Z',t2='2026-12-23T08:00:00.000Z',now='2026-12-23T08:05:00.000Z';
  const first=followClosure(at('closed',t1),undefined,t1);assert.equal(first.since,t1);
  assert.equal(followClosure(at('closed',t2),first,now).since,t1);
  assert.equal(followClosure(at('unknown',null,null),first,now),first);assert.equal(followClosure(undefined,first,now),first);
  const open=followClosure(at('open',null,null),first,now);assert.deepEqual([open.state,open.since],['open',null]);
  assert.equal(followClosure(at('closed',t2),open,now).since,t2);assert.equal(followClosure(at('off',null,'off'),undefined,now).since,now);
});
