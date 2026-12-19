import {createElement,lazy,useState,type ComponentType} from "react";
import {parseExplorerPath,usesExplorerTools} from "./page-seo";
import {readTransactionFilters,transactionFilterCount} from "./transaction-filters";
import {basePath} from "./network";
import {PageBoundary} from "./PageBoundary";

/*
 * Pages and tabs whose code ships as separate files.
 *
 * Once React has shown a Suspense fallback it keeps it for at least 300 ms, even
 * when the file is already in the cache: the page went from its skeleton to a
 * spinner and back. The file of the page being opened is therefore loaded before
 * the page is shown, and a page whose file is here renders without a fallback.
 */
const files={
  approvals:()=>import("./Approvals"),
  contract:()=>import("./ContractInteraction"),
  filtered:()=>import("./FilteredActivity"),
  filters:()=>import("./TransactionFilters"),
  docs:()=>import("./ApiDocs"),
  usage:()=>import("./Usage"),
  ledgers:()=>import("./LedgerPages"),
  transfers:()=>import("./TokenTransfers"),
  tools:()=>import("./ExplorerPages"),
} as const;
type File=keyof typeof files;
type Exports<F extends File>=Awaited<ReturnType<(typeof files)[F]>>;

const ready=new Map<File,unknown>();
const loading=new Map<File,Promise<unknown>>();
function load<F extends File>(file:F):Promise<Exports<F>> {
  let request=loading.get(file);
  if(!request){
    request=files[file]().then(module=>{ready.set(file,module);return module;},error=>{loading.delete(file);throw error;});
    loading.set(file,request);
  }
  return request as Promise<Exports<F>>;
}

/**
 * The exported component, shown at once when its file is here and through Suspense otherwise.
 * `contained` is off where the caller has its own failure state.
 */
export function pageFrom<F extends File,K extends keyof Exports<F>>(file:F,name:K,contained=true):Exports<F>[K] {
  const Later=lazy(()=>load(file).then(module=>({default:module[name] as ComponentType<any>})));
  const Page=(props:object)=>{
    // Chosen once: a page must not restart when its file arrives for another one.
    const [Body]=useState<ComponentType<any>>(()=>(ready.get(file) as Exports<F>|undefined)?.[name] as ComponentType<any>|undefined ?? Later);
    const body=createElement(Body,props);
    return contained ? createElement(PageBoundary,null,body) : body;
  };
  return Page as unknown as Exports<F>[K];
}

function filesOf(address:URL):File[] {
  const view=parseExplorerPath(address.pathname.slice(basePath.length)||"/",basePath);
  const tab=address.searchParams.get("tab")||"";
  switch(view?.name){
    case undefined: return [];
    case "internal-txs": case "accounts": case "deposits": case "withdrawals": return ["ledgers"];
    case "token-transfers": return ["transfers"];
    case "transactions": return transactionFilterCount(readTransactionFilters(address.search)) ? ["filters","filtered"] : ["filters"];
    case "approvals": return ["approvals"];
    case "developers": return ["docs"];
    case "usage": return ["usage"];
    case "transaction": return ["userops","user_ops","flows","asset_flows"].includes(tab) ? ["tools"] : [];
    case "address":
      if(tab==="approvals")return ["approvals"];
      if(["read","write"].includes(tab))return ["contract"];
      return ["history","account_history","coin_balance_history","userops","user_ops"].includes(tab) ? ["tools"] : [];
    case "token": return ["read","write"].includes(tab) ? ["contract"] : [];
    case "stats": case "apps": return [];
    default: return usesExplorerTools(view!.name) ? ["tools"] : [];
  }
}

/**
 * Loads what the page needs. Nothing to wait for: undefined. Never rejects: "failed"
 * tells that a file could not be read, "late" that it is still on its way.
 */
export function preparePage(path:string,limit:number):Promise<"ready"|"late"|"failed">|undefined {
  let wanted:File[];
  try{wanted=filesOf(new URL(path,location.href)).filter(file=>!ready.has(file));}catch{return undefined;}
  if(!wanted.length)return undefined;
  return new Promise(resolve=>{
    const timer=window.setTimeout(()=>resolve("late"),limit);
    void Promise.allSettled(wanted.map(load)).then(results=>{clearTimeout(timer);resolve(results.some(result=>result.status==="rejected")?"failed":"ready");});
  });
}

/** Files behind the tabs of an open record, fetched while the page is idle. */
export function prepareTabs(view:string):(()=>void)|undefined {
  const wanted:File[]=view==="address" ? ["tools","approvals"] : view==="transaction" ? ["tools"] : [];
  if(!wanted.length || (navigator as {connection?:{saveData?:boolean}}).connection?.saveData)return undefined;
  const start=()=>{for(const file of wanted)load(file).catch(()=>{});};
  if(typeof requestIdleCallback!=="function"){const timer=window.setTimeout(start,2500);return()=>clearTimeout(timer);}
  const request=requestIdleCallback(start,{timeout:6000});
  return()=>cancelIdleCallback(request);
}

/** Pointing at, touching or focusing an internal link starts loading the page behind it. */
export function prepareOnIntent():()=>void {
  const prepare=(event:Event)=>{
    const link=event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a.explorer-link[href]") : null;
    if(link && link.origin===location.origin)void preparePage(link.href,0);
  };
  const events=["pointerover","pointerdown","focusin"] as const;
  for(const name of events)document.addEventListener(name,prepare,{passive:true});
  return()=>{for(const name of events)document.removeEventListener(name,prepare);};
}
