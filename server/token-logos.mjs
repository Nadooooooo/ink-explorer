import known from './known-logos.json' with {type:'json'};

/** Completes the logos the index leaves empty, from contract addresses checked by scripts/refresh-known-logos.mjs. */
export function fillTokenLogos(value,logos=known) {
  let seen=0;
  const find=address=>typeof address==='string'&&Object.hasOwn(logos,address.toLowerCase())?logos[address.toLowerCase()]:null;
  const visit=(item,depth)=>{
    if(!item||typeof item!=='object'||depth>8||seen++>20000)return;
    if(Array.isArray(item)){for(const entry of item)visit(entry,depth+1);return;}
    if('icon_url' in item&&!item.icon_url)item.icon_url=find(item.address_hash)??item.icon_url;
    for(const side of ['base','quote']) {
      const field=`${side}_token_icon_url`,address=item[`${side}_token_address`];
      if(address&&!item[field])item[field]=find(address)??item[field]??null;
    }
    for(const entry of Object.values(item))if(entry&&typeof entry==='object')visit(entry,depth+1);
  };
  visit(value,0);
  return value;
}
