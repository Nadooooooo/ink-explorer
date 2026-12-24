import {useContext} from 'react';
import type {Locale} from './i18n';
import {PendingValue,ReadingContext} from './Reading';
import {tokenUsd} from './token-data';

/** Keep comparisons and currency amounts isolated from surrounding RTL labels.
 * A compact amount can hold a word ("million"), so it follows its own script;
 * the trailing mark keeps "US$" in order there.
 * A narrow card may wrap before a trailing currency, never inside it. */
export function UsdValue({value,locale,mode='exact'}:{
  value:unknown;locale:Locale;mode?:'price'|'cap'|'exact';
}) {
  const reading=useContext(ReadingContext);
  if(reading&&value==null)return <PendingValue small={mode!=='price'} locale={locale}/>;
  const text=tokenUsd(value,locale,mode).replace(/\u200f/g,'');
  return <bdi className={text==='N/A'?'missing-value':undefined} dir={/\p{Script=Arabic}/u.test(text)?'auto':'ltr'}>{text.replace(/\u00a0(?=\D*$)/,' ').replace(/US\$$/,'US$\u200e')}</bdi>;
}
