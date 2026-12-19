// Per-visitor limits behind our own proxies: the public site names the visitor
// Cloudflare saw, the gateway passes it on only for the site, and the API counts
// by it. A visitor can never name an address of their own.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {join} from 'node:path';
import {registerHooks} from 'node:module';
import {WebSocket} from 'ws';
import {clientAddress,visitorKey} from '../server/client-address.mjs';
import {proxyPublicApi} from '../server/public-proxy.mjs';

registerHooks({resolve(specifier, context, next) {
  try {return next(specifier, context);}
  catch (error) {if(specifier.startsWith('./')&&context.parentURL?.includes('/src/')&&!/\.[a-z]+$/.test(specifier))return next(specifier+'.ts',context);throw error;}
}});
const {handleRequest}=await import('../cloudflare/worker.mjs');
const root=join(import.meta.dirname,'..'),HEADER='x-ink-client-address';
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const listen=async server=>{server.listen(0,'127.0.0.1');await once(server,'listening');return server.address().port;};
const freePort=async()=>{const server=net.createServer();const port=await listen(server);server.close();await once(server,'close');return port;};
const request=(peer,headers={})=>({socket:{remoteAddress:peer},headers});

test('a visitor is counted by address, an IPv6 visitor by its /64',()=>{
  assert.equal(visitorKey('203.0.113.7'),'203.0.113.7');
  assert.equal(visitorKey('::ffff:203.0.113.7'),'203.0.113.7');
  assert.equal(visitorKey('2001:db8:1:2:aaaa::1'),'2001:db8:1:2::/64');
  assert.equal(visitorKey('2001:db8:1:2:bbbb:cccc:dddd:eeee'),visitorKey('2001:db8:1:2::9'));
  assert.notEqual(visitorKey('2001:db8:1:3::1'),visitorKey('2001:db8:1:2::1'));
});

test('only a loopback peer, our own proxy, may name the visitor',()=>{
  assert.equal(clientAddress(request('127.0.0.1',{[HEADER]:'203.0.113.7'})),'203.0.113.7');
  assert.equal(clientAddress(request('::ffff:127.0.0.1',{[HEADER]:'2001:db8::1'})),'2001:db8:0:0::/64');
  assert.equal(clientAddress(request('198.51.100.4',{[HEADER]:'203.0.113.7'})),'198.51.100.4');
  assert.equal(clientAddress(request('127.0.0.1',{[HEADER]:'not an address'})),'127.0.0.1');
  assert.equal(clientAddress(request('127.0.0.1',{[HEADER]:['203.0.113.7','203.0.113.8']})),'127.0.0.1');
  assert.equal(clientAddress(request('127.0.0.1')),'127.0.0.1');
});

test('the site names the visitor Cloudflare saw, never one the visitor sent',async t=>{
  const original=globalThis.fetch,calls=[];
  globalThis.fetch=async(url,options)=>{calls.push(options.headers);return Response.json({});};
  t.after(()=>{globalThis.fetch=original;});
  const env={PUBLIC_URL:'https://inkexplorer.xyz',API_ORIGIN:'https://origin.example',ORIGIN_TOKEN:'test-only',ASSETS:{fetch:async()=>new Response('')}};
  const ask=headers=>handleRequest(new Request('https://inkexplorer.xyz/api/overview',{headers}),env);
  await ask({'cf-connecting-ip':'203.0.113.7',[HEADER]:'198.51.100.1'});
  await ask({[HEADER]:'198.51.100.1'});
  await ask({'cf-connecting-ip':'<script>'});
  assert.deepEqual(calls.map(headers=>headers.get(HEADER)),['203.0.113.7',null,null]);
});

test('the gateway passes on a named visitor only when its caller says so',async()=>{
  const seen=[];
  const fetcher=async(url,options)=>{seen.push(options.headers[HEADER]);return new Response('{}',{headers:{'content-type':'application/json'}});};
  const response=()=>({destroyed:false,writableEnded:false,writableFinished:false,headersSent:false,once(){},
    writeHead(){this.headersSent=true;},write(){return true;},end(){this.writableEnded=this.writableFinished=true;}});
  const req=headers=>({method:'GET',headers:{accept:'application/json',...headers},once(){}});
  await proxyPublicApi(req({[HEADER]:'198.51.100.1'}),response(),{origin:'http://127.0.0.1:9',path:'/api/overview',fetcher});
  await proxyPublicApi(req({}),response(),{origin:'http://127.0.0.1:9',path:'/api/overview',fetcher,client:'203.0.113.7'});
  await proxyPublicApi(req({}),response(),{origin:'http://127.0.0.1:9',path:'/api/overview',fetcher,client:'a b'});
  assert.deepEqual(seen,[undefined,'203.0.113.7',undefined]);
});

async function startGateway(t,token) {
  const received=[];
  const upstream=http.createServer((req,res)=>{received.push(req.headers[HEADER]);res.writeHead(200,{'content-type':'application/json'});res.end('{}');});
  upstream.on('upgrade',(req,socket)=>{received.push(req.headers[HEADER]);socket.destroy();});
  const upstreamPort=await listen(upstream);
  t.after(()=>{upstream.closeAllConnections?.();upstream.close();});
  const port=await freePort(),env={...process.env,INK_GATEWAY_PORT:String(port),INK_GATEWAY_UPSTREAM:`http://127.0.0.1:${upstreamPort}`};
  if(token)env.INK_ORIGIN_TOKEN=token;else delete env.INK_ORIGIN_TOKEN;
  const gateway=spawn(process.execPath,[join(root,'server/public-gateway.mjs')],{env,stdio:['ignore','pipe','pipe']});
  t.after(()=>gateway.kill());
  await new Promise((resolve,reject)=>{gateway.stdout.on('data',chunk=>{if(String(chunk).includes('listening'))resolve();});gateway.once('exit',code=>reject(new Error(`gateway stopped (${code})`)));});
  const get=headers=>new Promise((resolve,reject)=>http.get({host:'127.0.0.1',port,path:'/api/overview',headers},res=>{res.resume();res.on('end',resolve);}).on('error',reject));
  const upgrade=headers=>new Promise(resolve=>{
    const req=http.request({host:'127.0.0.1',port,path:'/api/live',headers:{connection:'Upgrade',upgrade:'websocket',...headers}});
    req.on('error',()=>resolve());req.on('close',()=>resolve());req.on('upgrade',(_,socket)=>{socket.destroy();resolve();});req.end();
  });
  return {received,get,upgrade};
}

test('the gateway passes on the visitor named by the site, which holds the token',async t=>{
  const {received,get,upgrade}=await startGateway(t,'site-secret');
  await get({'x-ink-origin-token':'site-secret',[HEADER]:'203.0.113.7'});
  await upgrade({'x-ink-origin-token':'site-secret',[HEADER]:'203.0.113.8'});
  for(let tries=0;received.length<2&&tries<50;tries++)await wait(20);
  assert.deepEqual(received,['203.0.113.7','203.0.113.8']);
});

test('a gateway without the token of the site passes on no visitor address',async t=>{
  const {received,get,upgrade}=await startGateway(t,'');
  await get({[HEADER]:'203.0.113.7'});
  await upgrade({[HEADER]:'203.0.113.8'});
  for(let tries=0;received.length<2&&tries<50;tries++)await wait(20);
  assert.deepEqual(received,[undefined,undefined]);
});

test('one visitor cannot hold more live feeds than allowed, and others still connect',async t=>{
  const port=await freePort(),away='http://127.0.0.1:9',base=`ws://127.0.0.1:${port}/api/live`;
  const server=spawn(process.execPath,[join(root,'server/server.mjs')],{cwd:root,stdio:'ignore',env:{...process.env,HOST:'127.0.0.1',PORT:String(port),INK_NETWORK:'mainnet',
    INK_RPC:away,INK_OP_NODE_RPC:away,INK_PUBLIC_RPC:away,BLOCKSCOUT_API:away,BLOCKSCOUT_STATS_API:away,INK_METRICS_URL:away,INK_LIVE_PER_VISITOR:'2',INK_LIVE_TOTAL:'4'}});
  t.after(()=>server.kill());
  for(let tries=0;tries<100;tries++){if(await fetch(`http://127.0.0.1:${port}/api/health`).then(r=>r.ok,()=>false))break;await wait(100);}
  const sockets=[];t.after(()=>sockets.forEach(socket=>socket.terminate()));
  const open=visitor=>new Promise(resolve=>{
    const socket=new WebSocket(base,{headers:{[HEADER]:visitor}});sockets.push(socket);
    socket.once('open',()=>resolve('open'));
    socket.once('unexpected-response',(_,response)=>{resolve(String(response.statusCode));});
    socket.once('error',()=>resolve('error'));
  });
  assert.deepEqual([await open('203.0.113.7'),await open('203.0.113.7')],['open','open']);
  assert.equal(await open('203.0.113.7'),'503','a third feed of one visitor waits');
  assert.equal(await open('203.0.113.9'),'open','another visitor is not affected');
  // A closed feed gives its place back.
  sockets[0].close();await once(sockets[0],'close');await wait(100);
  assert.equal(await open('203.0.113.7'),'open');
  // All visitors together stay within the total.
  assert.equal(await open('203.0.113.10'),'open');
  assert.equal(await open('203.0.113.11'),'503');
  assert.equal(server.exitCode,null);
});
