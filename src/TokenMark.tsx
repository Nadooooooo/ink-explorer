import { useState } from 'react';
import { Coins } from 'lucide-react';
import { logoUrl } from './media';
/** First letter or digit of the name (the text readers see first), else of the symbol: tokens without a logo stay distinguishable. */
export function tokenInitial(token:Record<string,any>) {
  for(const value of [token.name,token.symbol]){const found=String(value??'').normalize('NFC').match(/[\p{L}\p{N}]/u);if(found)return found[0].toLocaleUpperCase();}
  return '';
}
export function TokenMark({token,eager=false}:{token:Record<string,any>;eager?:boolean}) {
  const [failedUrl,setFailedUrl]=useState<string>();
  const initial=tokenInitial(token);
  return <span className="token-logo" aria-hidden="true">{token.icon_url&&failedUrl!==token.icon_url ? <img src={logoUrl(token.icon_url)} alt="" loading={eager?'eager':'lazy'} decoding="async" onError={()=>setFailedUrl(token.icon_url)}/> : initial ? <span className="token-initial">{initial}</span> : <Coins size={24}/>}</span>;
}
