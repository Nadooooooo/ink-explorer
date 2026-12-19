import test from 'node:test';
import assert from 'node:assert/strict';
import {followIndex,stillIndexing} from '../src/index-progress.ts';

test('an empty answer is a fact only when the index has finished',()=>{
  assert.equal(stillIndexing({items:[],meta:{status:2}}),true);
  assert.equal(stillIndexing({items:[{}],meta:{status:2}}),false);
  assert.equal(stillIndexing({items:[],meta:{status:1,message:null}}),false);
  assert.equal(stillIndexing({items:[{}],is_pending_update:true}),true);
  for(const value of [null,undefined,{},{items:[]},[]])assert.equal(stillIndexing(value),false);
});
test('a record is read until the index completes it, and a failed second look is ignored',async()=>{
  const answers=[{items:[],meta:{status:2}},Error('busy'),{items:[1],is_pending_update:true},{items:[1,2]}],seen=[];
  await followIndex(async()=>{const next=answers.shift();if(next instanceof Error)throw next;return next;},value=>seen.push(value.items.length),new AbortController().signal,{delay:1});
  assert.deepEqual(seen,[0,1,2]);assert.equal(answers.length,0);
});
test('the first failure is reported, reads are bounded, and leaving the page stops them',async()=>{
  await assert.rejects(followIndex(async()=>{throw Error('unavailable');},()=>{},new AbortController().signal),/unavailable/);
  let reads=0;await followIndex(async()=>{reads++;return {is_pending_update:true};},()=>{},new AbortController().signal,{delay:1,reads:3});assert.equal(reads,4);
  const controller=new AbortController();let left=0;
  const running=followIndex(async()=>{left++;return {is_pending_update:true};},()=>{},controller.signal,{delay:60_000});
  await new Promise(resolve=>setTimeout(resolve,5));controller.abort();await running;assert.equal(left,1);
});
