import assert from 'node:assert/strict';
import {test} from 'node:test';
import {brotliDecompressSync} from 'node:zlib';
import {acceptsBrotli,assetCacheName,createCompressor,isCompressible} from '../server/compression.mjs';

const text=Buffer.from('export const block="0x57073";\n'.repeat(400));

test('Brotli is used only when the client accepts it',()=>{
  assert.equal(acceptsBrotli('gzip, deflate, br'),true);
  assert.equal(acceptsBrotli('gzip;q=1, br;q=0.8'),true);
  assert.equal(acceptsBrotli('gzip, br;q=0'),false);
  assert.equal(acceptsBrotli('gzip, deflate'),false);
  assert.equal(acceptsBrotli(undefined),false);
});
test('small files and images stay as they are',async()=>{
  const compressor=createCompressor();
  assert.equal(isCompressible('text/css',100),false);
  assert.equal(isCompressible('image/webp',50000),false);
  assert.equal(await compressor.pack({body:text,type:'image/webp'}),null);
  assert.equal(await compressor.pack({body:text.subarray(0,200),type:'text/html'}),null);
});
test('a packed file gives back the same bytes, and is packed once',async()=>{
  const compressor=createCompressor(),file={body:text,type:'text/javascript; charset=utf-8',name:'/assets/a.js'};
  const [first,second]=await Promise.all([compressor.pack(file),compressor.pack(file)]);
  assert.equal(first,second);assert.ok(first.length<text.length/10);
  assert.deepEqual(brotliDecompressSync(first),text);
  assert.notEqual(await compressor.pack({...file,name:null}),await compressor.pack({...file,name:null}));
});
test('kept files never go over the memory limit',async()=>{
  const one=(await createCompressor().pack({body:text,type:'text/css',name:'x'})).length;
  const compressor=createCompressor({maxBytes:one}),file=name=>({body:text,type:'text/css',name});
  const first=await compressor.pack(file('a'));await compressor.pack(file('b'));
  const again=await compressor.pack(file('a'));
  assert.notEqual(first,again);assert.deepEqual(first,again);
});
test('a file evicted while it is being packed does not count against the limit',async()=>{
  // Packing is held until the test releases it, so the order of completion is chosen here.
  const waiting=new Map();let calls=0;
  const brotli=body=>{calls++;const packed=body.subarray(0,10);return calls>2?Promise.resolve(packed):new Promise(resolve=>waiting.set(calls,()=>resolve(packed)));};
  const compressor=createCompressor({maxBytes:5,brotli}),file=name=>({body:text,type:'text/css',name});
  const a=compressor.pack(file('a')),b=compressor.pack(file('b'));
  waiting.get(2)();await b; // b is done first and pushes out a, still being packed
  waiting.get(1)();await a;
  await compressor.pack(file('b'));
  assert.equal(calls,2,'b, the newest file, must still be kept');
});
test('every spelling of one hashed file shares a single cache entry',()=>{
  assert.equal(assetCacheName('/assets/%69ndex-Ab12.js'),'/assets/index-Ab12.js');
  assert.equal(assetCacheName('/assets/%69%6edex-Ab12.js'),assetCacheName('/assets/index-Ab12.js'));
  // Only hashed files are kept; a malformed spelling is packed without being kept.
  assert.equal(assetCacheName('/tx/0x12'),null);
  assert.equal(assetCacheName('/assets/%E0%A4%A.js'),null);
});
