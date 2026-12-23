import {recordRoute,recordSourceMaxAge,validRecordData,validRecordIndexing,recordOverview} from '../src/record-arrival.ts';
import {message} from '../src/i18n.ts';

export const RECORD_DOCUMENT_TIMEOUT=2500;
export const PROFILE_DOCUMENT_TIMEOUT=4000;
const MAX_BYTES=512*1024;
export const escapeRecordHtml=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const serializeRecord=value=>JSON.stringify(value).replace(/[<>&\u2028\u2029]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
async function readBounded(response,signal){
  if(Number(response.headers.get('content-length'))>MAX_BYTES)throw new Error('Record too large');
  const reader=response.body?.getReader();if(!reader)throw new Error('No record body');
  const chunks=[];let length=0;
  const abort=()=>void reader.cancel().catch(()=>{});signal.addEventListener('abort',abort,{once:true});
  try{for(;;){signal.throwIfAborted();const {done,value}=await reader.read();signal.throwIfAborted();if(done)break;length+=value.byteLength;if(length>MAX_BYTES)throw new Error('Record too large');chunks.push(value);}
    const bytes=new Uint8Array(length);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}return JSON.parse(new TextDecoder().decode(bytes));
  }finally{signal.removeEventListener('abort',abort);await reader.cancel().catch(()=>{});}
}
export async function loadRecordArrival(route,env,{fetcher=fetch,timeout}={}){
  const record=recordRoute(route.pathname);if(!record)return null;
  const basePath=route.basePath||'',chainId=basePath?763373:57073;
  const result={schema:1,...record,chainId,issuedAt:Date.now(),phase:'unavailable'};
  if(!env.API_ORIGIN||!env.ORIGIN_TOKEN)return result;
  const deadline=timeout??(['address','token'].includes(record.kind)?PROFILE_DOCUMENT_TIMEOUT:RECORD_DOCUMENT_TIMEOUT);
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),deadline);
  try{
    const endpoint={block:'blocks',transaction:'transactions',address:'addresses',token:'tokens'}[record.kind];
    const accept=record.kind==='block'?'application/vnd.ink.indexing+json, application/json':record.kind==='transaction'?'application/vnd.ink.transaction-indexing+json, application/json':'application/json';
    // Workers supports manual/follow only. Never follow an authenticated
    // origin redirect; the status allowlist below rejects every 3xx response.
    const response=await fetcher(env.API_ORIGIN+basePath+'/api/explorer/'+endpoint+'/'+record.id,{headers:{'x-ink-origin-token':env.ORIGIN_TOKEN,accept},redirect:'manual',signal:controller.signal});
    if(![200,202,404,503].includes(response.status)){await response.body?.cancel();return result;}
    const value=await readBounded(response,controller.signal);
    // The API speaks for the chain here: this record does not exist.
    if(response.status===404&&value?.error==='Not found')return {...result,phase:'missing'};
    // Only the index knows this record and it is closed, for an unknown time. A full queue passes by itself.
    if(response.status===503&&value?.error==='indexUnavailable'&&value.reason!=='busy')return {...result,closed:true};
    if(response.status===202&&validRecordIndexing(record.kind,record.id,chainId,value))return {...result,issuedAt:Date.now(),phase:'indexing',data:value};
    if(response.status!==200||response.headers.get('x-ink-data-status')!=='fresh'||!validRecordData(record.kind,record.id,value,chainId))return result;
    const sourceAt=response.headers.get('x-ink-data-fetched-at');
    if(!sourceAt||!Number.isFinite(Date.parse(sourceAt))||Date.parse(sourceAt)>Date.now()+1000||Date.now()-Date.parse(sourceAt)>=recordSourceMaxAge(record.kind))return result;
    return {...result,issuedAt:Date.now(),sourceAt,phase:'ready',data:value};
  }catch{return result;}finally{clearTimeout(timer);controller.abort();}
}
/**
 * What the document answers. A record that was read, or whose page says that its only source is
 * closed, is a complete page: 200. A read that failed or ran late says so for a moment (503 with
 * Retry-After), which keeps the page in search engines. A record that does not exist is a 404.
 * Lasting closures must not be a 503: search engines drop a page that answers it for days.
 */
export function recordDocumentStatus(arrival){
  if(arrival.phase==='missing')return {status:404,headers:{}};
  if(arrival.phase==='unavailable'&&!arrival.closed)return {status:503,headers:{'retry-after':'3'}};
  return {status:200,headers:{}};
}
export function renderRecordArrival(arrival,language,basePath=''){
  const t=key=>message(language,key),model=recordOverview(arrival,language,t,basePath),e=escapeRecordHtml;
  const header=`<section class="detail-header record-arrival-header">${model.eyebrow?`<span>${e(model.eyebrow)}</span>`:''}<div><h1${model.mono?' class="mono"':''}>${e(model.title)}</h1></div>${model.identifier?`<p class="mono"><bdi dir="ltr">${e(model.identifier)}</bdi></p>`:''}</section>`;
  const rows=model.rows.map(row=>`<div class="definition wide"><dt>${e(row.label)}</dt><dd${row.identifier?' class="mono"':''}>${row.href?`<a class="text-link" href="${e(row.href)}">`:''}<bdi${row.identifier?' dir="ltr"':''}>${e(row.value)}</bdi>${row.href?'</a>':''}</dd></div>`).join('');
  // Without a record in time, the page is about to read it again on its own: show the reading state it
  // will show next (same markup), rather than call a merely slow source unavailable. Robots still get 503 + Retry-After.
  const settled=arrival.phase==='missing'?t('recordNotFoundOn').replace('{network}',arrival.chainId===763373?'Ink Sepolia':'Ink Mainnet'):arrival.closed?t('indexUnavailable'):'';
  const label=settled||(arrival.phase==='indexing'?t(arrival.kind==='block'?'blockIndexingTitle':'Transaction indexing in progress'):t('readingChain'));
  return `<div class="record-arrival" data-record-kind="${arrival.kind}" data-record-phase="${arrival.phase}">${header}${rows?`<dl class="definitions standalone">${rows}</dl>${model.sourceAt?`<p class="record-observation">${e(t('Observation'))} · ${e(model.sourceAt)}</p>`:''}`:arrival.phase==='unavailable'&&!settled?`<div class="loading" role="status"><i></i><span>${e(label)}</span></div>`:`<p class="record-arrival-status" role="status">${e(label)}</p>`}</div>`;
}
export function fillRecordShell(snapshot,arrival,language,basePath=''){
  const marker='<main id="main-content" tabindex="-1" data-record-shell=""></main>';
  if(typeof snapshot?.html!=='string'||!snapshot.html.includes(marker)||snapshot.kind!==arrival.kind||snapshot.language!==language||snapshot.network!==(basePath?'sepolia':'mainnet')||!Array.isArray(snapshot.styles))return null;
  return {html:snapshot.html.replace(marker,()=>`<main id="main-content" tabindex="-1" data-initial-record="${arrival.kind}">${renderRecordArrival(arrival,language,basePath)}</main>`),styles:snapshot.styles};
}
