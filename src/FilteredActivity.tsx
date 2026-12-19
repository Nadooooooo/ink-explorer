import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Download, Info } from 'lucide-react';
import { API, network } from './network';
import { requestJson, FILTER_TIMEOUT } from './api-request';
import { message, formatMessage, type Locale } from './i18n';
import { activityQuery, validateActivity, downloadCsv, activityCsvHeaders, activityCsvRows, transactionActivityCsvRows, type ActivityFilters } from './activity-data';
import './activity.css';
import { LedgerViewport, LedgerPager } from './LedgerViewport';
import LedgerSkeleton from './LedgerSkeleton';
import ErrorState from './ErrorState';
import {readUntilAnswered} from './recovery.ts';

type Row=Record<string,any>;
const AUTOMATIC_STRETCHES=4;
export default function FilteredActivity({locale,renderRow,columns,filters,status='',parents=true}:{locale:Locale;renderRow:(item:Row)=>ReactNode;columns?:ReactNode;filters:ActivityFilters;status?:string;parents?:boolean}) {
  const t=(key:string)=>message(locale,key);
  const [cursor,setCursor]=useState<Row>({});
  const [cursorHistory,setCursorHistory]=useState<Row[]>([]);
  const [data,setData]=useState<Row>();
  const [busy,setBusy]=useState(true), [error,setError]=useState(''), [retry,setRetry]=useState(0);
  const query=activityQuery(filters,cursor)+(parents && status ? `&status=${encodeURIComponent(status)}` : '');
  // A rare result leaves whole stretches of the chain empty. The page walks on
  // through a few of them by itself before it asks the reader to continue.
  // `reached` is the oldest block an automatic stretch has searched, shown while the walk goes on.
  const searchKey=activityQuery(filters,{})+status,walked=useRef<{key:string;count:number;reached?:number}>({key:searchKey,count:0});
  if(walked.current.key!==searchKey)walked.current={key:searchKey,count:0};
  const impossibleTokenStatus=parents&&status==='failed'&&/^ERC-(20|721|1155)$/.test(filters.transaction_types||'');
  useEffect(()=>{
    const controller=new AbortController();
    setBusy(true);setError('');setData(undefined);
    const invalid=validateActivity(filters);
    if(invalid){setBusy(false);setError(invalid);return;}
    if(impossibleTokenStatus){setData({items:[],next_page_params:null});setBusy(false);return;}
    let continued=false;
    // A search that ran out of time is a heavy one: only the reader starts it again.
    readUntilAnswered(()=>requestJson(`${API}/${parents ? "v1/transactions" : "explorer/advanced-filters"}?${query}`,{signal:controller.signal},FILTER_TIMEOUT)
      .catch(e=>{throw e?.message==='requestTimeout'?Object.assign(e,{passing:false}):e;}),controller.signal,e=>{setBusy(false);setError(e.message);})
      .then(value=>{if(!Array.isArray(value?.items))throw new Error(t('invalidApiResponse'));return value;})
      .then(value=>{
        if(controller.signal.aborted)return;
        if(!value.items.length&&value.next_page_params&&walked.current.count<AUTOMATIC_STRETCHES){
          walked.current.count++;continued=true;
          if(Number.isSafeInteger(value.searched_to_block)&&value.searched_to_block>0)walked.current.reached=value.searched_to_block;
          setCursor(value.next_page_params);return;
        }
        setError('');setData(value);
      })
      .catch(e=>{if(!controller.signal.aborted)setError(e.message);})
      .finally(()=>{if(!controller.signal.aborted&&!continued)setBusy(false);});
    return ()=>controller.abort();
  },[query,retry,impossibleTokenStatus]);
  const move=(next:Row)=>{walked.current.count=0;walked.current.reached=undefined;setBusy(true);setData(undefined);setError('');setCursor(next);};
  const newest=()=>{if(busy||!cursorHistory.length)return;setCursorHistory([]);move({});};
  const previous=()=>{if(busy||!cursorHistory.length)return;const next=cursorHistory.at(-1)!;setCursorHistory(value=>value.slice(0,-1));move(next);};
  const older=()=>{if(busy||error||!data?.next_page_params)return;setCursorHistory(value=>[...value,cursor]);move(data.next_page_params);};
  const count=new Intl.NumberFormat(locale).format(data?.items?.length??0);
  const countLabel=busy?t('loadingRecords'):error?t('unavailable'):formatMessage(locale,'shown',{count});
  if(impossibleTokenStatus)return <section className="filtered-semantic-note" role="status"><span className="filtered-semantic-icon"><Info size={19} aria-hidden="true"/></span><p>{t('Failed transactions cannot emit token transfer events. Choose Contract interaction to find failed token calls.')}</p></section>;
  return <section className="filtered-activity">
    <div className="table-shell" aria-busy={busy}>
      <div className="table-toolbar">
        <span className="filtered-count"><span className="filtered-count-full">{countLabel}</span><span className="filtered-count-compact" aria-hidden="true">{busy?'…':error?'—':count}</span></span>
        <button type="button" className="filtered-export" aria-label={t('exportPage')} title={t('exportPage')} disabled={busy||!data?.items?.length||Boolean(error)} onClick={()=>downloadCsv(`ink-${network.chainId}-filtered-activity.csv`,activityCsvHeaders,parents ? transactionActivityCsvRows(data!.items) : activityCsvRows(data!.items))}><Download aria-hidden="true"/><span>CSV</span></button>
        <LedgerPager t={t} pending={busy} newest={!busy&&cursorHistory.length>0} previous={!busy&&cursorHistory.length>0} older={!busy&&!error&&Boolean(data?.next_page_params)} onNewest={newest} onPrevious={previous} onOlder={older}/>
      </div>
      {error && <ErrorState t={t} error={error} onRetry={()=>setRetry(value=>value+1)}/>}
      {/* A rare result can take a few stretches of ten seconds: say how far the search has gone. */}
      {busy && walked.current.reached!==undefined && <p className="filtered-walk" role="status">{formatMessage(locale,'Still searching: nothing found down to block {block} so far.',{block:new Intl.NumberFormat(locale).format(walked.current.reached)})}</p>}
      {busy && <LedgerSkeleton kind="transactions" label={t('loadingRecords')}/>}
      {!busy && <LedgerViewport kind="transactions" label={t('transactions')}>
      {!!data?.items?.length && columns}
      {data?.items?.map((item:Row)=><div key={[item.hash,item.transaction_index,item.internal_transaction_index,item.token_transfer_index,item.token_transfer_batch_index].join(':')}>{renderRow({...item,transaction_hash:item.hash})}</div>)}
      </LedgerViewport>}
      {!busy && !error && !data?.items?.length && <div className="empty">{!data?.next_page_params ? t('noRecords') : Number.isSafeInteger(data?.searched_to_block) && data.searched_to_block>0 ? formatMessage(locale,'Nothing found down to block {block}; continue to search older blocks.',{block:new Intl.NumberFormat(locale).format(data.searched_to_block)}) : t('No matching records on this page; continue to the next page.')}</div>}
      {(busy || cursorHistory.length>0 || Boolean(data?.next_page_params)) && <div className="pagination ledger-pagination-footer"><span>{formatMessage(locale,'Page {page}',{page:new Intl.NumberFormat(locale).format(cursorHistory.length+1)})}</span><LedgerPager t={t} bottom pending={busy} newest={!busy&&cursorHistory.length>0} previous={!busy&&cursorHistory.length>0} older={!busy&&!error&&Boolean(data?.next_page_params)} onNewest={newest} onPrevious={previous} onOlder={older}/></div>}
    </div>
  </section>;
}
