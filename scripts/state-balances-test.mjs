import test from 'node:test';
import assert from 'node:assert/strict';
import {createStateBalances} from '../server/state-balances.mjs';

const id='0x'+'a'.repeat(64),block='0x'+'b'.repeat(64),token='0x'+'7'.repeat(40),holder='0x'+'1'.repeat(40),other='0x'+'2'.repeat(40),zero='0x'+'0'.repeat(40),vault='0x4200000000000000000000000000000000000011';
const word=value=>'0x'+BigInt(value).toString(16).padStart(64,'0'),pad=address=>'0x'+address.slice(2).padStart(64,'0');
const transfer=(from,to,amount,position)=>({address:token,topics:['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',pad(from),pad(to)],data:word(amount),transactionIndex:'0x'+position.toString(16)});
// balances: address → [before the block, after the block]
function node({now=Date.now,head=100,number=98,position=1,balances={},coins={},logs=[],fail=()=>false}) {
  const methods=[];
  const fetcher=async(_url,{body})=>{
    const part=JSON.parse(body);methods.push(...part.map(call=>call.method));
    return {json:async()=>part.map(({id:key,method,params})=>{
      if(fail(method))return {id:key,error:{message:'unavailable'}};
      const after=params.at(-1)==='0x'+number.toString(16)?1:0;
      const result=method==='eth_blockNumber'?'0x'+head.toString(16)
        :method==='eth_getTransactionReceipt'?{blockNumber:'0x'+number.toString(16),transactionIndex:'0x'+position.toString(16),blockHash:block}
        :method==='eth_getLogs'?logs
        :method==='eth_getBalance'?'0x'+BigInt(coins[params[0].toLowerCase()]?.[after]??0).toString(16)
        :word(balances['0x'+params[0].data.slice(-40)]?.[after]??0);
      return {id:key,result};
    })};
  };
  return {read:createStateBalances({localUrl:'http://node',fetcher,now}),methods};
}
const row=(hash,change,before=null,after=null)=>({type:'token',token:{type:'ERC-20',address_hash:token},address:{hash},change:String(change),balance_before:before,balance_after:after});
const coin=(hash,change,before=null,after=null)=>({type:'coin',address:{hash},change:String(change),balance_before:before,balance_after:after});
const shown=value=>value.items.map(item=>[item.balance_before,item.balance_after]);

test('balances the index counts from zero are read from the node',async()=>{
  const {read}=node({balances:{[holder]:[2391,4858],[other]:[2467,0]},logs:[transfer(other,holder,2467,1)]});
  const value=await read({items:[row(holder,2467,'0','2467'),row(other,-2467)]},id);
  assert.deepEqual(shown(value),[['2391','4858'],['2467','0']]);
});
test('several transfers of one block are replayed in order',async()=>{
  const {read}=node({position:2,balances:{[holder]:[100,135]},logs:[transfer(other,holder,10,0),transfer(other,holder,20,2),transfer(other,holder,5,4)]});
  assert.deepEqual(shown(await read({items:[row(holder,20,'0','20')]},id)),[['110','130']]);
});
test('a balance that does not add up is withheld and announced as unfinished',async()=>{
  const {read}=node({balances:{[holder]:[100,121]},logs:[transfer(other,holder,20,1)]});
  const value=await read({items:[row(holder,20,'0','20')]},id);
  assert.deepEqual(shown(value),[[null,null]]);assert.equal(value.is_pending_update,true);
});
test('native balances: a lone change is exact, shared accounts keep the order of the index',async()=>{
  const {read}=node({coins:{[holder]:[1000,900],[vault]:[17_000_000n,17_000_030n]}});
  const value=await read({items:[coin(holder,-100),coin(vault,10,'5','15')]},id);
  assert.deepEqual(shown(value),[['1000','900'],['17000005','17000015']]);
  const settled=await node({coins:{[vault]:[17_000_000n,17_000_030n]}}).read({items:[coin(vault,10,'17000005','17000015')]},id);
  assert.deepEqual(shown(settled),[['17000005','17000015']]);
});
test('an old transaction is never shown from zero at first look, then the index is trusted',async()=>{
  let time=0;
  // This node has pruned the receipt: nothing can be proved.
  const {read}=node({now:()=>time,fail:method=>method==='eth_getTransactionReceipt'});
  const answer=()=>({items:[row(holder,5,'0','5'),row(other,-5,'9','4'),coin(holder,-1,'3','2')]});
  const first=await read(answer(),id);
  assert.deepEqual(shown(first),[[null,null],['9','4'],['3','2']]);assert.equal(first.is_pending_update,true);
  time=3000;assert.equal((await read(answer(),id)).is_pending_update,true);
  time=5000;const later=await read(answer(),id);
  assert.deepEqual(shown(later),[['0','5'],['9','4'],['3','2']]);assert.equal(later.is_pending_update,undefined);
});
test('a first look at a block the node still holds is proved at any age',async()=>{
  const {read}=node({head:5000,balances:{[holder]:[757,1167]},logs:[transfer(other,holder,410,1)]});
  const value=await read({items:[row(holder,410,'0','410')]},id);
  assert.deepEqual(shown(value),[['757','1167']]);assert.equal(value.is_pending_update,undefined);
});
test('collections and the zero address keep the answer of the index',async()=>{
  const {read}=node({head:130,balances:{[holder]:[1,6]},logs:[transfer(zero,holder,5,1)]});
  const nft={type:'token',token:{type:'ERC-721',address_hash:token},address:{hash:holder},change:[{direction:'to',total:{token_id:'1'}}],balance_before:null,balance_after:null};
  const value=await read({items:[row(zero,-5),nft,row(holder,5,'0','5')]},id);
  assert.deepEqual(shown(value),[[null,null],[null,null],['1','6']]);assert.equal(value.is_pending_update,undefined);
});
test('the newest blocks are read again, because internal calls join later',async()=>{
  const {read}=node({head:100,number:98});
  assert.equal((await read({items:[]},id)).is_pending_update,true);
});
test('a silent node never lets an unchecked figure through as exact',async()=>{
  let time=0;
  const down=createStateBalances({localUrl:'http://node',now:()=>time,fetcher:async()=>{throw Error('down');}});
  assert.deepEqual(shown(await down({items:[row(holder,20,'0','20')]},id)),[[null,null]]);
  time=9000;assert.deepEqual(shown(await down({items:[row(holder,20,'7','27')]},id)),[['7','27']]);
  const {read}=node({fail:method=>method==='eth_call',logs:[transfer(other,holder,20,1)]});
  assert.deepEqual(shown(await read({items:[row(holder,20,'0','20')]},id)),[[null,null]]);
  assert.equal(await read(null,id),null);
});
test('without the node, a recent figure of the index waits for the second look as well',async()=>{
  let time=0;
  const down=createStateBalances({localUrl:'http://node',now:()=>time,fetcher:async()=>{throw Error('down');}});
  const answer=()=>({items:[row(holder,-5,'9','4'),coin(holder,-1,'3','2')]});
  const first=await down(answer(),id);
  assert.deepEqual(shown(first),[[null,null],[null,null]]);assert.equal(first.is_pending_update,true);
  time=5000;const later=await down(answer(),id);
  assert.deepEqual(shown(later),[['9','4'],['3','2']]);assert.equal(later.is_pending_update,undefined);
  // A node that answers without a head is as silent as one that does not answer.
  const {read}=node({fail:method=>method==='eth_blockNumber'});
  assert.deepEqual(shown(await read({items:[coin(other,-1,'3','2')]},'0x'+'c'.repeat(64))),[[null,null]]);
});
