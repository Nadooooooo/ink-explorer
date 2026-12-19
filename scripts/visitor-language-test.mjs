import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chosenLanguage,knownLanguage,visitorLanguage} from '../server/visitor-language.mjs';

test("the document opens in the browser's first language when the site has it",()=>{
  for(const [header,expected] of [['fr-FR,fr;q=0.9,en;q=0.8','fr'],['ar','ar'],['PT-br','pt'],['zh-Hant-TW,zh;q=0.9','zh'],['en-US,fr;q=0.9','en'],['en;q=0.5, ja;q=0.9','ja'],['hi;q=0, bn','bn']])assert.equal(visitorLanguage(header),expected,header);
});
test('an unknown, missing or malformed preference opens in English, like the application',()=>{
  for(const header of [undefined,'','*','de-DE,fr;q=0.9','fr;q=0',';;,,','<script>',['fr']])assert.equal(visitorLanguage(header),Array.isArray(header)?'fr':'en',String(header));
});
test('only a supported language cookie replaces the preference of the browser',()=>{
  for(const [cookie,expected] of [['ink-language=ja','ja'],['a=1; ink-language=en; b=2','en'],['ink-language=xx',null],['ink-language=frr',null],['other-ink-language=fr',null],['ink-language=',null],[undefined,null]])assert.equal(chosenLanguage(cookie),expected,String(cookie));
});

test('a language the site does not have counts as none in the address',()=>{
  for(const value of ['en','ar','bn'])assert.equal(knownLanguage(value),true);
  for(const value of [null,'','xx','EN','english'])assert.equal(knownLanguage(value),false);
});
