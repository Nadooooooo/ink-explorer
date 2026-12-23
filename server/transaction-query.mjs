import { getCreateAddress } from "ethers";
import { transferStandard, transferTopics } from "./node/event-logs.mjs";
import { activityFilters, validateActivity, activityQuery } from "../src/activity-data.ts";

const address = value => (typeof value === "string" ? value : value?.hash || "").toLowerCase();
const cursorKeys = new Set(["block_number","transaction_index","internal_transaction_index","token_transfer_batch_index","token_transfer_index","items_count"]);
const eventCursorKeys=["block_number","transaction_index","internal_transaction_index","token_transfer_batch_index","token_transfer_index"];
const rootTypes="COIN_TRANSFER,CONTRACT_INTERACTION,CONTRACT_CREATION";
function parentStatus(status) {
  if(status === 'success' || status === 'ok')return 'ok';
  if(status === 'pending')return 'pending';
  if(typeof status !== 'string' || !status.trim() || status === 'awaiting_internal_transactions')return null;
  // Blockscout AdvancedFilterView uses TransactionView.format_status:
  // {:error, reason} becomes the reason string, e.g. "execution reverted".
  // Only the reserved successful/pending/indexing states above are non-errors.
  return 'error';
}
export function parentMatches(row,filters,status,{methodFiltered=false}={}) {
  const from=filters.from_address_hashes_to_include, to=filters.to_address_hashes_to_include;
  const fromMatches=!from || address(row.from)===from.toLowerCase(), toMatches=!to || address(row.to || row.created_contract)===to.toLowerCase();
  if (from && to && filters.address_relation === "or" ? !fromMatches && !toMatches : !fromMatches || !toMatches) return false;
  if (filters.methods) {
    const input=row.raw_input ?? row.input;
    const encoded=typeof input === "string" ? input : typeof row.method === "string" && /^0x[\da-f]+$/i.test(row.method) ? row.method : null;
    // Root calls have already been selected by this exact selector upstream.
    // Their display method may be decoded ("approve") without raw calldata.
    // Token events need independent parent verification, as their method
    // filter is deliberately removed before the upstream request.
    if(encoded !== null ? !encoded.toLowerCase().startsWith(filters.methods.toLowerCase()) : !methodFiltered)return false;
  }
  const timestamp=Date.parse(row.timestamp);
  if (filters.age_from && (!Number.isFinite(timestamp) || timestamp < Date.parse(filters.age_from))) return false;
  if (filters.age_to && (!Number.isFinite(timestamp) || timestamp > Date.parse(filters.age_to))) return false;
  const state=parentStatus(row.status);
  const failed=state === "error";
  const success=state === "ok";
  if (status === "failed" && !failed || status === "success" && !success) return false;
  return true;
}
export function normalizeParent(row) {
  return {...row,status:parentStatus(row.status),
    // A record without a type has an empty list, never an empty name.
    transaction_types:(row.transaction_types || [row.type]).filter(type=>typeof type === "string" && type),fee:typeof row.fee === "object" ? row.fee : row.fee != null ? {value:String(row.fee),type:"actual"} : null};
}
export function decodeTransactionCursor(value) {
  if (!value) return {next:{},last:null};
  if (value.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid cursor");
  let parsed;try {parsed=JSON.parse(Buffer.from(value,"base64url").toString());}catch {throw new Error("Invalid cursor");}
  if (!parsed || !parsed.next || typeof parsed.next!=="object" || Array.isArray(parsed.next)) throw new Error("Invalid cursor");
  for(const [key,value] of Object.entries(parsed.next)) if(!cursorKeys.has(key) || value!=null && !/^\d{1,18}$/.test(String(value))) throw new Error("Invalid cursor");
  if(parsed.last!=null && !/^0x[\da-f]{64}$/i.test(parsed.last))throw new Error("Invalid cursor");
  if(parsed.source!=null && (parsed.source!=='node' || !['block_number','transaction_index'].every(key=>/^\d{1,15}$/.test(String(parsed.next[key])))))throw new Error("Invalid cursor");
  return parsed;
}
export function eventCursorAfter(row) {
  const next=Object.fromEntries(eventCursorKeys.map(key=>[key,row[key]??null]));
  if(next.block_number==null || next.transaction_index==null || next.token_transfer_index==null)return null;
  if(Object.values(next).some(value=>value!=null && !/^\d{1,18}$/.test(String(value))))return null;
  return next;
}
const encode=value=>({cursor:Buffer.from(JSON.stringify(value)).toString("base64url")});
// An empty page that still has a cursor says how far back it looked, so the reader
// knows where a rare search stands. A node cursor at the top of a block means that
// block has not been read yet.
const reach=(items,next)=>{
  if(items.length||!next||!/^\d{1,15}$/.test(String(next.block_number)))return {};
  return {searched_to_block:Number(next.block_number)+(Number(next.transaction_index)>=999999?1:0)};
};
// `node` reads one transaction of the local chain and `walk` its blocks. Both
// are optional: without them the index alone serves the same question.
// The index's own meaning of each type: a native transfer moves value, a call
// reaches an address with code, and a creation has no recipient.
function matchesType(row,type,hasCode) {
  const to=address(row.to);
  if(type === "CONTRACT_CREATION")return !to;
  if(type === "COIN_TRANSFER")return /^[1-9]\d*$/.test(row.value);
  return type === "CONTRACT_INTERACTION" && Boolean(to) && (row.to.is_contract ?? hasCode(to));
}
// `chain` answers the whole question from block bodies and receipts, for when the
// index is closed: every filter of this search is a fact of the chain.
export async function queryTransactions(params,{get,node,walk,chain,hasCode=()=>true,softDeadline=Infinity}) {
  const filters=activityFilters(params),status=params.get("status") || "";
  const allowed=new Set([...Object.keys(filters),"cursor","status"]);
  for(const key of params.keys())if(!allowed.has(key))throw new Error("Unsupported transaction parameter");
  const invalid=validateActivity(filters);if(invalid)throw new Error(invalid);
  if(status && !["success","failed"].includes(status))throw new Error("Invalid status");
  // Native amounts and token amounts have different semantics; this endpoint
  // exposes parent from/to/method/time, not event-value filtering.
  if(filters.amount_from || filters.amount_to || filters.token_contract_address_hashes_to_include)throw new Error("Use token transfers for token and amount filters");
  const cursor=decodeTransactionCursor(params.get("cursor"));
  const tokenMode=filters.transaction_types?.startsWith("ERC-");
  // Token types represent emitted transfer events. Reverted parent calls have
  // no persisted transfer logs, so advancing an event cursor cannot match one.
  if(tokenMode && status==="failed")return {items:[],next_page_params:null};
  // Blocks are a direct address for a result and for a date, also within one
  // type or method. The index answers faster for one account. A cursor of the
  // walk stays with the walk, and an index cursor with the index.
  const narrowed=Boolean(filters.transaction_types || filters.methods);
  const account=Boolean(filters.from_address_hashes_to_include || filters.to_address_hashes_to_include);
  if(chain) {
    const place=['block_number','transaction_index'].map(key=>cursor.next[key]);
    if(Object.keys(cursor.next).length && !place.every(value=>/^\d{1,15}$/.test(String(value))))throw new Error("Invalid cursor");
    const body={from_address_hashes_to_include:filters.from_address_hashes_to_include,to_address_hashes_to_include:filters.to_address_hashes_to_include,address_relation:filters.address_relation,methods:filters.methods};
    // A creation names no recipient: its contract's address follows from the sender and its nonce.
    const wanted=tx=>({from:tx.from,to:tx.to ? {hash:tx.to} : null,created_contract:tx.to || tx.nonce==null || !body.to_address_hashes_to_include ? null : {hash:getCreateAddress({from:tx.from,nonce:BigInt(tx.nonce)})},input:tx.input,value:BigInt(tx.value).toString()});
    const typed=filters.transaction_types && !tokenMode;
    const result=await chain({before:Object.keys(cursor.next).length ? {block_number:Number(place[0]),transaction_index:Number(place[1])} : null,from:filters.age_from,to:filters.age_to,softDeadline,
      test:account || filters.methods || typed ? async tx=>{const row=wanted(tx);return parentMatches(row,body,"") && (!typed || await matchesType(row,filters.transaction_types,hasCode));} : undefined,
      settle:status || tokenMode ? receipt=>(!status || receipt.status===(status==='failed' ? '0x0' : '0x1')) && (!tokenMode || receipt.logs.some(log=>transferStandard(log)===filters.transaction_types)) : undefined,
      topics:tokenMode ? transferTopics([filters.transaction_types]) : undefined});
    const items=result.items.map(row=>{const {raw_input,...listed}=normalizeParent(row);return listed;});
    return {items,next_page_params:result.next?encode({next:result.next,last:items.at(-1)?.hash??cursor.last??null,source:'node'}):null,...reach(items,result.next),source:'node'};
  }
  const accept=narrowed ? async row=>(!filters.transaction_types || await matchesType(row,filters.transaction_types,hasCode)) && parentMatches(row,{methods:filters.methods},"") : undefined;
  if(walk && !tokenMode && !account && (status==="failed" || filters.age_to || filters.age_from && !narrowed) && (cursor.source==='node' || !Object.keys(cursor.next).length)) {
    const before=cursor.source?{block_number:Number(cursor.next.block_number),transaction_index:Number(cursor.next.transaction_index)}:null;
    const result=await walk({status,before,from:filters.age_from,to:filters.age_to,accept,softDeadline:Number.isFinite(softDeadline) ? softDeadline : 0}).catch(error=>{if(/timed out|busy/.test(error.message))throw error;return null;});
    if(result){const found=result.items.map(normalizeParent).filter(row=>parentMatches(row,filters,status,{methodFiltered:narrowed}));return {items:found,next_page_params:result.next?encode({next:result.next,last:null,source:'node'}):null,...reach(found,result.next),source:result.source};}
  }
  // The index reads a position only when every part of it is named.
  if(cursor.source==='node')cursor.next=Object.fromEntries(eventCursorKeys.map(key=>[key,cursor.next[key]??null]));
  const upstreamFilters={...filters,transaction_types:filters.transaction_types || rootTypes};
  if(tokenMode)for(const key of ["from_address_hashes_to_include","to_address_hashes_to_include","address_relation","methods"])delete upstreamFilters[key];
  const seen=new Set(cursor.last ? [cursor.last.toLowerCase()] : []),items=[];
  let next=cursor.next,last=cursor.last,parentReads=0;
  const finish=()=>({items,next_page_params:next ? encode({next,last}) : null,...reach(items,next)});
  // A bounded scan preserves a resumable cursor even for sparse filters.
  // An empty page sends the reader on for nothing, so the scan goes further then.
  for(let page=0;page<(items.length ? 3 : 8) && (page<3 || Date.now()<softDeadline);page++) {
    const data=await get(`/advanced-filters?${activityQuery(upstreamFilters,next)}`);
    if(!Array.isArray(data?.items))throw new Error("Invalid transaction source response");
    const candidates=data.items.flatMap((row,sourceIndex)=>{
      if(!row || typeof row!=='object' || Array.isArray(row))throw new Error('Invalid transaction source response');
      if(!tokenMode && (row.internal_transaction_index!=null || row.token_transfer_index!=null || row.token_transfer_batch_index!=null))return [];
      if(!/^0x[\da-f]{64}$/i.test(row.hash) || seen.has(row.hash.toLowerCase()))return [];
      seen.add(row.hash.toLowerCase());return [{row,sourceIndex}];
    });
    // Resolve independent parents in small batches. Preserve the source order
    // (and therefore its pagination boundary), regardless of response timing.
    // Wait for the entire batch before advancing or reporting a source failure.
    const local=new Map();
    if(tokenMode && node) {
      const rows=candidates.slice(0,25-parentReads);
      for(let offset=0;offset<rows.length;offset+=8)await Promise.all(rows.slice(offset,offset+8).map(async({row})=>{
        const answer=await node(row).catch(()=>null);
        if(answer?.hash?.toLowerCase()!==row.hash.toLowerCase())return;
        // The node gives no type names: this transaction carries the event that led here.
        const kind=answer.created_contract ? "contract_creation" : answer.raw_input==="0x" ? "coin_transfer" : "contract_call";
        local.set(row.hash.toLowerCase(),{...answer,transaction_types:answer.transaction_types?.length ? answer.transaction_types : [kind,"token_transfer"]});
      }));
    }
    const batchSize=tokenMode ? 2 : candidates.length || 1;
    for(let offset=0;offset<candidates.length;) {
      const batch=candidates.slice(offset,offset+Math.min(batchSize,tokenMode ? Math.max(1,25-parentReads) : batchSize));
      offset+=batch.length;
      const results=await Promise.allSettled(batch.map(async ({row})=>{
        const source=tokenMode ? local.get(row.hash.toLowerCase()) ?? await get(`/transactions/${row.hash}`) : row;
        if(!source || typeof source!=='object' || Array.isArray(source) || typeof source.hash!=='string' || source.hash.toLowerCase()!==row.hash.toLowerCase())throw new Error('Invalid transaction source response');
        return normalizeParent(source);
      }));
      const failure=results.find(result=>result.status==='rejected');if(failure)throw failure.reason;
      for(const result of results) {
        const parent=result.value;
        if(parentMatches(parent,filters,status,{methodFiltered:!tokenMode})) {
          const {raw_input,...listed}=parent;items.push(local.has(parent.hash.toLowerCase())?listed:parent);
        }
        last=parent.hash;
        if(tokenMode)parentReads++;
      }
      if(tokenMode && parentReads>=25) {
        const boundary=batch.at(-1);
        if(boundary.sourceIndex<data.items.length-1) {
          const resume=eventCursorAfter(boundary.row);
          if(resume){next=resume;return finish();}
        } else {next=data.next_page_params;return finish();}
      }
    }
    next=data.next_page_params;
    if(!next || items.length>=25)break;
  }
  return finish();
}
