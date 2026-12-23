// The names the API gives to a source that does not answer (docs/API.md, "When a source does not answer").
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {registerHooks} from 'node:module';
import {fromOwnNode,NODE_RETRY_SECONDS,publicFailure} from '../server/public-failure.mjs';
import {IndexUnavailableError} from '../server/index-source.mjs';
import {UpstreamHttpError} from '../server/block-indexing.mjs';
import {ChainReadError} from '../server/chain-reader.mjs';
import {ChainUnavailableError} from '../server/node/chain-scan.mjs';
registerHooks({resolve(s,c,n){try{return n(s,c)}catch(e){if(s.startsWith('./')&&c.parentURL?.includes('/src/')&&!/\.[a-z]+$/.test(s))return n(s+'.ts',c);throw e;}}});
const {message,locales}=await import('../src/i18n.ts');

const answered=async error=>{try{await fromOwnNode(async()=>{throw error;});}catch(caught){return publicFailure(caught);}assert.fail('the error is not swallowed');};

test('every way our node can fail has one name and a delay before the next try',async()=>{
  const failures=[new TypeError('fetch failed'),new ChainReadError('Header not found'),new ChainUnavailableError('Data source unavailable'),new Error('Malformed RPC answer'),new DOMException('Timed out','TimeoutError'),new DOMException('Aborted','AbortError')];
  for(const error of failures)assert.deepEqual(await answered(error),{status:503,body:{error:'nodeUnavailable'},headers:{'retry-after':String(NODE_RETRY_SECONDS)}},error.message);
});
test('a node read that succeeds is passed on, and a refusal with its own words keeps them',async()=>{
  assert.equal(await fromOwnNode(async()=>7),7);
  assert.deepEqual(await answered(new ChainUnavailableError('oldResultsUnavailable')),{status:503,body:{error:'oldResultsUnavailable'},headers:{}});
  assert.equal((await answered(new IndexUnavailableError('challenge'))).body.error,'indexUnavailable');
});
test('the closed index gives its reason and no delay: nobody knows when it opens',()=>{
  assert.deepEqual(publicFailure(new IndexUnavailableError('credits')),{status:503,body:{error:'indexUnavailable',reason:'credits'},headers:{}});
});
test('a missing record and a refused request are not outages',()=>{
  assert.equal(publicFailure(new UpstreamHttpError(404)).status,404);
  assert.equal(publicFailure(new UpstreamHttpError(422)).status,400);
});
test('an internal message never reaches the reader',()=>{
  for(const error of [new TypeError('fetch failed'),new TypeError("Cannot read properties of undefined (reading 'x')"),new Error('connect ECONNREFUSED 127.0.0.1:8545')])
    assert.deepEqual(publicFailure(error),{status:502,body:{error:'Data source unavailable'},headers:{}});
});
test('the names are messages of the site in every language',()=>{
  for(const locale of locales)for(const key of ['nodeUnavailable','indexUnavailable'])assert.notEqual(message(locale,key),key,`${locale} ${key}`);
});
