import {registerHooks} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {mkdtemp,readFile,readdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
registerHooks({resolve(specifier,context,next){try{return next(specifier,context);}catch(error){if(specifier.startsWith('.')&&!/\.[a-z]+$/.test(specifier))return next(specifier+'.ts',context);throw error;}}});
const {createUsageStats,classifyUsage,responseTime}=await import('../server/usage-stats.mjs');
const {robotName,robotNames}=await import('../server/robots.mjs');
const {createPublicRpc,readServices}=await import('../server/public-rpc.mjs');
const {usageCopy}=await import('../src/usage-copy.ts');
const {readUsageReport,usageReaders,usageScale,usageShare}=await import('../src/usage-data.ts');
const folder=()=>mkdtemp(join(tmpdir(),'ink-usage-'));
const start=Date.parse('2026-12-11T10:20:00Z'),address='0x'+'ab'.repeat(20);

test('a request is filed under a known name, never under the text of the visitor',()=>{
 const files=new Set(['assets/app-1.js','index.html','theme.js']);
 const cases={
  '/':{kind:'pages',route:'home',sepolia:false},['/address/'+address]:{kind:'pages',route:'address',sepolia:false},'/testnet/blocks':{kind:'pages',route:'blocks',sepolia:true},'/usage':{kind:'pages',route:'usage',sepolia:false},
  '/api/rpc':{kind:'rpc',sepolia:false},'/testnet/api/rpc':{kind:'rpc',sepolia:true},
  ['/api/explorer/addresses/'+address+'/transactions']:{kind:'api',endpoint:'/explorer/addresses/{address}/transactions',sepolia:false},
  '/api/explorer/optimism/batches/count':{kind:'api',endpoint:'/explorer/optimism/batches/count',sepolia:false},'/api/explorer/optimism/batches/12':{kind:'api',endpoint:'/explorer/optimism/batches/{number}',sepolia:false},
  ['/api/secret/'+address]:{kind:'api',endpoint:'other',sepolia:false},'/assets/app-1.js':{kind:'other',sepolia:false},'/wp-login.php':{kind:'other',sepolia:false},'/%zz':{kind:'other',sepolia:false},
 };
 for(const [path,expected] of Object.entries(cases)) assert.deepEqual(classifyUsage(path,files),expected,path);
 assert.equal(JSON.stringify(Object.keys(cases).map(path=>classifyUsage(path,files))).includes(address),false);
});

test('totals, hours and days agree, survive a restart and keep nothing personal',async()=>{
 const file=join(await folder(),'runtime/usage.json');let time=start;
 let usage=createUsageStats({file,now:()=>time});
 usage.request({kind:'pages',route:'home',status:200,ms:3});usage.request({kind:'rpc',status:429,ms:1,service:true});usage.calls(['eth_call','eth_call','0xdead']);
 time+=3600000;usage.request({kind:'api',endpoint:'/network',status:503,ms:40000,sepolia:true});usage.request({kind:'other',status:200,ms:9});
 const close=usage.connected();assert.equal(usage.report('24h').live.connections,1);close();close();assert.equal(usage.report('24h').live.connections,0);
 usage.stop();
 usage=createUsageStats({file,now:()=>time});
 const day=usage.report('24h'),week=usage.report('7d');
 assert.deepEqual(day.points.map(point=>[point.at,point.requests]),[['2026-12-11T10:00:00.000Z',2],['2026-12-11T11:00:00.000Z',2]],'No bar is invented before the first count');
 for(const report of [day,week]) {
  assert.deepEqual([report.period.requests,report.period.pages,report.period.api,report.period.rpc,report.period.other,report.period.calls,report.period.limited,report.period.failures,report.period.service,report.period.sepolia,report.period.connections],[4,1,1,1,1,3,1,1,1,1,1]);
  assert.deepEqual(report.top.methods,[{name:'eth_call',requests:2},{name:'other',requests:1}]);
  assert.equal(report.allTime.requests,4);assert.equal(report.period.responseMs.most,null,'Past the last bound');assert.equal(report.period.responseMs.half,5);
 }
 assert.equal(usage.report('1y'),null);
 const saved=await readFile(file,'utf8');assert.equal(saved.includes('0xdead'),false);assert.equal((await readdir(join(file,'..'))).length,1);
 usage.stop();
});

test('old hours leave, days stay, and the last minute forgets',async()=>{
 const file=join(await folder(),'usage.json');let time=start;const usage=createUsageStats({file,now:()=>time});
 usage.request({kind:'pages',route:'home',status:200,ms:3});assert.equal(usage.report('24h').live.requestsLastMinute,1);
 time+=61000;assert.equal(usage.report('24h').live.requestsLastMinute,0);
 time+=40*86400000;usage.request({kind:'pages',route:'home',status:200,ms:3});usage.save();
 const saved=JSON.parse(await readFile(file,'utf8'));assert.equal(Object.keys(saved.hours).length,1);assert.equal(Object.keys(saved.days).length,2);
 assert.equal(usage.report('24h').points.length,24);assert.equal(usage.report('30d').period.requests,1);assert.equal(usage.report('90d').period.requests,2);assert.equal(usage.report('90d').points.length,41);
 usage.stop();
});

test('a page asked by a program is told from one a browser opens',()=>{
 const chrome='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',browser={'sec-fetch-mode':'navigate'};
 const people=[chrome,'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0','Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  // Browsers and phones whose name looks like the one of a robot.
  'Mozilla/5.0 (Linux; Android 13; CUBOT NOTE 50) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36','Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 DuckDuckGo/7 Safari/605.1.15',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 YaBrowser/25.10.0 Safari/537.36','Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 YandexSearch/25.1 Mobile Safari/537.36',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 musical_ly_36.0 BytedanceWebview/d8a21c6'];
 for(const agent of people) assert.equal(robotName({'user-agent':agent,...browser}),'',agent);
 assert.equal(robotName({'user-agent':'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.6 Safari/605.1.15'}),'','Safari 15 never sent the Sec-Fetch headers');
 const chromeOnPhone=version=>robotName({'user-agent':`Mozilla/5.0 (iPhone; CPU iPhone OS ${version} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0 Mobile/15E148 Safari/604.1`});
 assert.deepEqual(['15_6','16_3_1','16_4','17_0'].map(chromeOnPhone),['','','unnamed','unnamed'],'Every browser of an old iPhone is Safari inside');
 const programs={'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.3; +https://openai.com/gptbot)':'OpenAI','Mozilla/5.0 (Linux; Android 6.0.1) AppleWebKit/537.36 Chrome/143.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)':'Google',
  'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)':'Microsoft Bing','meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)':'Meta','Mozilla/5.0 (compatible; YandexBot/3.0; +http://yandex.com/bots)':'Yandex','DuckDuckBot/1.1; (+http://duckduckgo.com/duckduckbot.html)':'DuckDuckGo',
  'Mozilla/5.0 (compatible; SomeNewCrawler/1.0)':'named','python-requests/2.32':'named','curl/8.9.1':'named','secret-program':'unnamed','':'unnamed',[chrome]:'unnamed'};
 for(const [agent,name] of Object.entries(programs)) {assert.equal(robotName({'user-agent':agent}),name,agent);assert.ok(robotNames.includes(name));}
 assert.equal(robotName(),'unnamed');assert.equal(robotName({'user-agent':'Mozilla/5.0 (compatible; Googlebot/2.1)',...browser}),'Google','A robot that runs a browser is still a robot');
});

test('robots are counted apart from readers, by name',async()=>{
 const file=join(await folder(),'usage.json'),time=start,usage=createUsageStats({file,now:()=>time});
 usage.request({kind:'pages',route:'home',status:200,ms:3});
 for(let index=0;index<9;index++) usage.request({kind:'pages',route:'block',status:200,ms:3,robot:'OpenAI'});
 usage.request({kind:'pages',route:'block',status:200,ms:3,robot:'unnamed'});
 usage.request({kind:'api',endpoint:'/network',status:200,ms:3,robot:''});
 const report=usage.report('24h');
 assert.deepEqual([report.period.requests,report.period.pages,report.period.robots,report.period.mixed,report.period.api],[12,1,10,0,1]);
 assert.deepEqual(report.top.robots,[{name:'OpenAI',requests:9},{name:'unnamed',requests:1}]);assert.deepEqual(report.top.routes,[{name:'home',requests:1}],'The pages people open');
 assert.deepEqual(report.live,{requestsLastMinute:12,robotsLastMinute:10,connections:0});assert.equal(report.robotsSince,new Date(start).toISOString());
 assert.equal(usageReaders(report.period),2);usage.stop();
 assert.equal((await readdir(join(file,'..'))).length,1,'A new file has nothing to set aside');
});

test('pages counted before robots were told apart are set aside, once, and the earlier file is kept',async()=>{
 const directory=await folder(),file=join(directory,'usage.json'),hour=Math.floor(start/3600000)*3600000,day=Math.floor(start/86400000)*86400000;
 const old={requests:50,pages:40,api:6,rpc:4,routes:{block:39,home:1},endpoints:{'/network':6}};
 const before=JSON.stringify({version:1,since:'2026-12-01T00:00:00.000Z',total:old,hours:{[hour]:old},days:{[day]:old}});await writeFile(file,before);
 for(let run=0;run<2;run++) {
  const usage=createUsageStats({file,now:()=>start+run*1000});if(!run)usage.request({kind:'pages',route:'home',status:200,ms:3});
  const {period,allTime,top,robotsSince,since}=usage.report('24h');
  for(const counts of [period,allTime]) assert.deepEqual([counts.requests,counts.pages,counts.robots,counts.mixed,counts.api,counts.rpc],[51,1,0,40,6,4]);
  assert.equal(usageReaders(period),11);assert.deepEqual(top.routes,[{name:'home',requests:1}]);assert.equal(robotsSince,new Date(start).toISOString());assert.equal(since,'2026-12-01T00:00:00.000Z');usage.stop();
 }
 assert.equal(await readFile(file+'.before-robots','utf8'),before);
 // The previous version, put back for a while, drops the counts it does not know. The next start finds them again in the total.
 const kept=JSON.parse(await readFile(file,'utf8')),forget=({robots,mixed,robotNames,...counts})=>({...counts,requests:counts.requests+1,pages:counts.pages+1});
 await writeFile(file,JSON.stringify({version:1,since:kept.since,total:forget(kept.total),hours:{[hour]:forget(kept.hours[hour])},days:{[day]:forget(kept.days[day])}}));
 const again=createUsageStats({file,now:()=>start+5000}),{allTime}=again.report('24h');again.stop();
 assert.deepEqual([allTime.requests,allTime.pages,allTime.mixed,allTime.api,allTime.rpc],[52,0,42,6,4]);assert.equal(await readFile(file+'.before-robots','utf8'),before,'The first file is never replaced');
});

test('what has no name closes a list, and a report without robots still reads',()=>{
 const usage=createUsageStats({now:()=>start,warn(){}});
 for(let index=0;index<5;index++) usage.request({kind:'api',endpoint:'other',status:404,ms:1});usage.request({kind:'api',endpoint:'/network',status:200,ms:1});
 const report=usage.report('24h');usage.stop();assert.deepEqual(report.top.endpoints,[{name:'/network',requests:1},{name:'other',requests:5}]);
 const strip=({robots,mixed,...counts})=>counts,{robotsSince,...older}=report,{robots,...top}=report.top;
 const read=readUsageReport({...older,top,allTime:strip(report.allTime),period:strip(report.period),points:report.points.map(strip)},'24h');
 assert.deepEqual([read.period.robots,read.period.mixed,read.allTime.robots,read.points[0].mixed],[0,0,0,0]);assert.equal(usageReaders(read.period),6);
});

test('a damaged file is set aside and an earlier total is kept',async()=>{
 const directory=await folder(),file=join(directory,'usage.json');await writeFile(file,'{"version":1,');
 const usage=createUsageStats({file,now:()=>start,warn(){}});usage.request({kind:'other',status:200});usage.stop();
 assert.deepEqual((await readdir(directory)).sort(),['usage.json','usage.json.unreadable-'+start]);
 const earlier={requests:10,from:'2026-11-27T00:00:00Z',to:'2026-12-11T00:00:00Z'};
 await writeFile(file,JSON.stringify({...JSON.parse(await readFile(file,'utf8')),earlier}));
 const again=createUsageStats({file,now:()=>start});assert.deepEqual(again.report('24h').earlier,earlier);again.request({kind:'other',status:200});again.stop();
 assert.deepEqual(JSON.parse(await readFile(file,'utf8')).earlier,earlier);
});

test('response times are bounds, shares round down and scales are round',()=>{
 assert.equal(responseTime([0,0,0],.5),null);assert.equal(responseTime([90,5,5],.95),10);
 assert.equal(usageShare(99999,100000),.9999);assert.equal(usageShare(0,0),1);assert.equal(usageShare(3,2),1);
 for(const [tallest,top] of [[0,2],[3,4],[7,8],[10,10],[11,20],[41,50],[1999,2000],[52000,60000]]) assert.equal(usageScale(tallest),top,String(tallest));
 for(const copy of Object.values(usageCopy)) for(const [key,text] of Object.entries(copy)) assert.deepEqual(text.match(/\{\w+\}/g)?.sort(),usageCopy.en[key].match(/\{\w+\}/g)?.sort(),key);
});

test('our own service has its own allowance and leaves the public one untouched',async()=>{
 const file=join(await folder(),'services.json');assert.equal((await readServices(file)).size,0);
 await writeFile(file,JSON.stringify([{name:'Bad',addresses:['not-an-ip']}]));await assert.rejects(readServices(file));
 await writeFile(file,JSON.stringify([{name:'Bad',addresses:['192.0.2.1'],rpc:{logBlocks:9}}]));await assert.rejects(readServices(file));
 await writeFile(file,JSON.stringify([{name:'Ink Wrapped',addresses:['192.0.2.1','2001:db8::1'],rpc:{methodsPerMinute:60,batch:50,concurrentRequests:2}}]));
 const counted=[],head={number:'0x10000',timestamp:'0x'+Math.floor(start/1000).toString(16)};let hold=null;
 const fetcher=async(_url,init)=>{const {method}=JSON.parse(init.body);if(method==='eth_gasPrice'&&hold)await hold;return Response.json({jsonrpc:'2.0',id:1,result:{eth_chainId:'0xdef1',eth_syncing:false,eth_getBlockByNumber:head}[method]??'0x1'});};
 const handler=createPublicRpc({localUrl:'http://node.invalid',chainId:57073,origin:'https://inkexplorer.xyz',fetcher,now:()=>start,trustProxy:true,allowances:await readServices(file),onCalls:names=>counted.push(...names),policy:{methodsPerMinute:5,globalMethodsPerMinute:5,batch:3,concurrentRequests:1}});
 const server=http.createServer(handler);server.listen(0,'127.0.0.1');await once(server,'listening');
 const post=async(ip,count,method='eth_blockNumber')=>(await fetch('http://127.0.0.1:'+server.address().port,{method:'POST',headers:{'content-type':'application/json','cf-connecting-ip':ip},body:JSON.stringify(Array.from({length:count},(_,id)=>({jsonrpc:'2.0',id,method,params:[]})))})).status;
 assert.equal(await post('198.51.100.7',4),400,'Ordinary callers keep the public batch size');
 assert.equal(await post('192.0.2.1',50),200);assert.equal(await post('2001:db8::1',11),429,'Both addresses share one allowance');
 assert.equal(await post('198.51.100.7',3),200,'The service did not use the public allowance');assert.equal(await post('198.51.100.7',3),429);
 assert.equal(counted.length,53);
 let release;hold=new Promise(resolve=>{release=resolve;});
 const slow=[post('192.0.2.1',1,'eth_gasPrice'),post('192.0.2.1',1,'eth_gasPrice')];await new Promise(resolve=>setTimeout(resolve,50));
 assert.equal(await post('192.0.2.1',1),429,'Its own limit of simultaneous requests');release();assert.deepEqual(await Promise.all(slow),[200,200]);assert.equal(await post('192.0.2.1',1),200);
 server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
});
