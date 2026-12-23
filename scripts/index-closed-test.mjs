// A closed index in the browser code: how the refusal is read, how rarely it is asked again.
import assert from 'node:assert/strict';
import test from 'node:test';
import {getIndexRefusal,requestJson,subscribeIndexRefusal} from '../src/api-request.ts';
import {dataSources,indexClosed,indexMayAnswer,readSources} from '../src/data-sources.ts';
import {indexRecheckDelay,isPassing,readUntilAnswered,waitForIndex} from '../src/recovery.ts';

const turn=async()=>{for(let i=0;i<12;i++)await new Promise(resolve=>setImmediate(resolve));};
const sources=(state,reason=null)=>({index:{mode:'instance',state,reason,since:reason?'2026-12-22T10:05:00.000Z':null},node:{online:true,synced:true}});
const refusal=reason=>Response.json({error:'indexUnavailable',reason},{status:503});
const answering=(t,answer)=>{const calls=[];t.mock.method(globalThis,'fetch',async url=>{calls.push(String(url));return answer(String(url),calls);});return calls;};

test('a refusal keeps its reason and says what passes by itself',async t=>{
  let reason='challenge',told=0;const stop=subscribeIndexRefusal(()=>told++);answering(t,()=>refusal(reason));
  for(const [value,passing] of [['challenge','index'],['key','index'],['credits','index'],['off','index'],['busy',true]]){
    reason=value;const error=await requestJson('http://site.test/testnet/api/explorer/tokens').catch(e=>e);
    assert.equal(error.message,'indexUnavailable');assert.equal(isPassing(error),passing,value);
    assert.equal(getIndexRefusal().reason,value);assert.equal(getIndexRefusal().sources,'http://site.test/testnet/api/sources');
  }
  reason='<script>';await requestJson('http://site.test/api/explorer/tokens').catch(()=>{});
  assert.equal(getIndexRefusal().reason,null);assert.equal(told,6);stop();
  // The pages translate the message and keep the nature of the refusal.
  assert.equal(isPassing(Object.assign(new Error('Traduit'),{passing:'index'})),'index');
});
test('the status is validated, and an unreadable one is not an open index',async()=>{
  assert.equal(dataSources(null),null);assert.equal(dataSources({index:{state:'maybe'}}),null);
  assert.deepEqual(dataSources(sources('closed','challenge')),{index:{state:'closed',reason:'challenge',since:'2026-12-22T10:05:00.000Z'},node:{synced:true}});
  assert.equal(dataSources({index:{state:'closed',since:'yesterday'}}).index.since,null);
  assert.deepEqual(['open','unknown','closed','off'].map(state=>indexClosed(dataSources(sources(state)))),[false,false,true,true]);
  assert.equal(indexClosed(null),false);
});
test('several sections share one status request',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()+3600000});
  const calls=answering(t,()=>Response.json(sources('closed','challenge')));
  await Promise.all([1,2,3].map(()=>readSources('http://site.test/api/sources')));await readSources('http://site.test/api/sources');
  assert.equal(calls.length,1);assert.equal(await indexMayAnswer(),false);assert.equal(calls.length,1);
});
test('a closed index is asked again only once its status changed',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()+7200000});
  assert.deepEqual([1,2,3,4,9].map(indexRecheckDelay),[60000,120000,240000,300000,300000]);
  let state='closed';const url='http://site.test/api/explorer/optimism/batches';
  const calls=answering(t,called=>called.endsWith('/sources')?Response.json(sources(state,state==='closed'?'challenge':null)):state==='closed'?refusal('challenge'):Response.json({items:[1]}));
  const reads=()=>calls.filter(called=>called===url).length,told=[];
  const answer=readUntilAnswered(()=>requestJson(url),new AbortController().signal,error=>told.push(error.message));
  await turn();assert.equal(reads(),1);
  for(let minute=0;minute<20;minute++){t.mock.timers.tick(60000);await turn();}
  assert.equal(reads(),1,'twenty minutes of closure cost no other read');assert(calls.length-1<=6,'and few status checks');
  state='open';t.mock.timers.tick(300000);await turn();
  assert.deepEqual(await answer,{items:[1]});assert.equal(reads(),2);assert.deepEqual(told,['indexUnavailable']);
});
test('a page that is left stops waiting',async()=>{
  const leaving=new AbortController(),waiting=waitForIndex(1,leaving.signal,async()=>true);leaving.abort(new Error('left'));await assert.rejects(waiting,/left/);
});
