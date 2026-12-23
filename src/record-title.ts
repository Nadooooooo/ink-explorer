// The title and description of a record whose name is known. The same text goes in the document sent
// by the server and in the browser tab, so nothing changes in the tab when the page starts.
import { labelOf } from './entity-label.ts';

export const shorten = (name: string, length: number) => {
  const letters = [...name];
  return letters.length > length ? `${letters.slice(0, length - 1).join('').trimEnd()}…` : name;
};

// A name written by a stranger must not reorder the rest of the title, nor fill it.
export function documentName(value: unknown) {
  const name = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim() : '';
  return shorten(name, 48);
}

// A tab and a search result show little: the whole title stays within 90 letters.
export const namedTitle = (name: string, title: string) => name ? `${shorten(name, Math.max(16, 87 - [...title].length))} · ${title}` : title;
// A search result shows about 160 letters of a description: with the name, the whole stays within 180.
export const namedDescription = (name: string, description: string) => name ? `${shorten(name, Math.max(16, 177 - [...description].length))} · ${description}` : description;

export const tokenTitle = (token: {name?: string | null; symbol?: string | null} | null | undefined) =>
  token?.name && token.symbol && token.symbol !== token.name ? `${token.name} (${token.symbol})` : token?.name || token?.symbol;
export const addressTitle = (address: Record<string, any> | null | undefined) => labelOf(address) || address?.token?.name;

/** The name of a record the document already holds. Blocks and transactions have none. */
export const recordName = (record: {kind: string; phase: string; data?: Record<string, any>} | null | undefined) =>
  documentName(record?.phase !== 'ready' ? '' : record.kind === 'token' ? tokenTitle(record.data) : record.kind === 'address' ? addressTitle(record.data) : '');
