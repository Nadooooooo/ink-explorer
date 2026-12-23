// The operator script, with a home of its own and a loopback server in place of Blockscout.
import assert from 'node:assert/strict';
import {after,before,beforeEach,test} from 'node:test';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,readdir,rm,stat,writeFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

const script=path.resolve(import.meta.dirname,'../ops/set-blockscout-key.sh'),key='proapi_test-Key_123456';
let server,origin,home,file,status=200;const asked=[];
before(async()=>{
  server=http.createServer(async(req,res)=>{
    if(req.url.endsWith('/api/sources')){
      const installed=await readFile(file,'utf8').then(()=>true,()=>false);
      res.end(JSON.stringify({index:{mode:installed?'keyed':'instance',state:'unknown',reason:null},node:{online:true}}));return;
    }
    asked.push({url:req.url,authorization:req.headers.authorization});res.writeHead(status);res.end('{}');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin=`http://127.0.0.1:${server.address().port}`;
});
after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(home,{recursive:true,force:true});});
beforeEach(async()=>{if(home)await rm(home,{recursive:true,force:true});home=await mkdtemp(path.join(tmpdir(),'ink-key-'));file=path.join(home,'.config/ink-explorer/blockscout-api-key');status=200;asked.length=0;});
const run=(input,args=[],env={})=>new Promise(resolve=>{
  const child=spawn('bash',[script,...args],{env:{PATH:process.env.PATH,HOME:home,BLOCKSCOUT_TEST_ORIGIN:origin,INK_LOCAL_API:origin,...env}});let output='';
  child.stdout.on('data',data=>output+=data);child.stderr.on('data',data=>output+=data);child.on('close',code=>resolve({code,output}));
  // A refusal can end the script before it reads its input: the closed pipe is not a failure of the test.
  child.stdin.on('error',()=>{});child.stdin.end(input);
});

test('a working key is installed for its owner only, and never shown',async()=>{
  const {code,output}=await run(`  ${key} \r\n`);
  assert.equal(code,0,output);assert.equal(await readFile(file,'utf8'),key+'\n');assert.equal((await stat(file)).mode&0o777,0o600);
  assert.deepEqual(asked,[{url:'/57073/api/v2/stats',authorization:`Bearer ${key}`}]);
  assert(!output.includes(key));assert.match(output,/Mainnet: .*"mode":"keyed"/);assert.match(output,/Sepolia: /);
  assert.deepEqual(await readdir(path.dirname(file)),['blockscout-api-key']);
});
test('a malformed key is refused without asking Blockscout',async()=>{
  for(const value of ['','abc','proapi_short','proapi_"quote" and more','proapi_abcdefgh\\n-H x']){const {code,output}=await run(value);assert.equal(code,1);assert.match(output,/must look like proapi_/);}
  assert.equal(asked.length,0);await assert.rejects(stat(file));
});
test('a refused key leaves the installed one untouched',async()=>{
  await mkdir(path.dirname(file),{recursive:true});await writeFile(file,'proapi_installed_before\n');
  for(status of [401,402,403,429,500]){const {code,output}=await run(key);assert.equal(code,1);assert.match(output,/Nothing was changed/);assert(!output.includes(key));}
  assert.equal(await readFile(file,'utf8'),'proapi_installed_before\n');
});
test('the key is sent to Blockscout or a loopback test, nowhere else, and is not an argument',async()=>{
  for(const url of ['http://api.blockscout.com','https://example.com','http://127.0.0.1:1@example.com'])assert.equal((await run(key,[],{BLOCKSCOUT_TEST_ORIGIN:url})).code,1,url);
  const {code,output}=await run('',[key]);assert.equal(code,1);assert(!output.includes(key));assert.equal(asked.length,0);
});
test('--remove removes the key, and says when there is none',async()=>{
  await run(key);const removed=await run('',['--remove']);assert.equal(removed.code,0);assert.match(removed.output,/Key removed/);assert.match(removed.output,/"mode":"instance"/);await assert.rejects(stat(file));
  assert.match((await run('',['--remove'])).output,/No key was installed/);
});
