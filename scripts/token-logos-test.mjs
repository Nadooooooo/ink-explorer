import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {fillTokenLogos} from '../server/token-logos.mjs';

const address='0x'+'Ab'.repeat(20),logos={[address.toLowerCase()]:'https://coin-images.coingecko.com/a.png'};

test('only a missing logo of a known address is completed',()=>{
  const value=fillTokenLogos({items:[
    {token:{address_hash:address,icon_url:null}},{token:{address_hash:address,icon_url:'https://example.org/kept.png'}},
    {token:{address_hash:'0x'+'1'.repeat(40),icon_url:null}},{address_hash:address,name:'an account, not a token'},
  ]},logos);
  assert.deepEqual(value.items.map(item=>item.token?item.token.icon_url:'icon_url' in item),
    [logos[address.toLowerCase()],'https://example.org/kept.png',null,false]);
});
test('both sides of a pool are completed and an unknown side stays empty',()=>{
  const pool=fillTokenLogos({base_token_address:address,quote_token_address:'0x'+'2'.repeat(40),quote_token_icon_url:null},logos);
  assert.equal(pool.base_token_icon_url,logos[address.toLowerCase()]);assert.equal(pool.quote_token_icon_url,null);
});
test('the address book holds lowercase addresses, native ether and one image host',()=>{
  const book=JSON.parse(readFileSync(new URL('../server/known-logos.json',import.meta.url)));
  assert.ok(book['0x'+'0'.repeat(40)]);assert.ok(Object.keys(book).length>100);
  for(const [key,image] of Object.entries(book)){assert.match(key,/^0x[\da-f]{40}$/);assert.equal(new URL(image).origin,'https://coin-images.coingecko.com');}
});
test('answers without tokens are returned unchanged',()=>{for(const value of [null,undefined,3,'text',[]])assert.equal(fillTokenLogos(value,logos),value);});
