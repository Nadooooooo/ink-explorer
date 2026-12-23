// What a list read from our own node covers: some recent blocks, or the tokens this explorer knows.
// The sentence stands once above the list, so that a partial list is never taken for a full history.
import { formatMessage, message, type Locale } from "./i18n";
import "./node-scope.css";

export type BlockWindow = { from_block: number; to_block: number; blocks: number; from_timestamp?: string | null };
export type HoldingScope = { checked: number; unread: number; faked?: number; block_number: number };
const count = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0;

export function readBlockWindow(value: any): BlockWindow | undefined {
  return count(value?.from_block) && count(value?.to_block) && count(value?.blocks) ? value : undefined;
}
export function readHoldingScope(value: any): HoldingScope | undefined {
  return count(value?.checked) && count(value?.unread) && count(value?.block_number) ? value : undefined;
}

export function BlockWindowNote({ window, locale }: { window: BlockWindow; locale: Locale }) {
  const since = window.from_timestamp ? new Date(window.from_timestamp) : undefined;
  return <p className="node-scope" role="note" data-from-block={window.from_block} data-to-block={window.to_block}>
    <span>{formatMessage(locale, "nodeWindowNote", { count: window.blocks.toLocaleString(locale) })}</span>
    {since && Number.isFinite(+since) && <small>{formatMessage(locale, "nodeWindowSince", { time: since.toLocaleString(locale, { dateStyle: "short", timeStyle: "short" }) })}</small>}
  </p>;
}

export function HoldingScopeNote({ scope, locale }: { scope: HoldingScope; locale: Locale }) {
  return <p className="node-scope" role="note">
    <span>{formatMessage(locale, "nodeHoldingsNote", { count: scope.checked.toLocaleString(locale), block: scope.block_number.toLocaleString(locale) })}</span>
    {scope.unread > 0 && <small>{formatMessage(locale, "nodeHoldingsUnread", { count: scope.unread.toLocaleString(locale) })}</small>}
    {scope.faked! > 0 && <small>{formatMessage(locale, "nodeHoldingsFaked", { count: scope.faked!.toLocaleString(locale) })}</small>}
  </p>;
}

/** What only the index knows, named once under the facts the node gave. */
export function IndexGapNote({ contract, locale }: { contract: boolean; locale: Locale }) {
  return <p className="node-scope address-index-gap" role="note"><span>{message(locale, contract ? "contractIndexGap" : "addressIndexGap")}</span></p>;
}
