import test from 'node:test';
import assert from 'node:assert/strict';
import {Interface,zeroPadValue} from 'ethers';
import {createApprovals} from '../server/approvals.mjs';

const abi=new Interface(['function approve(address,uint256)','function setApprovalForAll(address,bool)','function transfer(address,uint256)']);
const owner='0x'+'a'.repeat(40),stranger='0x'+'b'.repeat(40),spender='0x'+'c'.repeat(40),coin='0x'+'1'.repeat(40),art='0x'+'2'.repeat(40);
const id=digit=>'0x'+String(digit).repeat(64),head='0x64';
const inputs={[id(1)]:{to:coin,input:abi.encodeFunctionData('approve',[spender,5n])},[id(2)]:{to:coin,input:abi.encodeFunctionData('approve',[spender,9n])},
  [id(3)]:{to:art,input:abi.encodeFunctionData('approve',[spender,77n])},[id(4)]:{to:art,input:abi.encodeFunctionData('setApprovalForAll',[spender,true])},
  [id(5)]:{to:coin,input:abi.encodeFunctionData('approve',[stranger,1n])},[id(6)]:{to:coin,input:abi.encodeFunctionData('approve',[stranger,2n])}};
const record=(digit,block,more={})=>({hash:id(digit),status:'success',from:{hash:owner},block_number:block,transaction_index:1,internal_transaction_index:null,...more});
function service({pages,busy=true,fail}) {
  const asked=[];
  const fetcher=async(url,options={})=>{
    const address=String(url);
    if(address.startsWith('http://node')) {
      const {method,params}=JSON.parse(options.body);
      const result=method==='eth_chainId'?'0xdef1':method==='eth_syncing'?false:method==='eth_getBlockByNumber'?{number:head,hash:id(9),timestamp:'0x'+Math.floor(Date.now()/1000).toString(16)}
        :method==='eth_getTransactionByHash'?{hash:params[0],...inputs[params[0]]}:method==='eth_call'?zeroPadValue(params[0].to===art?'0x01':'0x00',32):null;
      return {ok:true,json:async()=>({result})};
    }
    asked.push(new URL(address));
    if(address.startsWith('http://logs'))return busy?{ok:false,status:429,headers:new Headers({'x-ratelimit-reset':'1800000'})}:{ok:true,status:200,json:async()=>({status:'0',message:'No logs found',result:[]})};
    if(fail)return {ok:false,status:500};
    const page=pages[+(new URL(address).searchParams.get('page')||0)];
    return {ok:true,status:200,json:async()=>page};
  };
  const approvals=createApprovals({chainId:57073,localUrl:'http://node',publicUrl:'http://node',logsUrl:'http://logs/api',filtersUrl:'http://index/advanced-filters',send:()=>{},fetcher});
  return {approvals,asked};
}

test('a limited event index falls back to the approvals the owner sent, and says so',async()=>{
  const {approvals,asked}=service({pages:[
    {items:[record(2,40),record(3,30),record(5,20,{status:'failed'}),record(6,20,{from:{hash:stranger}})],next_page_params:{page:1}},
    {items:[record(1,10),record(4,12),record(5,5,{internal_transaction_index:3})],next_page_params:null}]});
  const value=await approvals.events(owner,new URLSearchParams());
  assert.equal(value.partial,true);assert.equal(value.complete,false);assert.equal(value.next,null);assert.equal(value.source,'owner-transactions');assert(value.retryAfter>1700);
  assert.deepEqual(value.items.map(item=>[item.kind,item.token,item.tokenId,item.block]).sort(),[['erc20',coin,undefined,40],['erc721',art,'77',30],['operator',art,undefined,12]]);
  const filters=asked.filter(url=>url.host==='index');
  assert.equal(filters.length,2);assert.equal(filters[0].searchParams.get('from_address_hashes_to_include'),owner);assert.equal(filters[0].searchParams.get('methods'),'0x095ea7b3,0x39509351,0xa22cb465');
});
test('without a limit the event history stays the source',async()=>{
  const {approvals,asked}=service({busy:false});
  const value=await approvals.events(owner,new URLSearchParams());
  assert.equal(value.complete,true);assert.equal(value.partial,undefined);assert.equal(value.source,'index-events');assert(asked.every(url=>url.host==='logs'));
});
test('a failed fallback reports the wait, never an empty history',async()=>{
  const {approvals}=service({fail:true});
  await assert.rejects(approvals.events(owner,new URLSearchParams()),error=>error.message==='approvalIndexBusy'&&error.retryAfter>1700);
  const broken=service({pages:[{message:'Invalid'}]}).approvals;
  await assert.rejects(broken.events(owner,new URLSearchParams()),/approvalIndexBusy/);
});
test('later parts of a history never mix with the fallback',async()=>{
  const {approvals,asked}=service({pages:[{items:[],next_page_params:null}]});
  await assert.rejects(approvals.events(owner,new URLSearchParams('from=10&to=90&snapshot=100')),/approvalIndexBusy/);
  assert(asked.every(url=>url.host==='logs'));
});
