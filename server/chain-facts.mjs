// Exact facts read from our own node to complete index answers: ERC-20 symbols in their real case,
// and the fee each pool charges now. Every read is bounded in time; on failure the index answer is
// returned unchanged, so this module can only improve an answer, never break it.
import {keccak256} from 'ethers';

const ADDRESS=/^0x[\da-f]{40}$/i,POOL_ID=/^0x[\da-f]{64}$/i;
const V4_POOL_MANAGER='0x360E68faCcca8cA495c1B759Fd9EEe466db9FB32',V4_POSITION_MANAGER='0x1b35d13a2E2528f192637F14B05f0Dc0e7dEB566',V4_POOLS_SLOT=6n;
const V4_SWAP='0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f';
const word=value=>BigInt(value).toString(16).padStart(64,'0');

// ERC-20 symbols are strings, with a few early bytes32 contracts.
export function decodeSymbol(data) {
  if(typeof data!=='string'||!/^0x(?:[\da-f]{2})+$/i.test(data))return null;
  const bytes=Buffer.from(data.slice(2),'hex');
  let text;
  if(bytes.length===32)text=bytes.subarray(0,bytes.indexOf(0)<0?32:bytes.indexOf(0));
  else {
    if(bytes.length<64||BigInt('0x'+bytes.subarray(0,32).toString('hex'))!==32n)return null;
    const length=BigInt('0x'+bytes.subarray(32,64).toString('hex'));
    if(length>BigInt(bytes.length-64))return null;
    text=bytes.subarray(64,64+Number(length));
  }
  try{return new TextDecoder('utf-8',{fatal:true}).decode(text)||null;}catch{return null;}
}

function visit(value,found,depth=0) {
  if(!value||typeof value!=='object'||depth>8||found.seen++>20000)return;
  if(Array.isArray(value)){for(const item of value)visit(item,found,depth+1);return;}
  const address=typeof value.address_hash==='string'?value.address_hash:null;
  // The price directory behind the index writes symbols in capitals: KBTC for
  // kBTC, NVDAX for NVDAx. A symbol with a lowercase letter is already exact.
  if(address&&ADDRESS.test(address)&&typeof value.symbol==='string'&&/\p{Lu}/u.test(value.symbol)&&value.symbol===value.symbol.toUpperCase()) {
    const key=address.toLowerCase();
    if(!found.tokens.has(key))found.tokens.set(key,[]);
    found.tokens.get(key).push(value);
  }
  for(const item of Object.values(value))if(item&&typeof item==='object')visit(item,found,depth+1);
}

// Facts the node can state exactly and the index gets wrong or leaves empty.
// They only complete an answer: a slow or failed read returns it unchanged.
export function createChainFacts({localUrl,fetcher=fetch,now=Date.now,timeoutMs=700,limit=20000}) {
  const symbols=new Map(),fees=new Map();
  const remember=(map,key,value,ttl)=>{map.delete(key);map.set(key,{value,until:now()+ttl});if(map.size>limit)map.delete(map.keys().next().value);};
  const known=(map,key)=>{const entry=map.get(key);return entry&&entry.until>now()?entry:undefined;};
  const calls=async requests=>{
    const results=[];
    for(let index=0;index<requests.length;index+=50) {
      const part=requests.slice(index,index+50);
      const response=await fetcher(localUrl,{method:'POST',redirect:'error',signal:AbortSignal.timeout(timeoutMs),headers:{'content-type':'application/json'},
        body:JSON.stringify(part.map(({to,data},id)=>({jsonrpc:'2.0',id,method:'eth_call',params:[{to,data},'latest']})))});
      const body=await response.json();
      if(!Array.isArray(body))throw Error('Malformed local RPC batch');
      for(let id=0;id<part.length;id++){const item=body.find(value=>value?.id===id);results.push(typeof item?.result==='string'?item.result:null);}
    }
    return results;
  };
  // The node keeps recent receipts only: enough to know what the last swap paid.
  async function lastSwapFees(ids) {
    const request=async(method,params)=>{
      const response=await fetcher(localUrl,{method:'POST',redirect:'error',signal:AbortSignal.timeout(timeoutMs),headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
      return (await response.json()).result;
    };
    const head=Number(await request('eth_blockNumber',[])),found=new Map();
    if(!Number.isSafeInteger(head))return found;
    const logs=await request('eth_getLogs',[{address:V4_POOL_MANAGER,fromBlock:'0x'+Math.max(0,head-5000).toString(16),toBlock:'latest',topics:[V4_SWAP,ids]}]);
    for(const log of Array.isArray(logs)?logs:[]) {
      const fee=typeof log.data==='string'&&log.data.length===386?Number(BigInt('0x'+log.data.slice(-64)))/1e4:NaN;
      if(fee>=0&&fee<=100)found.set(String(log.topics?.[1]).toLowerCase(),fee);
    }
    return found;
  }
  async function tokenSymbols(value) {
    try {
      const found={tokens:new Map(),seen:0};visit(value,found);
      const unknown=[...found.tokens.keys()].filter(address=>!known(symbols,address)).slice(0,200);
      if(unknown.length) {
        const answers=await calls(unknown.map(to=>({to,data:'0x95d89b41'})));
        unknown.forEach((address,index)=>{const symbol=decodeSymbol(answers[index]);remember(symbols,address,symbol,symbol?864e5:6e5);});
      }
      for(const [address,tokens] of found.tokens) {
        const symbol=known(symbols,address)?.value;
        // Only the case may differ. Another name is a different statement.
        if(symbol)for(const token of tokens)if(symbol.toUpperCase()===token.symbol)token.symbol=symbol;
      }
    } catch {/* Keep the index wording when the node does not answer in time. */}
    return value;
  }
  // Percentages as charged by the contract now. A hook can set the fee of each
  // swap: such a pool is marked dynamic instead of being shown as free.
  async function poolFees(value) {
    try {
      const pools=(Array.isArray(value?.items)?value.items:[value]).filter(pool=>pool&&typeof pool==='object'&&typeof pool.dex?.id==='string'&&typeof pool.pool_id==='string');
      const kind=pool=>/^uniswap-v4/.test(pool.dex.id)&&POOL_ID.test(pool.pool_id)?'v4':!ADDRESS.test(pool.pool_id)?null:/slipstream/.test(pool.dex.id)?'pips'
        :pool.fee!=null?null:/^curve/.test(pool.dex.id)?'curve':/^(?:velodrome|aerodrome)-finance-v2/.test(pool.dex.id)?'solidly':null;
      const wanted=pools.map(pool=>({pool,kind:kind(pool),key:pool.pool_id.toLowerCase()})).filter(item=>item.kind);
      const unknown=wanted.filter(item=>!known(fees,item.key)).slice(0,100);
      if(unknown.length) {
        const reads={
          v4:key=>[{to:V4_POOL_MANAGER,data:'0x1e2eaeaf'+keccak256(key+word(V4_POOLS_SLOT)).slice(2)},{to:V4_POSITION_MANAGER,data:'0x86b6be7d'+key.slice(2,52).padEnd(64,'0')}],
          solidly:key=>[{to:key,data:'0xc45a0155'},{to:key,data:'0x22be3de1'}],
          pips:key=>[{to:key,data:'0xddca3f43'}],curve:key=>[{to:key,data:'0xddca3f43'}],
        };
        const groups=unknown.map(item=>reads[item.kind](item.key)),answers=await calls(groups.flat()),second=[],hooked=[];
        const amount=data=>typeof data==='string'&&/^0x[\da-f]{64}$/i.test(data)?BigInt(data):null;
        const save=(key,percent,dynamic=false)=>remember(fees,key,percent!==null&&percent>=0&&percent<=100||dynamic?{percent:percent===null?null:String(percent),dynamic}:null,6e4);
        let cursor=0;
        unknown.forEach((item,index)=>{
          const [main,extra]=answers.slice(cursor,cursor+=groups[index].length),raw=amount(main);
          if(item.kind==='solidly'){const stable=amount(extra);if(raw&&stable!==null&&stable<=1n)second.push({key:item.key,to:'0x'+main.slice(-40),data:'0xcc56b2c5'+word(item.key)+word(stable)});else save(item.key,null);return;}
          if(item.kind!=='v4')return save(item.key,raw===null?null:Number(raw)/(item.kind==='curve'?1e8:1e4));
          // Slot0 packs price, tick, protocol fee and LP fee from the low bits up.
          // The pool key, fifth of its words, says whether a hook decides the fee.
          const lp=raw?Number((raw>>208n)&0xffffffn)/1e4:null,tier=typeof extra==='string'&&extra.length===322?BigInt('0x'+extra.slice(130,194)):0n;
          const spacing=typeof extra==='string'&&extra.length===322?BigInt('0x'+extra.slice(194,258)):0n;
          if(tier===0x800000n||lp===0&&spacing===0n)hooked.push({key:item.key,lp:lp||null,dynamic:tier===0x800000n});else save(item.key,lp);
        });
        if(hooked.length) {
          const charged=await lastSwapFees(hooked.map(item=>item.key)).catch(()=>new Map());
          for(const {key,lp,dynamic} of hooked){const fee=charged.get(key);save(key,fee??lp,dynamic||fee!=null);}
        }
        if(second.length) {
          const values=await calls(second);
          second.forEach(({key},index)=>{const raw=amount(values[index]);save(key,raw===null?null:Number(raw)/100);});
        }
      }
      for(const {pool,key} of wanted) {
        const fee=known(fees,key)?.value;
        if(fee){pool.fee=fee.percent;if(fee.dynamic)pool.fee_dynamic=true;}
      }
    } catch {/* A missing fee stays visibly unavailable. */}
    return value;
  }
  return {tokenSymbols,poolFees};
}
