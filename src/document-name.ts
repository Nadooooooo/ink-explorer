// The browser tab title: the route's title plus the open record's name, bounded in length and
// stripped of control and text-direction characters a stranger could put in a token name.
import {useEffect} from 'react';

let pageTitle = '', recordName = '';
const shorten = (name: string, length: number) => {
  const letters = [...name];
  return letters.length > length ? `${letters.slice(0, length - 1).join('').trimEnd()}…` : name;
};
// A tab and a search result show little: the whole title stays within 90 letters.
const write = () => { if (pageTitle) document.title = recordName ? `${shorten(recordName, Math.max(16, 87 - [...pageTitle].length))} · ${pageTitle}` : pageTitle; };

/** The title of the route: the same text as in the document sent by the server. */
export function setPageTitle(title: string) {
  pageTitle = title;
  write();
}

// A name written by a stranger must not reorder the rest of the tab title, nor fill it.
export function documentName(value: unknown) {
  const name = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, '').trim() : '';
  return shorten(name, 48);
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

export const tokenTitle = (token: {name?: string | null; symbol?: string | null} | null | undefined) =>
  token?.name && token.symbol && token.symbol !== token.name ? `${token.name} (${token.symbol})` : token?.name || token?.symbol;
