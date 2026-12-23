// Filtered transaction lists (failed only, until a date, by type or method) walked over the
// canonical chain, where the index answers these filters slowly or with empty pages.
import {normalizedTransactions} from './canonical-feed.mjs';
import {toHex} from './chain-values.mjs';

const number=value=>{const n=typeof value==='string'&&/^0x[\da-f]+$/i.test(value)?Number(value):NaN;if(!Number.isSafeInteger(n))throw Error('Malformed local RPC quantity');return n;};
const END=999999; // Above every position in a block: "start with the whole block".
const matches=(row,status)=>status==='failed'?row.status==='error':status==='success'?row.status==='ok':true;

export const blockHeader=rpc=>async tag=>{
  const block=await rpc('eth_getBlockByNumber',[tag,false]);
  if(!block?.hash)throw Error('Missing local block');
  return {number:number(block.number),timestamp:number(block.timestamp)};
};
// The last block at or before a moment. Ink makes one block each second, so
// the distance in seconds is a good first step and the next ones correct it.
export async function lastBlockAt(header,seconds,head) {
  let low={number:-1,timestamp:-Infinity},high=head,at=head;
  if(seconds>=head.timestamp)return head.number;
  for(let step=0;step<60&&high.number-low.number>1;step++) {
    const guess=at.number-(at.timestamp-seconds);
    const middle=Math.floor((low.number+high.number)/2);
    at=await header(toHex(step<10&&guess>low.number&&guess<high.number?guess:step<10?(guess<=low.number?low.number+1:high.number-1):middle));
    if(at.timestamp<=seconds)low=at;else high=at;
  }
  if(high.number-low.number>1)throw Error('Block time search did not settle');
  return low.number;
}

// The index answers "failed" or "until this date" by reading its rows one by
// one: empty pages for the first, no answer within a minute for the second.
// Blocks are a direct address. This walks the canonical chain back from a
// position, or from a date, until a page is full. The node lists the results of
// a whole recent block in one read; for a block whose receipts it no longer
// keeps, `get` asks the index for that one block. A failure is rare in old
// blocks, so `history` reads their results from a public archive, many at once:
// the index would need one request for each block.
// `accept` narrows the walk to a type or a method. A block of the node tells
// both without its receipts, so the index is asked only for blocks that match.
// `ready` tells whether the node follows the chain: one that is behind would
// show an old head as the newest block, so the index answers instead.
export function createTransactionWalk({rpc,get,history,ready=()=>true,limit=25,maxBlocks=1500,batch=30,indexBlocks=12,historyBlocks=600,historyBatch=150}) {
  const header=blockHeader(rpc),blockAt=(seconds,head)=>lastBlockAt(header,seconds,head);
  const fromNode=async(height,receipts,status)=>{
    if(status==='failed'&&!receipts.some(receipt=>number(receipt.status)===0))return [];
    const block=await rpc('eth_getBlockByNumber',[toHex(height),true]);
    const rows=normalizedTransactions(block,receipts);
    if(rows.length!==receipts.length||rows.some(row=>!row.status))throw Error('The chain changed during the read');
    return rows.map(({_live,...row})=>row);
  };
  const fromIndex=async height=>{
    const rows=[];let next=null;
    do {
      const page=await get(`/blocks/${height}/transactions${next?`?${new URLSearchParams(next)}`:''}`);
      if(!Array.isArray(page?.items)||page.items.some(row=>row?.block_number!==height))throw Error('Invalid transaction source response');
      rows.push(...page.items);next=page.next_page_params;
    } while(next&&rows.length<1000);
    return rows;
  };
  const listed=rows=>rows.map(({raw_input,decoded_input,...row})=>row);
  return async({status='',before=null,from='',to='',accept,softDeadline=0}={})=>{
    if(!ready())throw Error('The local node is not following the chain');
    const accepted=async rows=>{
      if(!accept)return rows;
      const answers=await Promise.all(rows.map(accept));
      return rows.filter((_,index)=>answers[index]);
    };
    const indexedBlock=async height=>listed(await accepted(await fromIndex(height)));
    // A block without any candidate costs one local read and no index request.
    const candidate=async height=>{
      const block=await rpc('eth_getBlockByNumber',[toHex(height),true]);
      return !Array.isArray(block?.transactions)||(await accepted(normalizedTransactions(block))).length>0;
    };
    const head=await header('latest');
    const first=to?await blockAt(Math.floor(Date.parse(to)/1000),head):head.number;
    const last=from?await blockAt(Math.ceil(Date.parse(from)/1000)-1,head)+1:0;
    let height=Math.min(first,before?before.block_number:head.number),walked=0,asked=0,archived=0,mode='node';
    const items=[],source=()=>mode==='node'?'node':'indexed',at=(block,position)=>({items,source:source(),next:{block_number:block,transaction_index:position}});
    while(height>=last) {
      // One full recent page needs few blocks unless the result is rare.
      const size=mode==='indexed'?accept?batch:3:mode==='history'?Math.min(historyBatch,historyBlocks-archived):status==='failed'||accept?batch:4;
      const heights=Array.from({length:Math.min(size,height-last+1)},(_,index)=>height-index);
      const receipts=mode==='indexed'?[]:mode==='history'?await history(heights).catch(()=>[]):await Promise.all(heights.map(item=>rpc('eth_getBlockReceipts',[toHex(item)]).catch(()=>null)));
      // Every Ink block holds at least its system transaction: an empty answer is a missing one.
      const kept=index=>Array.isArray(receipts[index])&&receipts[index].length>0;
      const skipped=mode==='indexed'&&accept?(await Promise.all(heights.map(candidate))).map(kept=>!kept):[];
      // Three index requests at a time, as without a filter, and never more than this page may ask.
      const early=[];
      if(mode==='indexed') {
        const wanted=heights.filter((_,index)=>!skipped[index]).slice(0,accept?indexBlocks-asked:heights.length);
        for(let offset=0;offset<wanted.length&&items.length+early.flat().length<limit;offset+=3)
          (await Promise.all(wanted.slice(offset,offset+3).map(indexedBlock))).forEach((rows,index)=>{early[heights.indexOf(wanted[offset+index])]=rows;});
      }
      for(const [index,block] of heights.entries()) {
        if(skipped[index]){walked++;height=block-1;continue;}
        if(mode==='indexed'&&!early[index])break;
        if(mode!=='indexed'&&!kept(index)){mode=mode==='node'&&status==='failed'&&history?'history':'indexed';break;}
        // An archive answer is used only when it belongs to the block of our own chain.
        const rows=early[index]??await fromNode(block,receipts[index],status).then(accepted,error=>{if(mode==='history')return indexedBlock(block);throw error;});
        if(early[index])asked++;
        if(mode==='history')archived++;
        walked++;height=block-1;
        const limitPosition=before&&block===before.block_number?before.transaction_index:END;
        for(const row of rows.filter(row=>row.position<limitPosition&&matches(row,status)).sort((a,b)=>b.position-a.position)) {
          items.push({...row,transaction_index:row.position});
          if(items.length>=limit)return at(block,row.position);
        }
      }
      // A rare result deserves a longer look than an empty page, within the visitor's patience.
      const enough=walked>=maxBlocks&&(items.length>0||Date.now()>=softDeadline);
      if(height>=last&&(enough||asked>=indexBlocks||archived>=historyBlocks))return at(height,END);
    }
    return {items,source:source(),next:null};
  };
}

// Block results from a public node, in a few batched requests. `allowance` is
// the number of blocks this server may ask for each minute, all visitors together.
export function createReceiptArchive({url,fetcher=fetch,size=50,allowance=3000,now=Date.now}) {
  let reset=0,spent=0;
  return async heights=>{
    if(now()>=reset){reset=now()+60000;spent=0;}
    if(spent+heights.length>allowance)throw Error('Receipt archive allowance used');
    spent+=heights.length;
    const parts=[];for(let index=0;index<heights.length;index+=size)parts.push(heights.slice(index,index+size));
    return (await Promise.all(parts.map(async part=>{
      const response=await fetcher(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(6000),headers:{'content-type':'application/json'},
        body:JSON.stringify(part.map((height,id)=>({jsonrpc:'2.0',id,method:'eth_getBlockReceipts',params:[toHex(height)]})))});
      const answers=response.ok?await response.json():null;
      if(!Array.isArray(answers))throw Error('Receipt archive unavailable');
      const results=new Map(answers.map(answer=>[answer?.id,answer?.result]));
      return part.map((_,id)=>Array.isArray(results.get(id))?results.get(id):null);
    }))).flat();
  };
}
