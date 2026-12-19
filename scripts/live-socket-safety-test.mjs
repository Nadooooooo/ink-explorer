// One visitor must never end the live connection of the others: malformed or
// oversized frames close their own socket, and unread answers are not stored.
import assert from 'node:assert/strict';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';
import {WebSocket} from 'ws';

const port=Number(process.env.SOCKET_TEST_PORT||4294),base=`http://127.0.0.1:${port}`;
// Nothing listens there: the live connection must hold without any source.
const away='http://127.0.0.1:9';
const server=spawn(process.execPath,['server/server.mjs'],{env:{...process.env,HOST:'127.0.0.1',PORT:String(port),INK_NETWORK:'mainnet',INK_RPC:away,INK_OP_NODE_RPC:away,INK_PUBLIC_RPC:away,BLOCKSCOUT_API:away,BLOCKSCOUT_STATS_API:away,INK_METRICS_URL:away},stdio:'ignore'});
let exited=false;server.once('exit',()=>{exited=true;});
const raw=()=>new Promise((resolve,reject)=>{
  const socket=net.connect(port,'127.0.0.1',()=>socket.write('GET /api/live HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n'));
  socket.closed_=false;socket.on('close',()=>{socket.closed_=true;});socket.on('error',()=>{});socket.once('error',reject);socket.once('data',data=>{assert.match(String(data),/101 Switching/);resolve(socket);});
});
const closes=async socket=>{socket.resume();for(let i=0;i<50&&!socket.closed_;i++)await wait(100);return socket.closed_;};
const mask=Buffer.alloc(4);
try{
  for(let i=0;i<100&&!exited;i++){if(await fetch(base+'/api/health').then(response=>response.ok,()=>false))break;await wait(100);}
  const visitor=new WebSocket(base.replace('http','ws')+'/api/live');let lost=false;visitor.on('close',()=>{lost=true;});await new Promise((resolve,reject)=>{visitor.once('open',resolve);visitor.once('error',reject);});
  for(const [name,frame] of [
    ['reserved bits',Buffer.concat([Buffer.from([0xf1,0x80]),mask])],
    ['unknown opcode',Buffer.concat([Buffer.from([0x83,0x80]),mask])],
    ['unmasked frame',Buffer.from([0x81,0x01,0x61])],
    ['broken text',Buffer.concat([Buffer.from([0x81,0x82]),mask,Buffer.from([0xc3,0x28])])],
    ['announced two gigabytes',Buffer.concat([Buffer.from([0x82,0xff,0,0,0,0,0x7f,0xff,0xff,0xff]),mask])],
    ['two kilobytes',Buffer.concat([Buffer.from([0x81,0xfe,0x08,0x00]),mask,Buffer.alloc(2048,97)])],
  ]){
    const socket=await raw();socket.write(frame);
    assert.equal(await closes(socket),true,`${name}: its own connection closes`);
    assert.equal(exited,false,`${name}: the server stays up`);assert.equal((await fetch(base+'/api/health')).status,200);
    console.log(JSON.stringify({name,passed:true}));
  }
  // Both kinds of ping still get their answer.
  const pong=new Promise(resolve=>visitor.once('pong',data=>resolve(String(data))));visitor.ping('hello');assert.equal(await Promise.race([pong,wait(3000)]),'hello');
  const word=new Promise(resolve=>visitor.on('message',data=>{if(JSON.parse(data).type==='pong')resolve(true);}));visitor.send('ping');assert.equal(await Promise.race([word,wait(3000)]),true);
  console.log(JSON.stringify({name:'ping answers',passed:true}));
  // A client that floods pings and never reads: its answers may not pile up.
  const before=(await (await fetch(base+'/api/health')).json());
  const flood=await raw();flood.pause();const ping=Buffer.concat([Buffer.from([0x89,0xfd]),mask,Buffer.alloc(125,97)]),block=Buffer.concat(Array(2000).fill(ping));
  let sent=0;const until=Date.now()+8000;
  while(!flood.closed_&&!flood.destroyed&&Date.now()<until){if(!flood.write(block))await Promise.race([new Promise(resolve=>flood.once('drain',resolve)),wait(250)]);sent+=block.length;}
  assert.equal(exited,false);assert.equal(lost,false,'the other visitor keeps the connection');
  assert.equal((await fetch(base+'/api/health')).status,200);assert.ok(before);
  const clients=(await (await fetch(base+'/api/health')).json()).websocket?.clients;
  assert.equal(clients,1,'only the ordinary visitor is left');
  console.log(JSON.stringify({name:'unread answers',passed:true,sentMegabytes:Math.round(sent/1e6),clients}));
  flood.destroy();visitor.close();
}finally{server.kill('SIGKILL');}
