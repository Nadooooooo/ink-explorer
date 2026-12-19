/** A label followed by its value: French puts a space before the colon. */
export function labelled(label:string):string {
  return `${label}${document.documentElement.lang==='fr'?'\u00a0:':':'} `;
}

/** "1.85%", or "1,85 %" in the two languages that put a space before the sign. */
export function percent(number:string,locale:string=document.documentElement.lang):string {
  return `${number}${locale==='fr'||locale==='es'?'\u202f':''}%`;
}
