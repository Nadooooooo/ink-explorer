// Brotli for the site server: hashed assets are packed once at the highest quality and kept in a
// bounded memory cache; documents are packed on each answer at a fast quality.
import {brotliCompress, constants} from 'node:zlib';
import {promisify} from 'node:util';

const compress=promisify(brotliCompress);
const compressible=/^(?:text\/|application\/(?:json|javascript|manifest\+json|xml)|image\/svg\+xml)/;
const smallest=1024;

/** True when the client lists Brotli and does not refuse it with a zero weight. */
export function acceptsBrotli(header='') {
  return String(header).split(',').some(entry=>{
    const [name,...parameters]=entry.trim().toLowerCase().split(/\s*;\s*/);
    if(name!=='br')return false;
    const weight=parameters.find(value=>value.startsWith('q='));
    return weight===undefined||Number(weight.slice(2))>0;
  });
}

export const isCompressible=(type='',length=smallest)=>length>=smallest&&compressible.test(type);

/**
 * The cache name of a hashed file. Percent-encoded spellings of one file (/assets/%69ndex.js) share
 * its entry, so new spellings cannot each start a slow pack and push real files out of the cache.
 * @param {string} pathname
 * @returns {string|null}
 */
export function assetCacheName(pathname) {
  if(!pathname.startsWith('/assets/'))return null;
  try {return decodeURIComponent(pathname);} catch {return null;}
}
/** Files with a hashed name are packed once, as small as possible; documents quickly, at each answer. */
export function createCompressor({maxBytes=16*1024*1024,brotli=compress}={}) {
  const kept=new Map();let total=0;
  const run=(body,quality)=>brotli(body,{params:{
    [constants.BROTLI_PARAM_QUALITY]:quality,[constants.BROTLI_PARAM_SIZE_HINT]:body.length,[constants.BROTLI_PARAM_MODE]:constants.BROTLI_MODE_TEXT,
  }}).then(packed=>packed.length<body.length?packed:null);
  return {async pack({body,type='',name=null}) {
    if(!isCompressible(type,body.length))return null;
    if(!name)return run(body,5);
    // Simultaneous first visits share one compression.
    const known=kept.get(name);if(known)return known.work;
    const entry={size:0};
    entry.work=run(body,11).then(packed=>{
      // Evicted while it was being packed: it was never counted, so it must not be now.
      if(kept.get(name)!==entry)return packed;
      entry.size=packed?.length||0;total+=entry.size;
      for(const [key,old] of kept){if(total<=maxBytes||old===entry)break;kept.delete(key);total-=old.size;old.size=0;}
      return packed;
    }).catch(error=>{if(kept.get(name)===entry)kept.delete(name);throw error;});
    kept.set(name,entry);return entry.work;
  }};
}
