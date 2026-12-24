import assert from 'node:assert/strict';
import test from 'node:test';
import {isPassing,readUntilAnswered,recoveryDelay,searchRefusal} from '../src/recovery.ts';
import {followIndex} from '../src/index-progress.ts';
import {requestJson} from '../src/api-request.ts';

const turn=()=>new Promise(resolve=>setImmediate(resolve));
const busy=()=>new Error('Data source unavailable');

test('only a passing refusal is tried again',()=>{
  for(const message of ['Data source unavailable','nodeUnavailable','requestTimeout','apiConnectionFailed'])assert.equal(isPassing(new Error(message)),true,message);
  for(const message of ['recordNotFound','invalidApiResponse','Invalid parameters or cursor.'])assert.equal(isPassing(new Error(message)),false,message);
  // A translated message keeps the nature of the refusal it came from.
  assert.equal(isPassing(Object.assign(new Error('Source indisponible'),{passing:true})),true);
  assert.equal(isPassing(Object.assign(busy(),{passing:false})),false);
  assert.equal(isPassing('Data source unavailable'),false);
});

test('the pace slows down to one read a minute',()=>{
  assert.deepEqual([1,2,3,4,5,6,50].map(recoveryDelay),[5000,10000,20000,40000,60000,60000,60000]);
});

test('a busy source is told once per look, then answered',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date']});
  let reads=0;const told=[];
  const answer=readUntilAnswered(async()=>{if(++reads<3)throw busy();return 'value';},new AbortController().signal,error=>told.push(error.message));
  await turn();assert.equal(reads,1);assert.equal(told.length,1);
  t.mock.timers.tick(4999);await turn();assert.equal(reads,1);
  t.mock.timers.tick(1);await turn();assert.equal(reads,2);
  t.mock.timers.tick(10000);assert.equal(await answer,'value');assert.equal(reads,3);assert.equal(told.length,2);
});

test('a missing record and a left page end the reading',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date']});
  const told=[];
  await assert.rejects(readUntilAnswered(async()=>{throw new Error('recordNotFound');},new AbortController().signal,()=>told.push(1)),/recordNotFound/);
  assert.equal(told.length,0);
  const leaving=new AbortController();let reads=0;
  const left=readUntilAnswered(async()=>{reads++;throw busy();},leaving.signal,()=>told.push(1));
  await turn();leaving.abort(new Error('left'));await assert.rejects(left,/left/);
  t.mock.timers.tick(120000);await turn();assert.equal(reads,1);
});

test('the index follower recovers its first look only when asked',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date']});
  await assert.rejects(followIndex(async()=>{throw busy();},()=>{},new AbortController().signal),/unavailable/);
  let reads=0;const values=[],told=[];
  const done=followIndex(async()=>{if(++reads===1)throw busy();return {items:[1]};},value=>values.push(value),new AbortController().signal,{onRefused:error=>told.push(error.message)});
  await turn();t.mock.timers.tick(5000);await done;
  assert.deepEqual(values,[{items:[1]}]);assert.equal(told.length,1);
});

test('the status of an answer decides, not its words',async t=>{
  for(const [status,passing] of [[503,true],[502,true],[429,true],[400,false],[404,false]]){
    t.mock.method(globalThis,'fetch',async()=>new Response('{"error":"Own words"}',{status,headers:{'content-type':'application/json'}}));
    const error=await requestJson(`http://recovery-${status}.test/api/x`).catch(error=>error);
    assert.equal(isPassing(error),passing,String(status));
  }
});
test('a search that ran out of time, here or on the server, waits for the reader',async()=>{
  for(const message of ['requestTimeout','Transaction search timed out']) {
    // A 504 of the server comes as a passing refusal, like any server error.
    const refusal=Object.assign(new Error(message),{passing:true});let reads=0;
    const reading=readUntilAnswered(async()=>{reads++;try {throw refusal;} catch(error) {throw searchRefusal(error);}},new AbortController().signal,()=>assert.fail('not reported as passing'));
    await assert.rejects(reading,error=>error.message==='requestTimeout'&&!isPassing(error));
    assert.equal(reads,1);
  }
  const busy=new Error('Data source unavailable');
  assert.equal(searchRefusal(busy),busy);assert.equal(isPassing(searchRefusal(busy)),true);
});
