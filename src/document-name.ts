// The browser tab and the metadata of the page: the route's own title, plus the name of the open record.
import {useEffect} from 'react';
import {documentName, namedDescription, namedTitle} from './record-title.ts';

export {documentName, tokenTitle, addressTitle} from './record-title.ts';

let pageTitle = '', pageDescription = '', recordName = '';
const write = () => {
  if (!pageTitle) return;
  const title = namedTitle(recordName, pageTitle), description = namedDescription(recordName, pageDescription);
  document.title = title;
  for (const [selector, value] of [['meta[property="og:title"]', title], ['meta[name="twitter:title"]', title], ['meta[name="description"]', description], ['meta[property="og:description"]', description], ['meta[name="twitter:description"]', description]])
    document.querySelector(selector)?.setAttribute('content', value);
};

/** The title and description of the route: the same text as in the document sent by the server. */
export function setPageTitle(title: string, description: string) {
  pageTitle = title;
  pageDescription = description;
  write();
}

/** Puts the name of the open record first in the tab, as in "USDC · Ink token 0x2D27… — Ink Explorer". */
export function useDocumentName(value: unknown) {
  const name = documentName(value);
  useEffect(() => {
    if (!name) return;
    recordName = name;
    write();
    return () => { recordName = ''; write(); };
  }, [name]);
}
