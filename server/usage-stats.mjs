// Request totals behind the public /usage page, kept in memory and written atomically to one file.
import {closeSync,constants,copyFileSync,fsyncSync,mkdirSync,openSync,readFileSync,renameSync,writeSync} from 'node:fs';
import {dirname} from 'node:path';
import {apiRoutes} from '../src/api-catalog.ts';
import {publicRpcMethods} from '../src/rpc-policy.ts';
import {parseExplorerPath} from '../src/page-seo.ts';

// Counts the requests this server answers. Only totals are kept: no address, no
// wallet, no user agent and no full URL ever reaches this module's memory or file.
const HOUR=3600000,DAY=86400000;
const HOURS_KEPT=8*24;
export const usageRanges={'24h':{step:HOUR,points:24},'7d':{step:DAY,points:7},'30d':{step:DAY,points:30},'90d':{step:DAY,points:90}};
// Upper bounds of the response times, in milliseconds. The last one is open.
const bounds=[5,10,25,50,100,250,500,1000,2500,5000,10000];
// `robots` are pages read by programs. `mixed` are the pages counted before the two were told apart.
const numbers=['requests','pages','robots','mixed','api','rpc','other','calls','connections','limited','failures','service','sepolia'];
const lists=['methods','endpoints','routes','robotNames'];
const methods=new Set(publicRpcMethods);
const endpoints=apiRoutes.map(([path])=>({path,pattern:new RegExp('^'+path.split('/').map(part=>/^\{.*\}$/.test(part)?'[^/]+':part.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('/')+'/?$'),open:path.split('{').length})).sort((a,b)=>a.open-b.open);

/** What was asked, in terms the totals can keep. A catalogue entry or "other": never the visitor's own text. */
export function classifyUsage(pathname,fileNames=new Set()) {
  const sepolia=/^\/testnet(?:\/|$)/.test(pathname),path=sepolia?pathname.slice(8)||'/':pathname;
  if(/^\/api\/rpc\/?$/.test(path)) return {kind:'rpc',sepolia};
  if(/^\/api(?:\/|$)/.test(path)) {
    const route=path.slice(4);
    return {kind:'api',sepolia,endpoint:endpoints.find(item=>item.pattern.test(route))?.path??'other'};
  }
  let name=pathname.slice(1);try {name=decodeURIComponent(name);} catch { /* Not one of our files. */ }
  if(fileNames.has(name)&&name!=='index.html') return {kind:'other',sepolia};
  const page=parseExplorerPath(path,sepolia?'/testnet':'');
  return page?{kind:'pages',sepolia,route:page.name}:{kind:'other',sepolia};
}

const blank=()=>({...Object.fromEntries(numbers.map(key=>[key,0])),times:Array(bounds.length+1).fill(0),...Object.fromEntries(lists.map(key=>[key,{}]))});
const amount=value=>Number.isSafeInteger(value)&&value>=0?value:0;
function bucket(saved) {
  const value=blank();
  for(const key of numbers) value[key]=amount(saved?.[key]);
  for(const index of value.times.keys()) value.times[index]=amount(saved?.times?.[index]);
  for(const key of lists) for(const [name,count] of Object.entries(saved?.[key]??{})) if(amount(count)) value[key][name]=count;
  return value;
}
function add(target,source) {
  for(const key of numbers) target[key]+=source[key];
  source.times.forEach((count,index)=>{target.times[index]+=count;});
  for(const key of lists) for(const [name,count] of Object.entries(source[key])) target[key][name]=(target[key][name]??0)+count;
  return target;
}
/** The bound under which this share of the answers fell; null without answers or past the last bound. */
export function responseTime(times,share) {
  const all=times.reduce((sum,count)=>sum+count,0);
  let seen=0;
  for(const [index,bound] of bounds.entries()) {seen+=times[index];if(all&&seen>=all*share) return bound;}
  return null;
}

export function createUsageStats({file,now=Date.now,saveEvery=10000,warn=console.warn}={}) {
  let state,dirty=false,broken=false;
  const recent=new Map();let live=0;
  const fresh=()=>{const since=new Date(now()).toISOString();return {version:1,since,robotsSince:since,total:blank(),hours:{},days:{}};};
  try {
    const saved=JSON.parse(readFileSync(file,'utf8'));
    if(saved.version!==1||!Number.isFinite(Date.parse(saved.since))) throw Error('Unknown usage file');
    const kept=group=>Object.fromEntries(Object.entries(saved[group]??{}).filter(([key])=>Number.isSafeInteger(Number(key))).map(([key,value])=>[key,bucket(value)]));
    state={version:1,since:saved.since,total:bucket(saved.total),hours:kept('hours'),days:kept('days'),...(saved.earlier?{earlier:saved.earlier}:{}),robotsSince:saved.robotsSince};
    if(!Number.isFinite(Date.parse(state.robotsSince))) {
      // Pages counted until now cannot be told apart any more: they are set aside, and the file as it was is kept.
      try {copyFileSync(file,file+'.before-robots',constants.COPYFILE_EXCL);} catch(error) {if(error.code!=='EEXIST') {broken=true;warn('Usage totals are not saved: '+error.message);}}
      for(const value of [state.total,...Object.values(state.hours),...Object.values(state.days)]) {
        // Taken from the total: a server of the previous version, put back for a while, keeps only that one whole.
        value.mixed=Math.max(0,value.requests-value.api-value.rpc-value.other-value.robots);value.pages=0;value.routes={};
      }
      state.robotsSince=new Date(now()).toISOString();dirty=true;
    }
  } catch(error) {
    // A damaged file is set aside, never overwritten.
    if(error.code!=='ENOENT') {warn('Usage totals could not be read and start again: '+error.message);try {renameSync(file,file+'.unreadable-'+now());} catch {broken=true;}}
    state=fresh();dirty=true;
  }

  function save() {
    if(!file||!dirty||broken) return;
    const limit=Math.floor(now()/HOUR)*HOUR-HOURS_KEPT*HOUR;
    for(const key of Object.keys(state.hours)) if(Number(key)<limit) delete state.hours[key];
    try {
      mkdirSync(dirname(file),{recursive:true,mode:0o700});
      const draft=file+'.next',handle=openSync(draft,'w',0o600);
      try {writeSync(handle,JSON.stringify(state));fsyncSync(handle);} finally {closeSync(handle);}
      renameSync(draft,file);dirty=false;
    } catch(error) {warn('Usage totals could not be saved: '+error.message);}
  }
  const timer=setInterval(save,saveEvery);timer.unref();

  const current=()=>{
    const time=now(),hour=Math.floor(time/HOUR)*HOUR,day=Math.floor(time/DAY)*DAY;
    state.hours[hour]??=blank();state.days[day]??=blank();dirty=true;
    return [state.total,state.hours[hour],state.days[day]];
  };
  const count=(bucket,list,name)=>{bucket[list][name]=(bucket[list][name]??0)+1;};

  return {
    /** One finished request. `service` marks our own applications, such as Ink Wrapped; `robot` is a name of robots.mjs. */
    request({kind,sepolia,endpoint,route,robot='',status=0,ms=0,service=false}) {
      if(kind==='pages'&&robot) kind='robots';
      for(const target of current()) {
        target.requests++;target[kind]++;
        if(sepolia) target.sepolia++;
        if(service&&kind!=='robots') target.service++;
        if(status===429) target.limited++;
        if(status>=500) target.failures++;
        if(kind!=='other') {const index=bounds.findIndex(bound=>ms<=bound);target.times[index<0?bounds.length:index]++;}
        if(endpoint) count(target,'endpoints',endpoint);
        if(kind==='robots') count(target,'robotNames',robot);
        else if(route) count(target,'routes',route);
      }
      const second=Math.floor(now()/1000);
      const last=recent.get(second)??{requests:0,robots:0};last.requests++;if(kind==='robots')last.robots++;recent.set(second,last);
      for(const key of recent.keys()) {if(key>second-60) break;recent.delete(key);}
    },
    calls(names) {for(const target of current()) for(const name of names) {target.calls++;count(target,'methods',methods.has(name)?name:'other');}},
    connected() {live++;for(const target of current()) target.connections++;let open=true;return()=>{if(open){open=false;live--;}};},
    save,
    stop() {clearInterval(timer);save();},
    report(name) {
      const range=usageRanges[name];if(!range) return null;
      const time=now(),last=Math.floor(time/range.step)*range.step,source=range.step===HOUR?state.hours:state.days;
      // Nothing is drawn for the time before the first count: it is unknown, not zero.
      const first=Math.floor(Date.parse(state.since)/range.step)*range.step;
      const points=[],sum=blank();
      for(let at=last-(range.points-1)*range.step;at<=last;at+=range.step) {
        if(at<first) continue;
        const value=source[at]??blank();add(sum,value);
        points.push({at:new Date(at).toISOString(),...Object.fromEntries(numbers.map(key=>[key,value[key]]))});
      }
      // "other" gathers what has no name of its own: it closes the list, whatever its size.
      const top=list=>{
        const {other,...named}=sum[list];
        return [...Object.entries(named).sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,other?7:8),...(other?[['other',other]]:[])].map(([name,requests])=>({name,requests}));
      };
      const second=Math.floor(time/1000),lastMinute=what=>[...recent].reduce((all,[key,value])=>key>second-60?all+value[what]:all,0);
      return {
        range:name,step:range.step===HOUR?'hour':'day',since:state.since,robotsSince:state.robotsSince,generatedAt:new Date(time).toISOString(),
        live:{requestsLastMinute:lastMinute('requests'),robotsLastMinute:lastMinute('robots'),connections:live},
        allTime:{...Object.fromEntries(numbers.map(key=>[key,state.total[key]]))},
        ...(state.earlier?{earlier:state.earlier}:{}),
        period:{...Object.fromEntries(numbers.map(key=>[key,sum[key]])),responseMs:{half:responseTime(sum.times,.5),most:responseTime(sum.times,.95)}},
        points,top:{methods:top('methods'),endpoints:top('endpoints'),routes:top('routes'),robots:top('robotNames')},
      };
    },
  };
}
