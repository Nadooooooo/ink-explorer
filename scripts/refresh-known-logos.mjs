// Writes server/known-logos.json: images for tokens the index knows without a logo.
// A token qualifies only when CoinGecko lists the very same contract address on
// another chain with the same symbol. Issuers deploy at one address everywhere,
// while a copy of a known name gets another address and keeps its neutral mark.
//   node scripts/refresh-known-logos.mjs   (reads a local Ink node, writes the file)
import {writeFile} from 'node:fs/promises';
import {decodeSymbol} from '../server/chain-facts.mjs';

const rpc=process.env.INK_RPC||'http://127.0.0.1:8545',gecko='https://api.coingecko.com/api/v3';
const read=async url=>{const response=await fetch(url,{signal:AbortSignal.timeout(60000)});if(!response.ok)throw Error(`${new URL(url).pathname}: HTTP ${response.status}`);return response.json();};
async function batch(calls,size=200) {
  const results=[];
  for(let index=0;index<calls.length;index+=size) {
    const body=calls.slice(index,index+size).map(([method,params],id)=>({jsonrpc:'2.0',id,method,params}));
    const response=await fetch(rpc,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(60000)});
    const answers=new Map((await response.json()).map(answer=>[answer.id,answer.result]));
    for(const {id} of body)results.push(answers.get(id));
  }
  return results;
}
const key=text=>String(text||'').toLowerCase().replace(/[^a-z0-9]/g,'');

const listed=new Map();
for(const coin of await read(`${gecko}/coins/list?include_platform=true`))for(const [platform,value] of Object.entries(coin.platforms||{})) {
  const address=String(value||'').toLowerCase();if(!/^0x[\da-f]{40}$/.test(address))continue;
  const entry=listed.get(address)||{coins:new Map(),ink:false};
  entry.coins.set(coin.id,coin);entry.ink||=platform==='ink';listed.set(address,entry);
}
const candidates=[...listed].filter(([,entry])=>!entry.ink).map(([address])=>address);
const codes=await batch(candidates.map(address=>['eth_getCode',[address,'latest']]));
const present=candidates.filter((_,index)=>codes[index]&&codes[index]!=='0x');
const facts=await batch(present.flatMap(to=>[['eth_call',[{to,data:'0x95d89b41'},'latest']],['eth_call',[{to,data:'0x18160ddd'},'latest']]]),100);
const matches=present.flatMap((address,index)=>{
  const symbol=decodeSymbol(facts[index*2]),supply=facts[index*2+1];
  if(!symbol||!supply||/^0x0*$/.test(supply))return [];
  const coin=[...listed.get(address).coins.values()].find(coin=>key(coin.symbol)===key(symbol));
  return coin?[{address,symbol,id:coin.id}]:[];
});
// Native ether has no contract, so no directory gives it an image.
matches.push({address:'0x'+'0'.repeat(40),symbol:'ETH',id:'ethereum'});
const images=new Map(),ids=[...new Set(matches.map(match=>match.id))];
for(let index=0;index<ids.length;index+=200)for(const coin of await read(`${gecko}/coins/markets?vs_currency=usd&per_page=250&ids=${ids.slice(index,index+200).join(',')}`))images.set(coin.id,coin.image);
const book=Object.fromEntries(matches.sort((a,b)=>a.address.localeCompare(b.address)).flatMap(({address,id})=>{
  const image=images.get(id);return image&&new URL(image).hostname==='coin-images.coingecko.com'?[[address,image]]:[];
}));
await writeFile(new URL('../server/known-logos.json',import.meta.url),JSON.stringify(book,null,1)+'\n');
console.log(`${Object.keys(book).length} logos`);
