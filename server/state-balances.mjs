// Balance changes of a transaction, read from our own node for recent blocks while the index has
// not fetched them yet. See createStateBalances() for when the index figures are trusted again.
const TRANSFER='0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',ZERO='0x'+'0'.repeat(40);
const ADDRESS=/^0x[\da-f]{40}$/i,WORD=/^0x[\da-f]{64}$/i,INTEGER=/^-?\d+$/;
const integer=value=>typeof value==='number'&&Number.isSafeInteger(value)?BigInt(value):typeof value==='string'&&INTEGER.test(value)?BigInt(value):null;
const quantity=value=>typeof value==='string'&&/^0x[\da-f]{1,64}$/i.test(value)?BigInt(value):null;
const hex=value=>'0x'+value.toString(16);

// The index fetches the balances of a transaction when someone first asks for it.
// Until then it answers null, or counts from zero; the node gives the exact figures
// for recent blocks. Older ones are trusted from the second look, seconds later.
export function createStateBalances({localUrl,fetcher=fetch,now=Date.now,timeoutMs=1500,settled=40n,traced=20n,fetched=4000,maxRows=100,limit=5000}) {
  const firstLook=new Map();
  const batch=async calls=>{
    const results=[];
    for(let start=0;start<calls.length;start+=50) {
      const part=calls.slice(start,start+50);
      const response=await fetcher(localUrl,{method:'POST',redirect:'error',signal:AbortSignal.timeout(timeoutMs),headers:{'content-type':'application/json'},
        body:JSON.stringify(part.map(([method,params],id)=>({jsonrpc:'2.0',id,method,params})))});
      const body=await response.json();
      if(!Array.isArray(body))throw Error('Malformed local RPC batch');
      part.forEach((_,id)=>results.push(body.find(item=>item?.id===id)?.result??null));
    }
    return results;
  };
  // What a transaction found and left, from the balances around its block.
  const around=(row,previous,current,moves,position)=>{
    const change=integer(row.change);
    if(change===null||previous===null||current===null)return null;
    const settledAt=before=>before>=0n&&before+change>=0n?[before,before+change]:null;
    if(current-previous===change&&!(moves?.some(move=>move.index!==position)))return settledAt(previous);
    if(moves) {
      // Other transactions of the block moved the same token: replay them in order.
      const sum=test=>moves.reduce((total,move)=>test(move.index)?total+move.amount:total,0n);
      if(previous+sum(()=>true)!==current||sum(index=>index===position)!==change)return null;
      return settledAt(previous+sum(index=>index<position));
    }
    const listed=integer(row.balance_before);
    if(listed===null)return null;
    const inside=before=>previous<=current&&change>=0n&&before>=previous&&before+change<=current;
    if(inside(listed))return settledAt(listed);
    return listed<previous&&inside(previous+listed)?settledAt(previous+listed):null;
  };
  // Exact [before, after] pairs for the rows the node can still prove.
  const prove=async(rows,number,position,blockHash)=>{
    const reads=rows.flatMap(row=>[number-1n,number].map(block=>row.type==='coin'?['eth_getBalance',[row.address.hash,hex(block)]]
      :['eth_call',[{to:row.token.address_hash,data:'0x70a08231'+row.address.hash.slice(2).toLowerCase().padStart(64,'0')},hex(block)]]));
    const tokens=[...new Set(rows.filter(row=>row.type==='token').map(row=>row.token.address_hash.toLowerCase()))];
    const [balances,[logs]]=await Promise.all([batch(reads),tokens.length?batch([['eth_getLogs',[{blockHash,address:tokens,topics:[TRANSFER]}]]]):[[]]]);
    return new Map(rows.flatMap((row,index)=>{
      const [previous,current]=balances.slice(index*2,index*2+2).map(quantity);
      let moves;
      if(row.type==='token') {
        if(!Array.isArray(logs))return [];
        const holder=row.address.hash.slice(2).toLowerCase();moves=[];
        for(const log of logs) {
          if(String(log.address).toLowerCase()!==row.token.address_hash.toLowerCase()||log.topics?.length!==3||!WORD.test(log.data||''))continue;
          const amount=BigInt(log.data),index=quantity(log.transactionIndex);
          if(log.topics[1].slice(-40).toLowerCase()===holder)moves.push({index,amount:-amount});
          if(log.topics[2].slice(-40).toLowerCase()===holder)moves.push({index,amount});
        }
      }
      const result=around(row,previous,current,moves,position);
      return result?[[row,result]]:[];
    }));
  };
  return async function stateBalances(value,id) {
    if(!value||typeof value!=='object'||Array.isArray(value))return value;
    const key=id.toLowerCase(),time=now();
    if(!firstLook.has(key)){firstLook.set(key,time);if(firstLook.size>limit)firstLook.delete(firstLook.keys().next().value);}
    const looked=time-firstLook.get(key)>=fetched;
    const rows=(Array.isArray(value.items)?value.items:[]).filter(row=>ADDRESS.test(row?.address?.hash||'')&&integer(row.change)!==null&&
      (row.type==='coin'||row.type==='token'&&row.address.hash.toLowerCase()!==ZERO));
    // `silent`: the node gave no head, so a recent block cannot be told from an old one.
    let age=null,exact=new Map(),silent=false;
    try {
      const [head,receipt]=await batch([['eth_blockNumber',[]],['eth_getTransactionReceipt',[id]]]);
      silent=quantity(head)===null;
      const number=quantity(receipt?.blockNumber),position=quantity(receipt?.transactionIndex);
      if(quantity(head)!==null&&number&&position!==null) {
        age=quantity(head)-number;
        const provable=rows.filter(row=>row.type==='coin'||row.token?.type==='ERC-20'&&ADDRESS.test(row.token.address_hash||'')).slice(0,maxRows);
        if(provable.length)exact=await prove(provable,number,position,receipt.blockHash);
      }
    } catch {silent=true;/* Without the node, every figure waits for the second look. */}
    // Amounts moved by internal calls join the list once the index has traced the block.
    if(age!==null&&age<traced)value.is_pending_update=true;
    for(const row of rows) {
      const result=exact.get(row);
      if(result)[row.balance_before,row.balance_after]=result.map(String);
      else if(age!==null&&age<=settled||!looked&&(silent||row.type==='token'&&(row.balance_before==null||/^0*$/.test(row.balance_before)))) {
        // A figure that cannot be checked yet stays visibly unavailable.
        row.balance_before=row.balance_after=null;value.is_pending_update=true;
      }
    }
    return value;
  };
}
