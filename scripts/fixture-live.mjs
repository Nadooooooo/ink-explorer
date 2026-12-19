// Simulated node stream for browser tests: a current head, a block and the
// balance of any address read at that block, as the account page requires.
const hash=number=>'0x'+number.toString(16).padStart(64,'0');

/** The server writes the real record into the document; a simulated address must not show it. */
export const ignoreDocumentRecord=context=>context.addInitScript(()=>{
  const find=Document.prototype.getElementById;
  Document.prototype.getElementById=function(id){return id==='ink-initial-record'?null:find.call(this,id);};
});

/** `now` follows the clock of the page. `balance` returns wei, or null when the node cannot answer. */
export async function simulateLive(context,{base,prefix='',now=Date.now,balance=()=>null,head=90000000}) {
  const chainId=prefix?763373:57073,sockets=new Set();let height=head,sequence=0;
  const frame=()=>{
    const at=now(),block={height,hash:hash(height),timestamp:new Date(at).toISOString()};
    return {type:'snapshot',protocol:'ink-observer.live.v1',sequence:++sequence,sentAt:new Date(at).toISOString(),block,blocks:[block],transactions:[],
      network:{chainId,expectedChainId:chainId,online:true,synced:true,stale:false,head:height,sampledAt:new Date(at).toISOString()}};
  };
  await context.route('**/api/live/config',route=>route.fulfill({json:{url:base.replace(/^http/,'ws')+prefix+'/api/live'}}));
  await context.route('**/api/live/snapshot',route=>route.fulfill({json:frame()}));
  await context.routeWebSocket(/\/api\/live$/,socket=>{sockets.add(socket);socket.onClose(()=>sockets.delete(socket));socket.send(JSON.stringify(frame()));});
  await context.route('**/api/address-balance/*',route=>{
    const value=balance(),at=now();
    if(value==null)return route.fulfill({status:503,json:{error:'Data source unavailable'}});
    return route.fulfill({json:{schema:1,chainId,address:new URL(route.request().url()).pathname.split('/').at(-1),balance:String(value),source:'local',observedAt:new Date(at).toISOString(),
      block:{number:height,hash:hash(height),timestamp:Math.floor(at/1000)}}});
  });
  // Each call moves the chain one block ahead, as the real stream does every second.
  return ()=>{height++;for(const socket of sockets)socket.send(JSON.stringify(frame()));};
}

/** One current transaction and one block per network, read from the tested site: their shape always follows the API. */
export async function sampleRecords(base) {
  const read=async(prefix,kind)=>{
    const response=await fetch(`${base}${prefix}/api/explorer/${kind}`),body=await response.json();
    if(!response.ok||!body.items?.length)throw new Error(`No sample ${kind} for ${prefix||'mainnet'}: HTTP ${response.status}`);
    return body.items[0];
  };
  const network=async prefix=>({transaction:await read(prefix,'transactions'),block:await read(prefix,'blocks')});
  return {mainnet:await network(''),sepolia:await network('/testnet')};
}

/** The current counters and chart catalogue of each network, as the statistics page receives them. */
export async function statisticsSources(base) {
  const read=async path=>{const response=await fetch(base+path);if(!response.ok)throw new Error(`${path}: HTTP ${response.status}`);return response.json();};
  const network=async prefix=>({counters:await read(prefix+'/api/stats/counters'),lines:await read(prefix+'/api/stats/lines')});
  return {mainnet:await network(''),sepolia:await network('/testnet')};
}

/** WebKit reports a request cut by a navigation as a page error. It is not one. */
export const cutRequest=message=>/due to access control checks/.test(message);

/** The contract reader only answers the site's own origin. A local copy that forwards to the real worker reads without one. */
export async function readFromLocalCopy(context,base) {
  if(!/^http:\/\/127\.0\.0\.1:/.test(base))return;
  await context.route('**/api/contract-rpc',async route=>{
    const response=await fetch(route.request().url(),{method:'POST',headers:{'content-type':'application/json'},body:route.request().postData()});
    await route.fulfill({status:response.status,json:await response.json()}).catch(()=>{});
  });
}
