// Connecting a wallet, from the click to the account shown, with the answers real wallets give:
// another network, an unknown one, a refusal, an open request, a locked wallet, late events.
import assert from 'node:assert/strict';
import {chromium,firefox,webkit} from 'playwright-core';
import {walletCopy} from '../src/wallet-copy.ts';
const base=process.env.BASE_URL||'http://127.0.0.1:4188';
const engines=(process.env.ENGINES||'chromium,firefox,webkit').split(',');
const first='0x'+'1'.repeat(40),second='0x'+'2'.repeat(40);
const connectButton='.contract-wallet button.primary-action',account='.contract-wallet bdi',alert='.wallet-connection [role=alert]';

/** One wallet in the page. `plan` says how it behaves; everything it is asked is kept in `asked`. */
function installWallet({plan,first}) {
  const handlers={};
  const wallet=window.testWallet={...plan,asked:[],accounts:[first],emit:(event,...data)=>(handlers[event]??[]).slice().forEach(listener=>listener(...data)),listeners:()=>Object.values(handlers).flat().length};
  const fail=(code,message,data)=>Promise.reject(Object.assign(Error(message),{code,...(data?{data}:{})}));
  const moved=chain=>{
    if(wallet.lateSwitch) {setTimeout(()=>{wallet.chain=chain;wallet.emit('chainChanged','0x'+chain.toString(16));},500);return null;}
    wallet.chain=chain;
    // MetaMask answers first and announces the network afterwards, sometimes well after.
    for(const delay of [0,150,700]) setTimeout(()=>wallet.emit('chainChanged','0x'+chain.toString(16)),delay);
    return null;
  };
  const provider={
    isMetaMask:true,
    async request({method,params}) {
      wallet.asked.push({method,params});
      if(method==='eth_requestAccounts') {
        if(wallet.hold) await new Promise(resolve=>{wallet.approve=resolve;});
        if(wallet.connectError) return fail(...wallet.connectError);
        if(wallet.emptyError) throw null;
        setTimeout(()=>wallet.emit('accountsChanged',[...wallet.accounts]),300);
        return [...wallet.accounts];
      }
      if(method==='eth_accounts') return wallet.locked?[]:[...wallet.accounts];
      if(method==='eth_chainId') return '0x'+wallet.chain.toString(16);
      if(method==='wallet_switchEthereumChain') {
        if(wallet.switchError) return fail(...wallet.switchError);
        if(wallet.ignoreSwitch) return null;
        return moved(Number(params[0].chainId));
      }
      if(method==='wallet_addEthereumChain') {wallet.switchError=undefined;return null;}
      throw Error('Unexpected request: '+method);
    },
  };
  if(!plan.withoutEvents) Object.assign(provider,{on:(event,listener)=>{(handlers[event]??=[]).push(listener);},removeListener:(event,listener)=>{handlers[event]=(handlers[event]??[]).filter(item=>item!==listener);}});
  window.ethereum=provider;
}

let count=0;
for(const name of engines) {
  const engine={chromium,firefox,webkit}[name];
  const browser=await engine.launch({headless:true,...(engine===chromium?{executablePath:'/usr/bin/google-chrome',args:['--no-sandbox']}:{})});
  try {
    for(const [prefix,chain,locale,width] of [['',57073,'fr',390],['/testnet',763373,'en',1280]]) {
      const text=walletCopy[locale],errors=[];
      const scenario=async(label,plan,steps)=>{
        const context=await browser.newContext({viewport:{width,height:844}});
        if(name==='webkit') await context.addInitScript(()=>Object.defineProperty(Navigator.prototype,'onLine',{get:()=>true}));
        await context.addInitScript(installWallet,{plan:{chain,...plan},first});
        const page=await context.newPage();page.setDefaultTimeout(15000);
        page.on('pageerror',error=>errors.push(label+': '+error.message));
        await page.goto(`${base}${prefix}/approvals?lang=${locale}`,{waitUntil:'domcontentloaded'});
        await page.waitForSelector(connectButton+':not(:disabled)'); // Off in the first document, until the code of the page is there.
        const wallet={
          connect:()=>page.click(connectButton),
          connected:async(expected=first)=>{await page.waitForSelector(account);assert.equal((await page.textContent(account)).trim(),expected);},
          message:async expected=>{await page.waitForSelector(alert);assert.equal((await page.textContent(alert)).trim(),expected);assert.equal(await page.locator(account).count(),0);await page.waitForSelector(connectButton+':not(:disabled)');},
          asked:method=>page.evaluate(method=>window.testWallet.asked.filter(item=>!method||item.method===method),method),
          set:values=>page.evaluate(values=>Object.assign(window.testWallet,values),values),
          emit:(...event)=>page.evaluate(event=>window.testWallet.emit(...event),event),
          pause:time=>page.waitForTimeout(time),
        };
        try {await steps(wallet,page);} catch(error) {error.message=`${name} ${chain} · ${label}: ${error.message}`;throw error;}
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,label+' keeps the page width');
        assert.equal((await wallet.asked()).some(item=>/sign|sendTransaction/i.test(item.method)),false,label+' never asks for a signature');
        await context.close();count++;
      };

      await scenario('right network',{},async wallet=>{
        await wallet.connect();await wallet.connected();
        assert.equal((await wallet.asked('eth_requestAccounts')).length,1);assert.equal((await wallet.asked('wallet_switchEthereumChain')).length,0);
        await wallet.pause(500);await wallet.connected();
      });
      await scenario('another network: the wallet is asked to change, and its late announcements do not disconnect it',{chain:1},async wallet=>{
        await wallet.connect();await wallet.connected();
        assert.deepEqual((await wallet.asked('wallet_switchEthereumChain')).map(item=>Number(item.params[0].chainId)),[chain]);
        await wallet.pause(1000);await wallet.connected();
      });
      await scenario('a wallet that changes network after it answered',{chain:1,lateSwitch:true},async wallet=>{await wallet.connect();await wallet.connected();await wallet.pause(700);await wallet.connected();});
      for(const [label,switchError] of [['code 4902',[4902,'Unrecognized chain ID']],['MetaMask on a phone',[-32603,'Internal error',{originalError:{code:4902,message:'Unrecognized chain ID'}}]],['words only',[-32000,'Unrecognized chain ID "0xdef1". Try adding the chain using wallet_addEthereumChain first.']]])
        await scenario('unknown network, '+label,{chain:1,switchError},async wallet=>{
          await wallet.connect();await wallet.connected();
          const [{params:[added]}]=await wallet.asked('wallet_addEthereumChain');
          assert.equal(Number(added.chainId),chain);assert.equal(added.nativeCurrency.symbol,'ETH');assert.match(added.rpcUrls[0],/^https:\/\//);assert.match(added.blockExplorerUrls[0],/^https?:\/\//);
        });
      const refusedText=locale==='fr'?'Demande refusée dans le portefeuille. Aucune transaction n’a été envoyée.':'Request rejected in wallet. Nothing was submitted.';
      await scenario('refused in words, without the code',{connectError:[undefined,'User rejected.']},async wallet=>{await wallet.connect();await wallet.message(refusedText);});
      await scenario('refused, then accepted',{connectError:[4001,'User rejected the request.']},async wallet=>{
        await wallet.connect();await wallet.message(refusedText);
        await wallet.set({connectError:null});await wallet.connect();await wallet.connected();
      });
      await scenario('change of network refused',{chain:1,switchError:[4001,'User rejected the request.']},async(wallet,page)=>{await wallet.connect();await page.waitForSelector(alert);assert.equal((await wallet.asked('wallet_addEthereumChain')).length,0);assert.equal(await page.locator(account).count(),0);});
      await scenario('a request is already open',{connectError:[-32002,'Already processing eth_requestAccounts. Please wait.']},async wallet=>{await wallet.connect();await wallet.message(text.walletPending);});
      await scenario('an error in the words of the wallet',{connectError:[-32603,'Internal JSON-RPC error.']},async wallet=>{await wallet.connect();await wallet.message(text.walletFailed);});
      await scenario('an error without any word',{emptyError:true},async wallet=>{await wallet.connect();await wallet.message(text.walletFailed);});
      await scenario('the wallet stays on its network',{chain:1,ignoreSwitch:true},async wallet=>{await wallet.connect();await wallet.message(text.walletWrongNetwork);});
      await scenario('locked again before it gave an account',{locked:true},async wallet=>{await wallet.connect();await wallet.message(text.walletWrongNetwork);});
      await scenario('cancelled while the wallet waits: a late approval connects nothing',{hold:true},async(wallet,page)=>{
        await wallet.connect();await page.waitForFunction(()=>window.testWallet.approve);
        assert.equal(await page.locator(connectButton).isDisabled(),true,'One request at a time');
        await page.locator('.contract-wallet button').filter({hasText:text.cancel}).click();await page.waitForSelector(connectButton+':not(:disabled)');
        await page.evaluate(()=>window.testWallet.approve());await wallet.pause(500);assert.equal(await page.locator(account).count(),0);
        await wallet.set({hold:false});await wallet.connect();await wallet.connected();
      });
      const changedText=locale==='fr'?'Le portefeuille a changé. Reconnectez-le pour actualiser le compte et le réseau.':'Wallet changed. Reconnect to refresh the account and network.';
      await scenario('another account, another network, a wallet that leaves',{},async(wallet,page)=>{
        await wallet.connect();await wallet.connected();await wallet.pause(400);
        await wallet.emit('disconnect',{code:1013,message:'Disconnected from chain. Attempting to connect.'});await wallet.pause(100);await wallet.connected();
        await wallet.set({accounts:[second]});await wallet.emit('accountsChanged',[second]);await wallet.message(changedText);
        await wallet.connect();await wallet.connected(second);assert.equal(await page.locator(alert).count(),0,'The message leaves with the new connection');
        await wallet.set({chain:1});await wallet.emit('chainChanged','0x1');await wallet.message(changedText);
        await wallet.connect();await wallet.connected(second);await wallet.pause(800);
        await wallet.emit('disconnect',{code:4900,message:'Disconnected'});await wallet.message(changedText);
        assert.equal(await page.evaluate(()=>window.testWallet.listeners()),0,'No listener stays behind');
      });
      await scenario('disconnected by its owner, then connected again',{},async(wallet,page)=>{
        for(let round=0;round<3;round++) {await wallet.connect();await wallet.connected();await page.locator('.contract-wallet button').click();await page.waitForSelector(connectButton);assert.equal(await page.locator(alert).count(),0);}
        assert.equal(await page.evaluate(()=>window.testWallet.listeners()),0);
      });
      await scenario('an old wallet without events',{withoutEvents:true},async wallet=>{await wallet.connect();await wallet.connected();});
      await scenario('two quick clicks ask once',{hold:true},async(wallet,page)=>{
        await page.evaluate(selector=>{const button=document.querySelector(selector);button.click();button.click();},connectButton);
        await page.waitForFunction(()=>window.testWallet.approve);await wallet.pause(300);assert.equal((await wallet.asked('eth_requestAccounts')).length,1);
        await page.evaluate(()=>window.testWallet.approve());await wallet.connected();
      });
      assert.deepEqual(errors,[],'No script error');
      console.log(`PASS ${name} ${chain} ${locale} ${width}px: ${count} connection scenarios so far`);
    }
  } finally {await browser.close();}
}
