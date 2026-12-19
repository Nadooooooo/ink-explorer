import test from 'node:test';
import assert from 'node:assert/strict';
import {createChainFacts,decodeSymbol} from '../server/chain-facts.mjs';

const word=value=>BigInt(value).toString(16).padStart(64,'0');
const text=value=>'0x'+word(32)+word(Buffer.byteLength(value))+Buffer.from(value).toString('hex').padEnd(64,'0');
const token=digit=>'0x'+String(digit).repeat(40);
const serve=answers=>{let calls=0;return {count:()=>calls,fetcher:async(_url,{body})=>{const part=JSON.parse(body);if(!Array.isArray(part))return {json:async()=>({result:part.method==='eth_blockNumber'?'0x10':answers(part)})};calls+=part.length;
  return {json:async()=>part.map(({id,params})=>({id,result:answers({to:params[0].to.toLowerCase(),data:params[0].data})}))};}};};

test('symbols are decoded from strings and early bytes32 contracts only',()=>{
  assert.equal(decodeSymbol(text('kBTC')),'kBTC');
  assert.equal(decodeSymbol('0x'+Buffer.from('MKR').toString('hex').padEnd(64,'0')),'MKR');
  for(const value of [null,'0x','0x1234','0x'+word(64)+word(4)+word(0),'0x'+word(32)+word(99)+word(0)])assert.equal(decodeSymbol(value),null);
});
test('the index regains the exact case of a symbol, never another name',async()=>{
  const {fetcher,count}=serve(({to})=>text(to===token(1)?'kBTC':'OTHER'));
  const facts=createChainFacts({localUrl:'http://node',fetcher});
  const value={items:[{token:{address_hash:token(1),symbol:'KBTC'}},{token:{address_hash:token(2),symbol:'USDC'}},{token:{address_hash:token(3),symbol:'aToken'}}]};
  await facts.tokenSymbols(value);
  assert.deepEqual(value.items.map(item=>item.token.symbol),['kBTC','USDC','aToken']);assert.equal(count(),2);
  await facts.tokenSymbols({address_hash:token(1),symbol:'KBTC'});assert.equal(count(),2);
});
test('a slow or failed node returns the answer unchanged',async()=>{
  const facts=createChainFacts({localUrl:'http://node',fetcher:async()=>{throw Error('down');}});
  const value={address_hash:token(1),symbol:'KBTC'};assert.deepEqual(await facts.tokenSymbols(structuredClone(value)),value);
  const pool={pool_id:token(5),dex:{id:'curve-ink'},fee:null};assert.deepEqual(await facts.poolFees(structuredClone(pool)),pool);
});
test('pool fees are stated as the contract charges them',async()=>{
  const curve={pool_id:token(5),dex:{id:'curve-ink'},fee:null},slip={pool_id:token(6),dex:{id:'velodrome-finance-slipstream-ink'},fee:null},v2={pool_id:token(7),dex:{id:'uniswap-v2-ink'},fee:'0.3'};
  const {fetcher}=serve(({to})=>'0x'+word(to===token(5)?4_000_000:500));
  await createChainFacts({localUrl:'http://node',fetcher}).poolFees({items:[curve,slip,v2]});
  assert.deepEqual([curve.fee,slip.fee,v2.fee],['0.04','0.05','0.3']);
});
