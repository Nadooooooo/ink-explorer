// Placeholders for values whose source is still being read, so a page never shows "N/A" for a
// value that simply has not arrived yet.
import {createContext, useContext} from 'react';
import {message, type Locale} from './i18n';

type Resource = {current: boolean; pending: boolean; error: string};

/** A first read, or a read made again after the page was hidden: no value yet, and no failure. */
export const isReading = (resource: Resource) => resource.pending && !resource.current && !resource.error;

/** True around values whose source is being read. */
export const ReadingContext = createContext(false);

export function PendingValue({small = false, locale}: {small?: boolean; locale: Locale}) {
  return <span className={small ? 'pending-value small' : 'pending-value'} role="img" aria-label={message(locale, 'loadingRecords')}/>;
}

/** Stands for a value that is not shown: still being read, or not available. */
export function MissingValue({locale, small = true}: {locale: Locale; small?: boolean}) {
  return useContext(ReadingContext) ? <PendingValue small={small} locale={locale}/> : <span className="missing-value">N/A</span>;
}
