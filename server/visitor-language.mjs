// Language of a server-rendered document, chosen in the same order as the application.
const supported=new Set(['en','fr','ar','es','pt','ru','zh','ja','hi','bn']);

export const knownLanguage=value=>supported.has(value);

// The application picks the language of the address, then the saved one, then
// the browser's first one. A document follows the same order, the saved one
// arriving in a cookie written only by that choice: this avoids a first view in
// English that turns into another language a moment later, and into another
// direction in Arabic.
export function visitorLanguage(header) {
  const first=String(header||'').split(',').map((entry,index)=>{
    const [tag,...parameters]=entry.trim().split(';'),q=parameters.map(value=>/^\s*q=([01](?:\.\d{0,3})?)\s*$/i.exec(value)?.[1]).find(Boolean);
    return {language:tag.trim().toLowerCase().split('-')[0],q:q===undefined?1:Number(q),index};
  }).filter(entry=>entry.q>0).sort((a,b)=>b.q-a.q||a.index-b.index)[0]?.language;
  return supported.has(first)?first:'en';
}

/** The language picked on an earlier visit comes before the browser's own, as in the application. */
export function chosenLanguage(cookie) {
  const value=/(?:^|;\s*)ink-language=([a-z]{2})(?:;|$)/.exec(String(cookie||''))?.[1];
  return supported.has(value)?value:null;
}
