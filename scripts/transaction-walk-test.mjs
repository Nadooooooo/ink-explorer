import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createReceiptArchive,createTransactionWalk} from '../server/transaction-walk.mjs';
import {queryTransactions} from '../server/transaction-query.mjs';

// A small chain: one block each second except a pause after block 400, a
// system transaction first in each block, a failure in every seventh block,
// and a node that keeps the receipts of the last `retained` blocks only.
const hex=value=>'0x'+value.toString(16),id=value=>'0x'+value.toString(16).padStart(64,'0');
const sender='0x'+'1'.repeat(40),recipient='0x'+'2'.repeat(40),genesis=1_700_000_000;
function chain({head=1000,retained=500}={}) {
  const reads={receipts:0,headers:0,blocks:0,index:[]};
  const time=height=>genesis+height+(height>400?3600:0);
  const failed=(height,position)=>height%7===0&&position===2;
  const hash=(height,position)=>id(height*10+position);
  const rpc=async(method,[tag,full])=>{
    const height=tag==='latest'?head:Number(tag);
    if(method==='eth_getBlockReceipts') {
      reads.receipts++;
      if(height<=head-retained)return [];
      return [0,1,2].map(position=>({blockHash:id(height),transactionHash:hash(height,position),status:failed(height,position)?'0x0':'0x1',gasUsed:'0x5208',effectiveGasPrice:'0x1',logs:[]}));
    }
    if(full)reads.blocks++;else reads.headers++;
    return {number:hex(height),hash:id(height),timestamp:hex(time(height)),transactions:[0,1,2].map(position=>full?{hash:hash(height,position),transactionIndex:hex(position),from:sender,to:recipient,input:'0x',value:'0x0'}:hash(height,position))};
  };
  const get=async path=>{
    const height=Number(path.split('/')[2]);reads.index.push(path);
    return {items:[2,1,0].map(position=>({hash:hash(height,position),block_number:height,position,timestamp:new Date(time(height)*1000).toISOString(),status:failed(height,position)?'error':'ok',result:'x',raw_input:'0xff',decoded_input:{},from:{hash:sender},to:{hash:recipient},fee:{value:'1',type:'actual'}})),next_page_params:null};
  };
  return {rpc,get,reads,time,hash,iso:height=>new Date(time(height)*1000).toISOString()};
}
const places=items=>items.map(row=>[row.block_number,row.position]);

test('failed transactions fill a page from the node, newest first, and the next page continues after the last row',async()=>{
  const {rpc,get,reads}=chain(),walk=createTransactionWalk({rpc,get,limit:10});
  const first=await walk({status:'failed'});
  assert.deepEqual(places(first.items),Array.from({length:10},(_,index)=>[994-index*7,2]));
  assert(first.items.every(row=>row.status==='error'));assert.equal(first.source,'node');assert.equal(reads.index.length,0);
  assert.equal(reads.blocks,10,'Only the blocks that hold a failure are read whole');
  const second=await walk({status:'failed',before:first.next});
  assert.deepEqual(places(second.items)[0],[924,2]);assert.equal(new Set([...first.items,...second.items].map(row=>row.hash)).size,20);
});
test('a page cut inside a block resumes inside that block',async()=>{
  const {rpc,get,iso}=chain(),walk=createTransactionWalk({rpc,get,limit:4});
  const first=await walk({to:iso(900)}),second=await walk({to:iso(900),before:first.next});
  assert.deepEqual(places(first.items),[[900,2],[900,1],[900,0],[899,2]]);
  assert.deepEqual(places(second.items),[[899,1],[899,0],[898,2],[898,1]]);
});
test('dates find their first and last block across a pause, with few reads',async()=>{
  const {rpc,get,reads,iso,time}=chain({retained:2000}),walk=createTransactionWalk({rpc,get,limit:100});
  const result=await walk({from:iso(399),to:iso(402)});
  assert.deepEqual([...new Set(result.items.map(row=>row.block_number))],[402,401,400,399]);assert.equal(result.items.length,12);assert.equal(result.next,null);
  assert(reads.headers<60,`${reads.headers} headers`);
  const paused=await walk({from:new Date((time(400)+10)*1000).toISOString(),to:new Date((time(400)+20)*1000).toISOString()});
  assert.deepEqual(paused,{items:[],source:'node',next:null},'Nothing was made during the pause');
  assert.deepEqual((await walk({to:new Date((genesis-60)*1000).toISOString()})).items,[],'Before the first block');
});
test('blocks older than the kept receipts come from the index, without its raw calldata',async()=>{
  const {rpc,get,reads,iso}=chain({retained:100}),walk=createTransactionWalk({rpc,get,limit:5});
  const result=await walk({to:iso(300)});
  assert.equal(result.source,'indexed');assert.deepEqual(places(result.items),[[300,2],[300,1],[300,0],[299,2],[299,1]]);
  assert(result.items.every(row=>!('raw_input' in row)&&!('decoded_input' in row)));assert(reads.index.every(path=>/^\/blocks\/\d+\/transactions$/.test(path)));
});
test('a search with nothing to show stops after a bounded walk and can go on',async()=>{
  const node=chain({head:5000,retained:5000}),walk=createTransactionWalk({...node,maxBlocks:90,batch:30,limit:100});
  const part=await walk({status:'failed'});
  assert.equal(node.reads.receipts,90);assert.equal(part.next.block_number,4910);assert.equal(part.next.transaction_index,999999);
  const old=chain({retained:1}),slow=createTransactionWalk({...old,indexBlocks:6,limit:100}),early=await slow({status:'failed',before:{block_number:500,transaction_index:999999}});
  assert.equal(old.reads.index.length,6);assert.equal(early.next.block_number,494);
});
test('an index answer for another block is refused',async()=>{
  const {rpc,iso}=chain({retained:1}),walk=createTransactionWalk({rpc,get:async()=>({items:[{block_number:1,position:0}]}),limit:5});
  await assert.rejects(walk({to:iso(300)}),/Invalid transaction source response/);
});
test('the search uses the walk for status and dates alone, and the index for everything else',async()=>{
  const node=chain(),walk=createTransactionWalk({...node,limit:3}),indexed=[];
  const get=async path=>{indexed.push(path);return {items:[],next_page_params:null};};
  const first=await queryTransactions(new URLSearchParams({status:'failed'}),{get,walk});
  assert.equal(first.source,'node');assert.deepEqual(first.items.map(row=>row.block_number),[994,987,980]);assert.equal(indexed.length,0);
  const second=await queryTransactions(new URLSearchParams({status:'failed',...first.next_page_params}),{get,walk});
  assert.deepEqual(second.items.map(row=>row.block_number),[973,966,959]);assert.equal(indexed.length,0);
  await queryTransactions(new URLSearchParams({status:'failed',from_address_hashes_to_include:sender}),{get,walk});
  assert(indexed.length>0,'One account needs the index');
});
test('a walk that fails hands its position to the index, and a deadline stays an error',async()=>{
  const paths=[],get=async path=>{paths.push(path);return {items:[],next_page_params:null};};
  const cursor=Buffer.from(JSON.stringify({next:{block_number:900,transaction_index:2},last:null,source:'node'})).toString('base64url');
  await queryTransactions(new URLSearchParams({status:'failed',cursor}),{get,walk:async()=>{throw Error('node down');}});
  assert.match(paths[0],/block_number=900/);assert.match(paths[0],/transaction_index=2/);
  await assert.rejects(queryTransactions(new URLSearchParams({status:'failed'}),{get,walk:async()=>{throw Error('Transaction search timed out');}}),/timed out/);
});
test('a node that is behind the chain leaves the search to the index',async()=>{
  const {rpc,get,reads}=chain();let synced=false;
  const walk=createTransactionWalk({rpc,get,limit:10,ready:()=>synced});
  const paths=[],index=async path=>{paths.push(path);return {items:[],next_page_params:null};};
  const result=await queryTransactions(new URLSearchParams({status:'failed'}),{get:index,walk});
  assert.deepEqual(result.items,[]);assert.equal(result.source,undefined);
  assert.equal(reads.receipts+reads.headers+reads.blocks,0,'The node is not read while it is behind');
  assert.match(paths[0],/^\/advanced-filters\?/);
  synced=true;
  assert.equal((await walk({status:'failed'})).source,'node');
});
test('a walk cursor with a missing or foreign position is refused',async()=>{
  for(const value of [{next:{block_number:1},source:'node'},{next:{block_number:1,transaction_index:2},source:'other'}]) {
    const cursor=Buffer.from(JSON.stringify(value)).toString('base64url');
    await assert.rejects(queryTransactions(new URLSearchParams({status:'failed',cursor}),{get:async()=>({items:[]})}),/Invalid cursor/);
  }
});
test('failures older than the kept receipts come from the archive, many blocks at a time',async()=>{
  const old=chain({head:5000,retained:100}),archive=chain({head:5000,retained:5001}),asked=[];
  const history=async heights=>{asked.push(heights.length);return Promise.all(heights.map(height=>archive.rpc('eth_getBlockReceipts',[hex(height)])));};
  const walk=createTransactionWalk({...old,history,limit:100,historyBlocks:60,historyBatch:40});
  const part=await walk({status:'failed',to:old.iso(3000)});
  assert.deepEqual(asked,[40,20]);assert.equal(old.reads.index.length,0);
  assert.deepEqual(places(part.items),[2996,2989,2982,2975,2968,2961,2954,2947].map(height=>[height,2]));
  assert.equal(part.next.block_number,2940);
  const rest=await walk({status:'failed',to:old.iso(3000),before:part.next});assert.deepEqual(places(rest.items)[0],[2940,2]);
});
test('an archive that fails, or describes another chain, leaves the answer to the index',async()=>{
  for(const history of [async()=>{throw Error('down');},async heights=>heights.map(()=>null),async heights=>heights.map(height=>[{blockHash:id(1),transactionHash:id(2),status:'0x0'}])]) {
    const old=chain({retained:1}),walk=createTransactionWalk({...old,history,limit:1,historyBlocks:9,historyBatch:9});
    const result=await walk({status:'failed',to:old.iso(500)});
    assert.deepEqual(places(result.items),[[497,2]]);assert(old.reads.index.length>0);
  }
});
test('the archive is asked in batches and stops at its allowance',async()=>{
  let time=0;const bodies=[],archive=createReceiptArchive({url:'http://archive.invalid',size:2,allowance:5,now:()=>time,fetcher:async(_,{body})=>{const calls=JSON.parse(body);bodies.push(calls.length);return {ok:true,json:async()=>calls.map(({id,params})=>({id,result:params[0]==='0x3'?null:[params[0]]})).reverse()};}});
  assert.deepEqual(await archive([5,4,3]),[['0x5'],['0x4'],null]);assert.deepEqual(bodies,[2,1]);
  await assert.rejects(archive([1,2,3]),/allowance/);time=60001;assert.equal((await archive([1])).length,1);
});
// One block in `every` holds one creation and one transfer of value; all other
// transactions call the same contract.
function mixed({head=3000,retained=300,every=50}={}) {
  const base=chain({head,retained});
  const shape=(height,position)=>height%every===0?position===1?{to:null,input:'0x60',value:'0x0'}:position===2?{to:sender,input:'0x',value:'0x5'}:{}:{};
  const rpc=async(method,args)=>{
    const answer=await base.rpc(method,args);
    if(method!=='eth_getBlockByNumber'||!args[1])return answer;
    return {...answer,transactions:answer.transactions.map((tx,position)=>({...tx,input:'0xa9059cbb00',...shape(Number(answer.number),position)}))};
  };
  const get=async path=>{
    const answer=await base.get(path);
    return {...answer,items:answer.items.map(row=>{const own=shape(row.block_number,row.position);return {...row,to:own.to===null?null:{hash:own.to||recipient,is_contract:!own.to},value:String(Number(own.value||0)),raw_input:own.input||'0xa9059cbb00',method:own.input?null:'transfer'};})};
  };
  return {...base,rpc,get};
}
const hasCode=async address=>address===recipient;
const ask=async(source,filters)=>{const walk=createTransactionWalk(source),found=[];let cursor;
  for(let page=0;page<40;page++) {
    const result=await queryTransactions(new URLSearchParams({...filters,...(cursor?{cursor}:{})}),{get:source.get,walk,hasCode});
    found.push(...result.items);if(!result.next_page_params||found.length>=40)break;cursor=result.next_page_params.cursor;
  }
  return found;};
test('a type or a method narrows the walk, and only matching old blocks reach the index',async()=>{
  const creations=mixed(),rows=await ask(creations,{transaction_types:'CONTRACT_CREATION',age_to:creations.iso(2000),age_from:creations.iso(1000)});
  assert.deepEqual(places(rows),Array.from({length:21},(_,index)=>[2000-index*50,1]));
  assert.equal(creations.reads.index.length,21,'one index request for each matching block');
  const values=mixed();assert.deepEqual(places(await ask(values,{transaction_types:'COIN_TRANSFER',age_to:values.iso(2990),age_from:values.iso(2850)})),[[2950,2],[2900,2],[2850,2]]);
  assert.equal(values.reads.index.length,0,'recent blocks need no index');
  const calls=mixed(),page=await queryTransactions(new URLSearchParams({transaction_types:'CONTRACT_INTERACTION',age_to:calls.iso(1000)}),{get:calls.get,walk:createTransactionWalk(calls),hasCode});
  assert.equal(page.items.length,25);assert.deepEqual(places(page.items).slice(0,3),[[1000,0],[999,2],[999,1]]);
  assert(page.items.every(item=>item.raw_input===undefined));
  const methods=mixed();assert.equal((await ask(methods,{methods:'0xa9059cbb',age_to:methods.iso(1000)})).length>=40,true);
  assert.deepEqual(await ask(mixed({head:200}),{methods:'0x12345678',age_to:mixed({head:200}).iso(150)}),[]);
});
test('failures of one type are found, and the other types stay empty',async()=>{
  const source=mixed({every:49});
  const failed=await ask(source,{status:'failed',transaction_types:'CONTRACT_INTERACTION',age_from:source.iso(2800)});
  assert(failed.length>20&&failed.every(item=>item.status==='error'&&item.block_number%7===0&&item.block_number%49!==0));
  assert.deepEqual(places(await ask(source,{status:'failed',transaction_types:'COIN_TRANSFER',age_from:source.iso(2890)})),[[2989,2],[2940,2],[2891,2]]);
});
test('one account keeps the index, which reads its history directly',async()=>{
  let walked=0;await queryTransactions(new URLSearchParams({status:'failed',from_address_hashes_to_include:sender,transaction_types:'CONTRACT_INTERACTION'}),{get:async()=>({items:[]}),walk:async()=>{walked++;return {items:[],next:null};}});
  assert.equal(walked,0);
});
test('an empty stretch is walked further, until the patience of the visitor ends',async()=>{
  const source=mixed({head:3000,retained:3001,every:2900}),walk=createTransactionWalk({...source,maxBlocks:60});
  const accept=async row=>!row.to;
  const short=await walk({status:'success',accept});assert.equal(short.items.length,0);assert.equal(short.next.block_number,2940);
  const long=await walk({status:'success',accept,softDeadline:Date.now()+5000});assert.deepEqual(places(long.items),[[2900,1]]);assert(long.next.block_number>=2880);
});
