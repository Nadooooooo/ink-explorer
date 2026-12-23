import { useDocumentName } from "./document-name";
import Apps from "./Apps";
import { Page, State, Field, useData, integer, type ExplorerPageProps } from "./ExplorerPageShell";
export type { ExplorerPageProps } from "./ExplorerPageShell";
import { ExplorerDirectory } from "./ExplorerDirectory";
import Statistics from "./Statistics";
import GasTracker from "./GasTracker";
import { ExplorerLink } from "./ExplorerLink";
import { cloneElement, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Download } from "lucide-react";
import { licenseNames } from "./contract-labels";
import { stillIndexing } from "./index-progress";
import { formatUnits, parseUnits } from "ethers";
import { API, network, externalDestination, l1Explorer } from "./network";
import { EntityMark } from "./EntityMark";
import { labelOf } from "./entity-label";
import { requestJson, FILTER_TIMEOUT } from "./api-request";
import { downloadCsv } from "./activity-data";
import { isIndexUnavailable } from "./ErrorState";
import LedgerSkeleton from "./LedgerSkeleton";
import { LedgerPager } from "./LedgerViewport";
import { NodeLists } from "./NodeScope";
import { formatMessage } from "./i18n";
import { labelled, percent } from "./label";

type Row = Record<string, any>;
const units = (value: any, decimals = 18) => {
  try {
    return value == null ? "—" : formatUnits(BigInt(value), decimals).replace(/\.0$/, "");
  } catch {
    return "—";
  }
};
const date = (value: any) => {
  const d = new Date(value);
  return !value || Number.isNaN(+d)
    ? "—"
    : d.toLocaleString(document.documentElement.lang);
};
const cursorQuery = (value: Row) =>
  new URLSearchParams(
    Object.entries(value || {})
      .filter(([, v]) => v != null)
      .map(([k, v]) => [k, String(v)]),
  ).toString();
const addressHash = (value: any) =>
  typeof value === "string" ? value : value?.hash;
const externalUrl = externalDestination;

// The unit stays inside the group: in Arabic it would otherwise come before its figure.
function Amount({ value, decimals = 18, unit }: { value: any; decimals?: number; unit?: string }) {
  const raw = units(value, decimals);
  if (raw === "—") return <>—</>;
  const [whole, fraction = ""] = raw.split("."),
    number = BigInt(whole),
    locale = document.documentElement.lang;
  const separator =
    new Intl.NumberFormat(locale)
      .formatToParts(1.1)
      .find((part) => part.type === "decimal")?.value || ".";
  // Keep enough digits for a fee far below one unit to stay readable.
  const shown = number === 0n ? Math.max(8, fraction.search(/[1-9]/) + 4) : 8;
  const abbreviated = fraction.slice(0, shown).replace(/0+$/, "");
  const sign = raw.startsWith("-") && number === 0n ? "-" : "";
  return (
    <bdi dir="ltr" title={raw}>
      {sign}
      {number.toLocaleString(locale)}
      {abbreviated ? separator + abbreviated : ""}
      {/[1-9]/.test(fraction.slice(shown)) ? "…" : ""}
      {unit && ` ${unit}`}
    </bdi>
  );
}


const blockLink = (props: ExplorerPageProps, value: any) => value == null ? "—"
  : <ExplorerLink className="text-link" to={`/block/${value}`}>{integer(value)}</ExplorerLink>;
const shortHash = (value: string) => `${value.slice(0, 7)}…${value.slice(-5)}`;
/** Address with its mark and known name, as in the main lists. */
function Party({ value, props, full = false }: { value: any; props: ExplorerPageProps; full?: boolean }) {
  const hash = addressHash(value);
  if (!hash) return <>—</>;
  return <span className="record-party"><EntityMark address={hash} entity={typeof value === "object" ? value : undefined}/>
    {props.identity(hash, `/address/${hash}`, labelOf(value) || (full ? hash : shortHash(hash)))}</span>;
}
function Outcome({ ok, t }: { ok: boolean | null | undefined; t: ExplorerPageProps["t"] }) {
  return ok == null ? <>—</> : <span className={`status ${ok ? "ok" : "bad"}`}><i/>{t(ok ? "Success" : "Failed")}</span>;
}

function List({
  endpoint,
  props,
  fields,
  render,
  filter,
  rows = false,
}: {
  endpoint: string;
  props: ExplorerPageProps;
  fields: string[];
  render: (item: Row, index: number, data: Row) => ReactNode;
  filter?: (item: Row) => boolean;
  /** The items bring their own row layout, as in the main lists. */
  rows?: boolean;
}) {
  const [cursors, setCursors] = useState<string[]>([""]),
    [position, setPosition] = useState(0);
  const [offsets, setOffsets] = useState<number[]>([0]);
  const query = cursors[position];
  const state = useData(
    props,
    `${endpoint}${query ? `${endpoint.includes("?") ? "&" : "?"}${query}` : ""}`,
  );
  const items = Array.isArray(state.data?.items) ? state.data.items : [];
  const visibleItems = filter ? items.filter(filter) : items;
  const listError =
    state.error ||
    (state.data !== undefined && !Array.isArray(state.data?.items)
      ? props.t("invalidApiResponse")
      : "");
  const next = state.data?.next_page_params, more = !!next && Object.keys(next).length > 0;
  const paged = position > 0 || more, closed = isIndexUnavailable(listError, props.t), pending = state.data === undefined && !listError;
  // A page of its own, not a section of a record: it also says where to go when the index is closed.
  const directory = !props.id && ["batches", "dispute-games"].includes(props.page);
  const older = () => {
    setCursors((old) => [...old.slice(0, position + 1), cursorQuery(next)]);
    setOffsets((old) => [...old.slice(0, position + 1), offsets[position] + items.length]);
    setPosition((v) => v + 1);
  };
  const pager = <LedgerPager t={props.t} pending={pending} newest={!pending && position > 0} previous={!pending && position > 0} older={!pending && !listError && more}
    onNewest={() => setPosition(0)} onPrevious={() => setPosition((v) => v - 1)} onOlder={older}/>;
  return (<>
    <section
      className={`table-shell explorer-list explorer-list-${props.page}`}
      aria-busy={state.data === undefined && !state.error}
    >
      {!closed && <div className="table-toolbar explorer-list-toolbar">
        <span>{state.data === undefined && !listError ? props.t("loadingRecords") : formatMessage(props.locale, "shown", { count: integer(visibleItems.length) })}</span>
        <button aria-label={props.t("exportPage")} title={props.t("exportPage")}
          className="text-link"
          disabled={!visibleItems.length}
          onClick={() =>
            downloadCsv(
              `ink-${network.chainId}-${props.page}.csv`,
              fields,
              visibleItems.map((item: Row) =>
                fields.map((key) =>
                  Array.isArray(item[key])
                    ? item[key].join(";")
                    : (item[key] ?? ""),
                ),
              ),
            )
          }
        >
          <Download size={16} aria-hidden="true" /> CSV
        </button>
        {paged && pager}
      </div>}
      {directory && state.data === undefined && !listError ? <LedgerSkeleton kind="directory" label={props.t("loadingRecords")}/> : <State {...state} error={listError} t={props.t}>
        {visibleItems.length ? (
          visibleItems.map((item: Row, index: number) => (
            <article
              className={rows ? "explorer-row" : "explorer-record"}
              key={item.hash || item.number || item.index || index}
            >
              {render(item, index + offsets[position], state.data)}
            </article>
          ))
        ) : (
          <div className="empty">
            {props.t(
              stillIndexing(state.data)
                ? "These records are still being indexed."
                : filter && next
                ? "No matching records on this page; continue to the next page."
                : "noRecords",
            )}
          </div>
        )}
      </State>}
      {paged && <div className="pagination ledger-pagination-footer">
        <span>{formatMessage(props.locale, "Page {page}", { page: integer(position + 1) })}</span>
        {cloneElement(pager, { bottom: true })}
      </div>}
    </section>
    {directory && closed && <NodeLists locale={props.locale}/>}
  </>);
}

function Accounts(props: ExplorerPageProps) {
  return (
    <Page title="Top accounts" props={props}>
      <List
        props={props}
        endpoint="/explorer/addresses"
        fields={["hash", "coin_balance", "transactions_count"]}
        render={(item, index, data) => {
          let share = "—";
          try {
            const supply = parseUnits(String(data.total_supply), 18);
            if (supply > 0n)
              share = percent((Number((BigInt(item.coin_balance) * 1000000000n) / supply) / 10000000).toLocaleString(document.documentElement.lang, { maximumFractionDigits: 7 }));
          } catch {
            /* unknown supply */
          }
          const label =
            item.ens_domain_name ||
            item.metadata?.tags?.find((tag: Row) => tag.tagType === "name")
              ?.name ||
            item.name;
          return (
            <>
              <div className="explorer-record-heading">
                <span>#{index + 1}</span>
                {props.identity(item.hash, `/address/${item.hash}`, label)}
              </div>
              <dl className="explorer-record-facts">
                <Field label={props.t("ETH balance")}>
                  <Amount value={item.coin_balance} unit="ETH"/>
                </Field>
                <Field label={props.t("Share of supply")}>{share}</Field>
                <Field label={props.t("transactions")}>
                  {integer(item.transactions_count)}
                </Field>
                <Field label={props.t("Type")}>
                  {props.t(item.is_contract ? "Contract" : "Account")}
                </Field>
              </dl>
            </>
          );
        }}
      />
    </Page>
  );
}

function RecordCount({ state, label, t }: { state: ReturnType<typeof useData>; label: string; t: ExplorerPageProps["t"] }) {
  // The list under the count tells the same closure, with its retry.
  if (isIndexUnavailable(state.error, t)) return null;
  return <div className="explorer-count" aria-live="polite">
    <span>{labelled(label)}{state.data === undefined && !state.error ? t("loadingRecords") : integer(state.data)}</span>
    {state.error && <><span role="alert">{state.error}</span><button className="text-link" onClick={state.retry}>{t("retry")}</button></>}
  </div>;
}

function Batches(props: ExplorerPageProps) {
  const count = useData(props, "/explorer/optimism/batches/count");
  return (
    <Page title="Transaction batches" props={props}>
      <RecordCount state={count} label={props.t("Total batches")} t={props.t} />
      <List
        props={props}
        endpoint="/explorer/optimism/batches"
        fields={[
          "number",
          "batch_data_container",
          "l1_timestamp",
          "l1_transaction_hashes",
          "l2_start_block_number",
          "l2_end_block_number",
          "transactions_count",
        ]}
        render={(item) => (
          <>
            <div className="explorer-record-heading">
              <ExplorerLink
                className="text-link"
                to={`/batches/${item.number}`}
              >
                #{integer(item.number)}
              </ExplorerLink>
              <time>{date(item.l1_timestamp)}</time>
            </div>
            <dl className="explorer-record-facts">
              <Field label={props.t("Storage")}>
                {item.batch_data_container === "in_blob4844"
                  ? "EIP-4844 blob"
                  : item.batch_data_container === "in_calldata"
                    ? "Calldata"
                    : item.batch_data_container || "—"}
              </Field>
              <Field label={props.t("L1 transactions")}>
                {integer(item.l1_transaction_hashes?.length)}
              </Field>
              <Field label={props.t("L2 blocks")}>
                <ExplorerLink
                  className="text-link"
                  to={`/batches/${item.number}?tab=blocks`}
                >
                  {integer(
                    item.l2_end_block_number - item.l2_start_block_number + 1,
                  )}
                </ExplorerLink>
              </Field>
              <Field label={props.t("transactions")}>
                <ExplorerLink
                  className="text-link"
                  to={`/batches/${item.number}?tab=txs`}
                >
                  {integer(item.transactions_count)}
                </ExplorerLink>
              </Field>
            </dl>
          </>
        )}
      />
    </Page>
  );
}

/** Which record was asked for, while the closed index cannot show it. */
const Requested = ({ error, props }: { error: string; props: ExplorerPageProps }) => isIndexUnavailable(error, props.t)
  ? <p className="requested-record mono"><bdi dir="ltr">{props.page === "op" ? props.id : `#${integer(props.id)}`}</bdi></p> : null;

function Batch(props: ExplorerPageProps) {
  const state = useData(props, `/explorer/optimism/batches/${props.id}`);
  const [tab, setTab] = useState(() =>
    new URLSearchParams(location.search).get("tab") === "blocks"
      ? "blocks"
      : "txs",
  );
  const item = state.data;
  return (
    <Page title="Transaction batch" props={props}>
      <Requested error={state.error} props={props}/>
      <State {...state} t={props.t}>
        <dl className="explorer-detail">
          <Field label={props.t("Batch ID")}>{integer(props.id)}</Field>
          <Field label={props.t("timestamp")}>{date(item?.l1_timestamp)}</Field>
          <Field label={props.t("Storage")}>
            {item?.batch_data_container === "in_blob4844"
              ? "EIP-4844 blob"
              : item?.batch_data_container || "—"}
          </Field>
          <Field label={props.t("L1 transactions")}>
            {item?.l1_transaction_hashes?.map((hash: string) => (
              <div key={hash}>{props.identity(hash, `${l1Explorer}/tx/${hash}`, hash, true)}</div>
            ))}
          </Field>
          <Field label={props.t("First L2 block")}>
            {item?.l2_start_block_number != null &&
              blockLink(props, item.l2_start_block_number)}
          </Field>
          <Field label={props.t("Last L2 block")}>
            {item?.l2_end_block_number != null &&
              blockLink(props, item.l2_end_block_number)}
          </Field>
          <Field label={props.t("transactions")}>
            {integer(item?.transactions_count)}
          </Field>
        </dl>
        {Array.isArray(item?.blobs) && item.blobs.length > 0 && (
          <details className="explorer-tools">
            <summary>EIP-4844 · {integer(item.blobs.length)} blobs</summary>
            <dl>
              {item.blobs.map((blob: Row) => (
                <Field
                  key={blob.hash}
                  label={labelled(props.t("timestamp"))+date(blob.l1_timestamp)}
                >
                  <div>{props.identity(blob.hash)}</div>
                  <div>
                    {labelled(props.t("L1 transaction"))}
                    {blob.l1_transaction_hash && props.identity(blob.l1_transaction_hash, `${l1Explorer}/tx/${blob.l1_transaction_hash}`, blob.l1_transaction_hash, true)}
                  </div>
                </Field>
              ))}
            </dl>
          </details>
        )}
        {props.tabs(tab, [["txs", props.t("transactions")], ["blocks", props.t("blocks")]], setTab)}
        {item && (
          <List
            key={tab}
            rows
            props={props}
            endpoint={`/explorer/${tab === "blocks" ? "blocks" : "transactions"}/optimism-batch/${props.id}`}
            fields={
              tab === "blocks"
                ? ["height", "hash", "timestamp", "transactions_count"]
                : ["hash", "timestamp", "block_number", "value"]
            }
            render={(value) =>
              tab === "blocks" ? props.block(value) : props.transaction(value)
            }
          />
        )}
      </State>
    </Page>
  );
}

function Games(props: ExplorerPageProps) {
  const count = useData(props, "/explorer/optimism/games/count");
  return (
    <Page title="Dispute games" props={props}>
      <RecordCount state={count} label={props.t("Total games")} t={props.t} />
      <List
        props={props}
        endpoint="/explorer/optimism/games"
        fields={[
          "index",
          "game_type",
          "contract_address_hash",
          "l2_block_number",
          "l2_timestamp",
          "created_at",
          "status",
          "resolved_at",
        ]}
        render={(item) => (
          <>
            <div className="explorer-record-heading">
              <strong>#{integer(item.index)}</strong>
              <span>{props.t(item.status || "Unknown")}</span>
            </div>
            <dl className="explorer-record-facts">
              <Field label={props.t("L1 contract")}>
                {item.contract_address_hash ? props.identity(item.contract_address_hash, `${l1Explorer}/address/${item.contract_address_hash}`, shortHash(item.contract_address_hash), true) : "—"}
              </Field>
              <Field label={props.t("Game type")}>
                {integer(item.game_type)}
              </Field>
              <Field label={props.t("L2 timestamp")}>
                {date(item.l2_timestamp)}
              </Field>
              <Field label={props.t("Created")}>{date(item.created_at)}</Field>
              <Field label={props.t("Resolved")}>
                {date(item.resolved_at)}
              </Field>
              {item.l2_block_number != null && (
                <Field label={props.t("L2 block")}>
                  {blockLink(props, item.l2_block_number)}
                </Field>
              )}
            </dl>
          </>
        )}
      />
    </Page>
  );
}

function Operation(props: ExplorerPageProps) {
  const state = useData(
      props,
      `/explorer/proxy/account-abstraction/operations/${props.id}`,
    ),
    item = state.data;
  const [tab, setTab] = useState(() => {
    const value = new URLSearchParams(location.search).get("tab");
    return value === "token_transfers"
      ? "transfers"
      : ["transfers", "logs", "raw"].includes(value || "")
        ? value!
        : "details";
  });
  const inOperation = (record: Row) => {
    const index = Number(record.log_index ?? record.index),
      start = Number(item?.user_logs_start_index),
      count = Number(item?.user_logs_count);
    return (
      item?.user_logs_start_index != null &&
      item?.user_logs_count != null &&
      Number.isFinite(index) &&
      index >= start &&
      index < start + count
    );
  };
  const address = (value: any) => <Party value={value} props={props} full/>;
  return (
    <Page title="User operation" props={props}>
      <Requested error={state.error} props={props}/>
      <State {...state} t={props.t}>
        {props.tabs(tab, [["details", props.t("overview")], ["transfers", props.t("Token transfers")], ["logs", props.t("logs")], ["raw", props.t("Raw operation")]], setTab)}
        {tab === "details" && (
          <>
            <dl className="explorer-detail">
              <Field label={props.t("Hash")}>{props.identity(props.id!)}</Field>
              <Field label={props.t("Status")}>
                <Outcome ok={item?.status} t={props.t}/>
              </Field>
              <Field label={props.t("Sender")}>{address(item?.sender)}</Field>
              <Field label={props.t("Included in")}>
                {item?.transaction_hash &&
                  props.identity(
                    item.transaction_hash,
                    `/tx/${item.transaction_hash}`,
                  )}
              </Field>
              <Field label={props.t("block")}>
                {blockLink(props, item?.block_number)}
              </Field>
              <Field label={props.t("timestamp")}>
                {date(item?.timestamp)}
              </Field>
              <Field label="EntryPoint">
                {address(item?.entry_point)} {item?.entry_point_version}
              </Field>
              <Field label={props.t("Bundler")}>{address(item?.bundler)}</Field>
              <Field label={props.t("Paymaster")}>
                {address(item?.paymaster)}
              </Field>
              <Field label={props.t("Factory")}>{address(item?.factory)}</Field>
              <Field label={props.t("nonce")}><span className="mono">{item?.nonce ?? "—"}</span></Field>
              <Field label={props.t("fee")}><Amount value={item?.fee} unit="ETH"/></Field>
              <Field label={props.t("gasUsed")}>
                {integer(item?.gas_used)}
              </Field>
              <Field label={props.t("Gas price")}>
                <Amount value={item?.gas_price} decimals={9} unit="Gwei"/>
              </Field>
              <Field label={props.t("Call gas limit")}>
                {integer(item?.call_gas_limit)}
              </Field>
              <Field label={props.t("Verification gas limit")}>
                {integer(item?.verification_gas_limit)}
              </Field>
              <Field label={props.t("Pre-verification gas")}>
                {integer(item?.pre_verification_gas)}
              </Field>
              <Field label={props.t("Revert reason")}>
                {item?.revert_reason || "—"}
              </Field>
            </dl>
            {[
              ["Decoded call", item?.decoded_call_data],
              ["Decoded execution", item?.decoded_execute_call_data],
            ].map(
              ([label, value]) =>
                value && (
                  <details className="raw-metadata" key={label as string}>
                    <summary>{props.t(label as string)}{(value as Row).method_call && <> · <bdi><code>{String((value as Row).method_call).split("(")[0]}</code></bdi></>}</summary>
                    {Array.isArray((value as Row).parameters) ? <div className="event-decoded">{props.parameters((value as Row).parameters)}</div> : <pre>{JSON.stringify(value, null, 2)}</pre>}
                  </details>
                ),
            )}
          </>
        )}
        {tab === "raw" && (
          <div className="code-panel">
            <pre>{JSON.stringify(item?.raw || item, null, 2)}</pre>
          </div>
        )}
        {["transfers", "logs"].includes(tab) &&
          (item?.transaction_hash &&
          item?.user_logs_start_index != null &&
          item?.user_logs_count != null ? (
            <>
              <p>
                {props.t(
                  "Records are limited to this operation’s execution log range.",
                )}
              </p>
              <List
                key={tab}
                props={props}
                endpoint={`/explorer/transactions/${item.transaction_hash}/${tab === "transfers" ? "token-transfers" : "logs"}`}
                fields={
                  tab === "transfers"
                    ? ["transaction_hash", "log_index", "timestamp"]
                    : ["index", "data", "topics"]
                }
                filter={inOperation}
                rows
                render={(record) =>
                  props.activity(
                    { ...record, timestamp: record.timestamp ?? item.timestamp },
                    tab === "transfers" ? "token transfer" : "logs",
                  )
                }
              />
            </>
          ) : (
            <div role="status" className="explorer-feedback">
              <p>
                {props.t("The operation’s execution log range is unavailable.")}
              </p>
              {item?.transaction_hash && (
                <ExplorerLink
                  to={`/tx/${item.transaction_hash}?tab=${tab}`}
                >
                  {props.t("Included in")}
                </ExplorerLink>
              )}
            </div>
          ))}
      </State>
    </Page>
  );
}

export function AddressHistory(props: ExplorerPageProps) {
  const chart = useData(
    props,
    `/explorer/addresses/${props.id}/coin-balance-history-by-day`,
  );
  const chartItems = Array.isArray(chart.data?.items) ? chart.data.items : [];
  return (
    <section className="balance-history">
      <h2>{props.t("Account history")}</h2>
      {/* The chart and the list come from the same index: when it is closed, the list says it once. */}
      {chart.error !== props.t("indexUnavailable") && <State {...chart} t={props.t}>
        {chartItems.length > 0 && props.historyChart?.(chartItems)}
      </State>}
      <List
        props={props}
        endpoint={`/explorer/addresses/${props.id}/coin-balance-history`}
        fields={[
          "block_number",
          "block_timestamp",
          "transaction_hash",
          "value",
          "delta",
        ]}
        render={(item) => (
          <>
            <div className="explorer-record-heading">
              <time>{date(item.block_timestamp)}</time>
              {item.transaction_hash &&
                props.identity(
                  item.transaction_hash,
                  `/tx/${item.transaction_hash}`,
                  shortHash(item.transaction_hash),
                )}
            </div>
            <dl className="explorer-record-facts">
              <Field label={props.t("block")}>
                {blockLink(props, item.block_number)}
              </Field>
              <Field label={props.t("Historical ETH balance")}>
                <Amount value={item.value} unit="ETH"/>
              </Field>
              <Field label={props.t("Balance change")}>
                <span dir="ltr" className={String(item.delta).startsWith("-") ? "negative" : /[1-9]/.test(String(item.delta ?? "")) ? "positive" : undefined}>{/^[1-9]/.test(String(item.delta ?? "")) && "+"}<Amount value={item.delta} unit="ETH"/></span>
              </Field>
            </dl>
          </>
        )}
      />
    </section>
  );
}

export function UserOperationsList(
  props: ExplorerPageProps & { transactionHash?: string; sender?: string },
) {
  const query = new URLSearchParams();
  if (props.transactionHash)
    query.set("transaction_hash", props.transactionHash);
  if (props.sender) query.set("sender", props.sender);
  return (
    <List
      props={props}
      endpoint={`/explorer/proxy/account-abstraction/operations${query.size ? `?${query}` : ""}`}
      fields={[
        "hash",
        "transaction_hash",
        "block_number",
        "status",
        "fee",
        "timestamp",
      ]}
      render={(item) => (
        <>
          <div className="explorer-record-heading">
            {props.identity(item.hash, `/op/${item.hash}`)}
            <Outcome ok={item.status} t={props.t}/>
          </div>
          <dl className="explorer-record-facts">
            <Field label={props.t("Sender")}>
              <Party value={item.address} props={props}/>
            </Field>
            <Field label={props.t("Included in")}>
              {item.transaction_hash &&
                props.identity(
                  item.transaction_hash,
                  `/tx/${item.transaction_hash}`,
                  shortHash(item.transaction_hash),
                )}
            </Field>
            <Field label={props.t("block")}>
              {blockLink(props, item.block_number)}
            </Field>
            <Field label={props.t("fee")}><Amount value={item.fee} unit="ETH"/></Field>
            <Field label={props.t("timestamp")}>{date(item.timestamp)}</Field>
          </dl>
        </>
      )}
    />
  );
}

export function AssetFlows(props: ExplorerPageProps & { tx: Row }) {
  const from = addressHash(props.tx.from),
    to = addressHash(props.tx.to || props.tx.created_contract);
  let nativeTransfer = false;
  try {
    nativeTransfer =
      BigInt(props.tx.value || "0") > 0n && props.tx.status === "ok";
  } catch {
    /* unknown native value */
  }
  const flow = (item: Row, token = false) => {
    const sender = addressHash(item.from),
      recipient = addressHash(item.to),
      amount = item.total?.value ?? item.value;
    const tokenId = item.total?.token_id;
    const reverted =
      !token && (item.success === false || item.error || item.error_message);
    const ids = Array.isArray(item.total?.token_ids)
      ? item.total.token_ids
      : [];
    const amounts = Array.isArray(item.total?.values) ? item.total.values : [];
    const nftLink = (id: any) => {
      const text = String(id), label = <bdi title={`#${text}`}>#{text.length > 16 ? `${text.slice(0, 8)}…${text.slice(-6)}` : text}</bdi>;
      return item.token?.address_hash ? <ExplorerLink className="text-link" to={`/token/${item.token.address_hash}/instance/${text}`}>{label}</ExplorerLink> : label;
    };
    return (
      <>
        <div className="asset-flow-route">
          {sender ? <Party value={item.from} props={props}/> : "—"}
          <span role="img" aria-label={props.t("to")}>→</span>
          {recipient ? <Party value={item.to} props={props}/> : "—"}
        </div>
        <dl className="explorer-record-facts">
          <Field label={props.t("Asset")}>
            {token && item.token?.address_hash
              ? props.identity(
                  item.token.address_hash,
                  `/token/${item.token.address_hash}`,
                  item.token.symbol ||
                    item.token.name ||
                    item.token.address_hash,
                )
              : "ETH"}
          </Field>
          <Field label={props.t("Amount")}>
            {ids.length
              ? ids.map((id: any, index: number) => <span key={index}>{index > 0 && " · "}{nftLink(id)}{amounts[index] != null && ` × ${integer(amounts[index])}`}</span>)
              : tokenId != null
                ? <>{nftLink(tokenId)}{amount != null && ` × ${integer(amount)}`}</>
                : token && item.token?.decimals == null
                  ? `${amount == null ? "—" : integer(amount)} ${props.t("base units")}`
                  : <Amount value={amount} decimals={token ? Number(item.token.decimals) : 18} unit={token ? item.token.symbol : "ETH"}/>}
          </Field>
          <Field label={props.t("Type")}>
            {token ? item.token?.type || "—" : item.type || props.t("nativeTransfer")}
          </Field>
          {reverted && (
            <Field label={props.t("Status")}>
              <strong>{props.t("Reverted — no balance movement")}</strong>
              <span>
                {" "}
                · {item.error || item.error_message || props.t("Failed")}
              </span>
            </Field>
          )}
        </dl>
      </>
    );
  };
  return (
    <section className="asset-flows">
      <h2>{props.t("Asset flows")}</h2>
      <p>
        {props.t(
          "Indexed native and token movements are shown separately. Execution fees are displayed in transaction details.",
        )}
      </p>
      {nativeTransfer && from && to && (
        <article className="explorer-record">
          {flow({ from: props.tx.from, to: props.tx.to || props.tx.created_contract, value: props.tx.value })}
        </article>
      )}
      <h3>{props.t("Token transfers")}</h3>
      <List
        props={props}
        endpoint={`/explorer/transactions/${props.id}/token-transfers`}
        fields={["transaction_hash", "timestamp", "block_number"]}
        render={(item) => flow(item, true)}
      />
      <h3>{props.t("Internal transactions")}</h3>
      <List
        props={props}
        endpoint={`/explorer/transactions/${props.id}/internal-transactions`}
        fields={["transaction_hash", "index", "value", "type"]}
        filter={(item) => /[1-9]/.test(String(item.value ?? ""))}
        render={(item) => flow(item)}
      />
    </section>
  );
}

function Names(props: ExplorerPageProps) {
  const [name, setName] = useState(""),
    [query, setQuery] = useState(""),
    [protocol, setProtocol] = useState("");
  const protocols = useData(props, "/names/protocols");
  const addressQuery = /^0x[\da-f]{40}$/i.test(query);
  const q = new URLSearchParams({ only_active: "true" });
  if (query) {
    if (addressQuery) {
      q.set("address", query);
      q.set("resolved_to", "true");
      q.set("owned_by", "true");
    } else q.set("name", query);
  }
  q.set(
    "protocols",
    protocol ||
      protocols.data?.items?.map((item: Row) => item.id).join(",") ||
      "ens",
  );
  return (
    <Page title="Name services" props={props}>
      <p>
        {props.t(
          "Names may be registered on another chain. Address links show the selected Ink network.",
        )}
      </p>
      <form
        className="explorer-search"
        onSubmit={(event) => {
          event.preventDefault();
          const value = name.trim();
          if (!value) return;
          setName(value);
          setQuery(value);
        }}
      >
        <label>
          {props.t("Domain name")} / {props.t("Address")}
          <input
            value={name}
            onChange={(e) => {
              const value = e.target.value;
              setName(value);
              if (!value.trim()) setQuery("");
            }}
            type="search"
            required
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            enterKeyHint="search"
            placeholder="name.eth / 0x…"
            maxLength={250}
          />
        </label>
        <label>
          {props.t("Protocol")}
          <select
            value={protocol}
            onChange={(e) => setProtocol(e.target.value)}
          >
            <option value="">{props.t("All protocols")}</option>
            {protocols.data?.items?.map((item: Row) => (
              <option key={item.id} value={item.id}>
                {item.title}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" disabled={!name.trim()}>{props.t("search")}</button>
      </form>
      {protocols.error && (
        <div role="alert">
          {protocols.error}{" "}
          <button onClick={protocols.retry}>{props.t("retry")}</button>
        </div>
      )}
      {query && <List
        key={q.toString()}
        props={props}
        endpoint={`/names/${addressQuery ? "addresses:lookup" : "domains:lookup"}?${q}`}
        fields={["name", "registration_date", "expiry_date"]}
        render={(item) => (
          <>
            <div className="explorer-record-heading">
              <ExplorerLink
                className="text-link"
                to={`/name-services/domains/${encodeURIComponent(item.name)}?protocol_id=${encodeURIComponent(item.protocol?.id || "")}`}
              >
                {item.name}
              </ExplorerLink>
              <span>{item.protocol?.short_name}</span>
            </div>
            <dl className="explorer-record-facts">
              <Field label={props.t("Resolved address")}>
                {addressHash(item.resolved_address)
                  ? props.identity(
                      addressHash(item.resolved_address),
                      `/address/${addressHash(item.resolved_address)}`,
                    )
                  : "—"}
              </Field>
              <Field label={props.t("Registered")}>
                {date(item.registration_date)}
              </Field>
              <Field label={props.t("Expires")}>{date(item.expiry_date)}</Field>
            </dl>
          </>
        )}
      />}
    </Page>
  );
}

function Domain(props: ExplorerPageProps) {
  const name = props.id!.replace(/^domains\//, "");
  const query =
    new URLSearchParams(location.search).get("protocol_id") ||
    new URLSearchParams(location.search).get("protocols") ||
    "ens";
  const endpoint = `/names/domains/${encodeURIComponent(name)}${query ? `?protocol_id=${encodeURIComponent(query)}` : ""}`;
  const state = useData(props, endpoint),
    item = state.data;
  useDocumentName(item && name);
  return (
    <Page title="Domain details" props={props}>
      <p>
        {props.t(
          "Names may be registered on another chain. Address links show the selected Ink network.",
        )}
      </p>
      <State {...state} t={props.t}>
        <dl className="explorer-detail">
          <Field label={props.t("Domain name")}>{name}</Field>
          <Field label={props.t("Protocol")}>
            {item?.protocol?.title || "—"}
          </Field>
          <Field label={props.t("Resolved address")}>
            {addressHash(item?.resolved_address)
              ? props.identity(
                  addressHash(item.resolved_address),
                  `/address/${addressHash(item.resolved_address)}`,
                )
              : "—"}
          </Field>
          <Field label={props.t("owner")}>
            {addressHash(item?.owner)
              ? props.identity(
                  addressHash(item.owner),
                  `/address/${addressHash(item.owner)}`,
                )
              : "—"}
          </Field>
          <Field label={props.t("Registered")}>
            {date(item?.registration_date)}
          </Field>
          <Field label={props.t("Expires")}>{date(item?.expiry_date)}</Field>
        </dl>
        <details className="raw-metadata">
          <summary>{props.t("metadata")}</summary>
          <pre>{JSON.stringify(item, null, 2)}</pre>
        </details>
      </State>
      <h2>{props.t("Domain history")}</h2>
      <List
        props={props}
        endpoint={`${endpoint.split("?")[0]}/events${query ? `?protocol_id=${encodeURIComponent(query)}` : ""}`}
        fields={["action", "timestamp", "transaction_hash", "block_number"]}
        render={(event) => (
          <>
            <div className="explorer-record-heading">
              <strong>{event.action || event.type || "—"}</strong>
              <time>{date(event.timestamp)}</time>
            </div>
            <details className="raw-metadata">
              <summary>{props.t("metadata")}</summary>
              <pre>{JSON.stringify(event, null, 2)}</pre>
            </details>
          </>
        )}
      />
    </Page>
  );
}

const CompilerVersionSelect = memo(function CompilerVersionSelect({ versions, value, disabled, onChange }: {
  versions: readonly string[];
  value: string;
  disabled: boolean;
  onChange: (version: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const options = useMemo(
    () => expanded ? versions.map(version => <option key={version}>{version}</option>) : null,
    [expanded, versions],
  );
  // Build-info can identify a compiler absent from the advertised catalogue.
  const showCurrentVersion = value !== "" && (!expanded || !versions.includes(value));
  const showVersions = () => {
    // The browser can open its native picker in the default action of this event.
    // Commit all options before then and keep the same select throughout.
    if (!expanded) flushSync(() => setExpanded(true));
  };
  return (
    <select
      required
      value={value}
      disabled={disabled}
      onChange={event => onChange(event.currentTarget.value)}
      onFocus={showVersions}
      onPointerDown={showVersions}
      onKeyDown={showVersions}
      onClick={showVersions}
    >
      {options}
      {showCurrentVersion && <option value={value}>{value}</option>}
    </select>
  );
});

function Verification(props: ExplorerPageProps) {
  const config = useData(
    props,
    "/explorer/smart-contracts/verification/config",
  );
  const [address, setAddress] = useState(
    new URLSearchParams(location.search).get("address") || "",
  );
  const sourceImport = useRef(0);
  useEffect(
    () => () => {
      sourceImport.current++;
    },
    [],
  );
  const [method, setMethod] = useState("standard-input"),
    [optimize, setOptimize] = useState(false),
    [runs, setRuns] = useState("200"),
    [evm, setEvm] = useState("default"),
    [libraries, setLibraries] = useState("{}");
  const [compiler, setCompiler] = useState(""),
    [license, setLicense] = useState("none"),
    [source, setSource] = useState("");
  const [contractName, setContractName] = useState(""),
    [args, setArgs] = useState(""),
    [autodetect, setAutodetect] = useState(true),
    [creation, setCreation] = useState(""),
    [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [job, setJob] = useState<Row>();
  const controller = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => controller.current?.abort(), []);
  // Where the source goes: Sourcify when the index takes no verification. Each service asks for its own fields.
  const toSourcify = config.data?._ink_destination === "sourcify",
    destination = toSourcify ? "Sourcify" : "Blockscout",
    isMetadata = method === "solidity-metadata";
  const isRecipe = ["solidity-hardhat", "solidity-foundry"].includes(method),
    isStandard = [
      "standard-input",
      "vyper-standard-input",
      "solidity-hardhat",
      "solidity-foundry",
    ].includes(method),
    isMulti = ["multi-part", "vyper-multi-part"].includes(method),
    isSourcify = method === "sourcify";
  const inputLanguage = useMemo(() => {
    if (method.startsWith("vyper")) return "Vyper";
    try {
      return JSON.parse(source).language;
    } catch {
      return "Solidity";
    }
  }, [method, source]);
  const compilers: string[] =
    inputLanguage === "Vyper"
      ? config.data?.vyper_compiler_versions || []
      : config.data?.solidity_compiler_versions || [];
  const check = async (ticket: string, signal: AbortSignal) => {
    for (let attempt = 0; attempt < 30 && !signal.aborted; attempt++) {
      const status = await requestJson<Row>(
        `${API}/verification/status/${ticket}`,
        { signal },
      );
      if (signal.aborted) return;
      setJob(status);
      if (status.status !== "pending") return;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          signal.removeEventListener("abort", abort);
          resolve();
        }, 2000);
        const abort = () => {
          clearTimeout(timer);
          resolve();
        };
        signal.addEventListener("abort", abort, { once: true });
      });
    }
  };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError("");
    setJob(undefined);
    let input, linkedLibraries;
    try {
      linkedLibraries = JSON.parse(libraries);
      if (isStandard || isMulti || isMetadata) input = JSON.parse(source);
    } catch {
      setError(props.t("Invalid standard input JSON"));
      return;
    }
    if (
      (isStandard || isMulti) &&
      (!input?.sources || !Object.keys(input.sources).length)
    ) {
      setError(props.t("Include source files in standard input"));
      return;
    }
    if (isMetadata && !input?.metadata) {
      setError(props.t("verificationMetadataInvalid"));
      return;
    }
    if (!/^0x[\da-f]{40}$/i.test(address) || !consent) {
      setError(
        props.t(
          "Confirm source publication and provide a valid contract address",
        ),
      );
      return;
    }
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    try {
      const result = await requestJson<Row>(
        `${API}/verification/submit`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          signal: abort.signal,
          body: JSON.stringify({
            address,
            method: isRecipe ? "standard-input" : method,
            is_optimization_enabled: optimize,
            optimization_runs: runs,
            evm_version: evm,
            libraries: linkedLibraries,
            compiler_version: compiler || compilers[0],
            license_type: license,
            source,
            contract_name: contractName,
            destination: destination.toLowerCase(),
            ...(toSourcify ? { creation_transaction: creation.trim() } : {}),
            constructor_args: args,
            autodetect_constructor_args: autodetect,
            consent,
          }),
        },
        FILTER_TIMEOUT,
      );
      if (!abort.signal.aborted) {
        setJob(result);
        if (result.status === "pending")
          await check(result.ticket, abort.signal);
      }
    } catch (e) {
      if (!abort.signal.aborted)
        setError(props.t(e instanceof Error ? e.message : String(e)));
    } finally {
      if (!abort.signal.aborted) setBusy(false);
    }
  };
  const field = (
    label: string,
    value: string,
    setValue: (value: string) => void,
    required = false,
  ) => (
    <label>
      {props.t(label)}
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        required={required}
        disabled={busy}
      />
    </label>
  );
  const resume = async () => {
    controller.current?.abort();
    const c = new AbortController();
    controller.current = c;
    setBusy(true);
    try {
      await check(job!.ticket, c.signal);
    } catch (e) {
      if (!c.signal.aborted)
        setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (!c.signal.aborted) setBusy(false);
    }
  };
  return (
    <Page title="Verify contract" props={props}>
      <p>
        {props.t(
          "Verify deployed bytecode against its original compiler input. Successful verification publishes the source code.",
        )}
      </p>
      <State {...config} t={props.t}>
        <form className="explorer-form" onSubmit={submit}>
          <p className="verification-destination">
            {props.t(toSourcify ? "verificationToSourcify" : "verificationToBlockscout")}{" "}
            {toSourcify && <a className="text-link" href="https://docs.sourcify.dev/docs/intro/" target="_blank" rel="noreferrer">{props.t("verificationAboutSourcify")}</a>}
          </p>
          {field("Contract address", address, setAddress, true)}
          <label>
            {props.t("Verification method")}
            <select
              value={method}
              disabled={busy}
              onChange={(e) => {
                sourceImport.current++;
                setMethod(e.target.value);
                setSource("");
                setCompiler("");
                setJob(undefined);
                setError("");
              }}
            >
              {[
                ...(config.data?.verification_options || ["standard-input"]),
                ...(config.data?.verification_options?.includes(
                  "standard-input",
                )
                  ? ["solidity-hardhat", "solidity-foundry"]
                  : []),
              ].map((value: string) => (
                <option key={value} value={value}>
                  {props.t(value)}
                </option>
              ))}
            </select>
          </label>
          {isRecipe && (
            <div className="explorer-feedback">
              <p>
                {props.t(
                  "Generate build information with your project’s original compiler settings, then upload its build-info JSON here. The input is extracted without changing compilation settings.",
                )}
              </p>
              <pre>
                {method === "solidity-hardhat"
                  ? "npx hardhat compile\n# artifacts/build-info/*.json"
                  : "forge build --build-info\n# out/build-info/*.json"}
              </pre>
            </div>
          )}
          {isMetadata && (
            <div className="explorer-feedback">
              <p>{props.t("verificationMetadataHelp")}</p>
            </div>
          )}
          {isSourcify ? (
            <p>
              {props.t(
                "Look up existing verified compiler metadata in Sourcify. No source upload is needed.",
              )}
            </p>
          ) : (
            <>
              <label>
                {props.t("Source files")}
                <input
                  type="file"
                  multiple={isMulti || isMetadata}
                  accept={
                    isStandard
                      ? ".json,application/json"
                      : ".sol,.vy,.vyi,.json"
                  }
                  disabled={busy}
                  onChange={async (e) => {
                    const importId = ++sourceImport.current;
                    const files = Array.from(e.target.files || []);
                    if (!files.length) return;
                    if (
                      files.reduce((sum, file) => sum + file.size, 0) >
                      (isRecipe ? 10 : 2) * 1024 * 1024
                    ) {
                      setSource("");
                      setError(props.t("Standard input exceeds 2 MiB"));
                      return;
                    }
                    let text;
                    if (isMetadata) {
                      try {
                        const contents = await Promise.all(files.map(async (file) => [file.webkitRelativePath || file.name, await file.text()] as const));
                        // The compiler's metadata is the one JSON file that names a compilation target.
                        const parsed = contents.filter(([name]) => name.endsWith(".json")).map(([name, content]) => ({ name, value: JSON.parse(content) }));
                        const found = parsed.find(({ value }) => value?.settings?.compilationTarget);
                        if (importId !== sourceImport.current) return;
                        if (!found) throw new Error("No metadata file");
                        setSource(JSON.stringify({ metadata: found.value, files: Object.fromEntries(contents.filter(([name]) => name !== found.name)) }, null, 2));
                        setError("");
                      } catch {
                        if (importId === sourceImport.current) setError(props.t("verificationMetadataInvalid"));
                      }
                      return;
                    }
                    try {
                      text = isMulti
                        ? JSON.stringify(
                            {
                              language: method.startsWith("vyper")
                                ? "Vyper"
                                : "Solidity",
                              sources: Object.fromEntries(
                                await Promise.all(
                                  files.map(async (file) => [
                                    file.webkitRelativePath || file.name,
                                    { content: await file.text() },
                                  ]),
                                ),
                              ),
                              settings: {},
                            },
                            null,
                            2,
                          )
                        : await files[0].text();
                    } catch {
                      if (importId === sourceImport.current)
                        setError(props.t("Unable to read source file"));
                      return;
                    }
                    if (importId !== sourceImport.current) return;
                    let selectedCompiler = "";
                    if (isRecipe) {
                      try {
                        const info = JSON.parse(text);
                        if (!info.input?.sources)
                          throw new Error("Missing compiler input");
                        text = JSON.stringify(info.input, null, 2);
                        selectedCompiler = info.solcLongVersion
                          ? `v${String(info.solcLongVersion).replace(/^v/, "")}`
                          : "";
                      } catch {
                        setError(props.t("Invalid standard input JSON"));
                        return;
                      }
                    }
                    if (new Blob([text]).size > 2 * 1024 * 1024) {
                      setSource("");
                      setError(props.t("Standard input exceeds 2 MiB"));
                      return;
                    }
                    setSource(text);
                    setCompiler(selectedCompiler);
                    setError("");
                  }}
                />
              </label>
              <label>
                {props.t(
                  isMetadata
                    ? "verificationMetadataJson"
                    : isStandard
                    ? "Standard input JSON"
                    : isMulti
                      ? "Source files"
                      : "Source code",
                )}
                <textarea
                  value={source}
                  onChange={(e) => {
                    sourceImport.current++;
                    setSource(e.target.value);
                    setCompiler("");
                  }}
                  required
                  disabled={busy}
                  rows={10}
                  spellCheck={false}
                  maxLength={2 * 1024 * 1024}
                />
              </label>
              {isMulti && (
                <p>
                  {props.t(
                    "File names in sources must preserve the paths used by imports. Edit the JSON above if needed.",
                  )}
                </p>
              )}
              {!isMetadata && <div className="explorer-form-grid">
                <label>
                  {props.t("Compiler version")}
                  {toSourcify && !compilers.length ? <input value={compiler} onChange={(e) => setCompiler(e.target.value.trim())} placeholder="v0.8.28+commit.7893614a" pattern="v[0-9]+\.[0-9]+\.[0-9]+\S*" required disabled={busy} spellCheck={false} />
                  : <CompilerVersionSelect
                    key={inputLanguage === "Vyper" ? "Vyper" : "Solidity"}
                    versions={compilers}
                    value={compiler || compilers[0] || ""}
                    onChange={setCompiler}
                    disabled={busy}
                  />}
                </label>
                {toSourcify ? field("verificationContractName", contractName, setContractName, true) : <label>
                  {props.t("License")}
                  <select
                    value={license}
                    onChange={(e) => setLicense(e.target.value)}
                    disabled={busy}
                  >
                    {Object.keys(config.data?.license_types || { none: 1 }).map(
                      (key) => (
                        <option key={key} value={key}>
                          {licenseNames[key] || (key === "none" ? props.t("Not specified") : key)}
                        </option>
                      ),
                    )}
                  </select>
                </label>}
              </div>}
              {toSourcify ? field("verificationCreation", creation, setCreation) : field("Contract name (optional)", contractName, setContractName)}
              {!isStandard && !isMetadata && (
                <>
                  <label>
                    {props.t("EVM version")}
                    <select
                      value={evm}
                      onChange={(e) => setEvm(e.target.value)}
                      disabled={busy}
                    >
                      {(inputLanguage === "Vyper"
                        ? config.data?.vyper_evm_versions
                        : config.data?.solidity_evm_versions
                      )?.map((version: string) => (
                        <option key={version}>{version}</option>
                      ))}
                    </select>
                  </label>
                  {inputLanguage !== "Vyper" && (
                    <>
                      <label className="explorer-check">
                        <input
                          type="checkbox"
                          checked={optimize}
                          onChange={(e) => setOptimize(e.target.checked)}
                          disabled={busy}
                        />
                        {props.t("Enable optimizer")}
                      </label>
                      {optimize && field("Optimizer runs", runs, setRuns)}
                      <label>
                        {props.t("Linked libraries (JSON name to address)")}
                        <textarea
                          value={libraries}
                          onChange={(e) => setLibraries(e.target.value)}
                          disabled={busy}
                          rows={3}
                        />
                      </label>
                    </>
                  )}
                </>
              )}
              {!toSourcify && <label className="explorer-check">
                <input
                  type="checkbox"
                  checked={autodetect}
                  onChange={(e) => setAutodetect(e.target.checked)}
                  disabled={busy}
                />
                {props.t("Detect constructor arguments automatically")}
              </label>}
              {!toSourcify && !autodetect &&
                field("Constructor arguments (hex)", args, setArgs)}
            </>
          )}
          <label className="explorer-check">
            <input
              type="checkbox"
              required
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
              disabled={busy}
            />
            {props.t(
              toSourcify ? "verificationConsentSourcify" : "I authorize publishing these contract sources for verification.",
            )}
          </label>
          <button className="primary-action" type="submit" disabled={busy}>
            {props.t(
              busy ? "Verification in progress" : "Verify & publish source",
            )}
          </button>
        </form>
        {error && (
          <div role="alert" className="explorer-feedback">
            {error}
          </div>
        )}
        {job && (
          <div role="status" className="explorer-feedback">
            <strong>
              {props.t(
                job.status === "verified"
                  ? "Source verified"
                  : job.status === "failed"
                    ? "Verification failed"
                    : "Verification pending",
              )}
            </strong>
            <p>{props.t(job.message)}</p>
            {job.detail && <p><bdi>{job.detail}</bdi></p>}
            <ExplorerLink
              to={`/address/${job.address}?tab=contract`}
            >
              {props.t("View contract source")}
            </ExplorerLink>
            {!busy && job.status === "pending" && (
              <button onClick={resume}>{props.t("Check result")}</button>
            )}
          </div>
        )}
      </State>
    </Page>
  );
}

function PublicTags(props: ExplorerPageProps) {
  const types = useData(props, "/public-tags/types");
  const [draft, setDraft] = useState({
    requester: "",
    email: "",
    company: "",
    website: "",
    address: new URLSearchParams(location.search).get("address") || "",
    label: "",
    type: "name",
    description: "",
    labelUrl: "",
    iconUrl: "",
    background: "",
    color: "",
    labelDescription: "",
  });
  const [extraLabels, setExtraLabels] = useState<Row[]>([]);
  const formRef = useRef<HTMLFormElement>(null);
  const addLabelRef = useRef<HTMLButtonElement>(null);
  const pendingLabelFocus = useRef<number | "add" | null>(null);
  useLayoutEffect(() => {
    const target = pendingLabelFocus.current;
    if (target === null) return;
    pendingLabelFocus.current = null;
    const control = target === "add"
      ? addLabelRef.current
      : formRef.current?.querySelectorAll("fieldset[data-extra-label]")[target]?.querySelector("input");
    control?.focus();
  }, [extraLabels]);
  const [consent, setConsent] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [result, setResult] = useState<Row>();
  const controller = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => controller.current?.abort(), []);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError("");
    setResult(undefined);
    setBusy(true);
    const c = new AbortController();
    controller.current = c;
    try {
      const value = await requestJson<Row>(`${API}/public-tags/submit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: c.signal,
        body: JSON.stringify({ ...draft, extra_labels: extraLabels, consent }),
      });
      if (!c.signal.aborted) setResult(value);
    } catch (e) {
      if (!c.signal.aborted)
        setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (!c.signal.aborted) setBusy(false);
    }
  };
  const field = (
    key: keyof typeof draft,
    label: string,
    required = false,
    maxLength = 250,
    type = "text",
  ) => (
    <label>
      {props.t(label)}
      <input
        value={draft[key]}
        onChange={(e) => setDraft((old) => ({ ...old, [key]: e.target.value }))}
        type={type}
        required={required}
        maxLength={maxLength}
        disabled={busy}
      />
    </label>
  );
  return (
    <Page title="Submit public tag" props={props}>
      <p>
        {props.t(
          "Proposals are reviewed by this explorer’s operators before public display. Contact details are kept in the private review queue.",
        )}
      </p>
      <State {...types} t={props.t}>
        <form ref={formRef} className="explorer-form" onSubmit={submit}>
          <div className="explorer-form-grid">
            {field("requester", "Your name", true, 100)}
            {field("email", "Email", true, 254, "email")}
          </div>
          <details className="explorer-tools"><summary>{props.t("Company details (optional)")}</summary><div className="explorer-form-grid">
            {field("company", "Company name", false, 150)}
            {field("website", "Company website", false, 500, "url")}
          </div></details>
          {field("address", "Contract or account address", true, 42)}
          {field("label", "Label (35 characters maximum)", true, 35)}
          <label>
            {props.t("Tag type")}
            <select
              value={draft.type}
              onChange={(e) =>
                setDraft((old) => ({ ...old, type: e.target.value }))
              }
              disabled={busy}
            >
              {types.data?.items?.map((type: string) => (
                <option key={type} value={type}>{props.t(`tag:${type}`)}</option>
              ))}
            </select>
          </label>
          <details className="explorer-tools">
            <summary>{props.t("Label appearance and link (optional)")}</summary>
            <div className="explorer-form-grid">
              {field("labelUrl", "Label URL", false, 500, "url")}
              {field("iconUrl", "Label icon URL", false, 500, "url")}
              {field("background", "Background (Hex)", false, 7)}
              {field("color", "Text (Hex)", false, 7)}
              {field(
                "labelDescription",
                "Label description (max 80 characters)",
                false,
                80,
              )}
            </div>
          </details>
          {extraLabels.map((label, index) => (
            <fieldset key={index} data-extra-label>
              <legend>
                {props.t("Additional label")} {index + 2}
              </legend>
              <div className="explorer-form-grid">
                {[
                  ["address", "Contract or account address", 42],
                  ["label", "Label (35 characters maximum)", 35],
                ].map(([key, title, max]) => (
                  <label key={key}>
                    {props.t(String(title))}
                    <input
                      required
                      disabled={busy}
                      value={label[String(key)]}
                      maxLength={Number(max)}
                      onChange={(e) =>
                        setExtraLabels((old) =>
                          old.map((item, i) =>
                            i === index
                              ? { ...item, [String(key)]: e.target.value }
                              : item,
                          ),
                        )
                      }
                    />
                  </label>
                ))}
              </div>
              <label>
                {props.t("Tag type")}
                <select
                  value={label.type}
                  disabled={busy}
                  onChange={(e) =>
                    setExtraLabels((old) =>
                      old.map((item, i) =>
                        i === index ? { ...item, type: e.target.value } : item,
                      ),
                    )
                  }
                >
                  {types.data?.items?.map((type: string) => (
                    <option key={type} value={type}>{props.t(`tag:${type}`)}</option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  pendingLabelFocus.current = extraLabels.length > 1
                    ? Math.min(index, extraLabels.length - 2)
                    : "add";
                  setExtraLabels((old) => old.filter((_, i) => i !== index));
                }}
              >
                {props.t("Remove label")}
              </button>
            </fieldset>
          ))}
          <button
            ref={addLabelRef}
            type="button"
            disabled={busy || extraLabels.length >= 19}
            onClick={() => {
              pendingLabelFocus.current = extraLabels.length;
              setExtraLabels((old) => [
                ...old,
                { address: "", label: "", type: "name" },
              ]);
            }}
          >
            {props.t("Add label")}
          </button>
          <label>
            {props.t("Explain the connection between the address and label")}
            <textarea
              value={draft.description}
              onChange={(e) =>
                setDraft((old) => ({ ...old, description: e.target.value }))
              }
              required
              maxLength={500}
              rows={4}
              disabled={busy}
            />
          </label>
          <label className="explorer-check">
            <input
              type="checkbox"
              required
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
              disabled={busy}
            />
            {props.t(
              "I agree to the review of my contact details and public display of the approved address label.",
            )}
          </label>
          <button className="primary-action" type="submit" disabled={busy}>
            {props.t(busy ? "Submitting request" : "Send request")}
          </button>
        </form>
        {error && (
          <div className="explorer-feedback" role="alert">
            {error}
          </div>
        )}
        {result && (
          <div className="explorer-feedback" role="status">
            <strong>{props.t("Request received; awaiting review")}</strong>
            <p>
              {labelled(props.t("Reference"))}{result.id}
            </p>
            <ExplorerLink to={`/address/${draft.address}`}>
              {props.t("View address")}
            </ExplorerLink>
          </div>
        )}
      </State>
    </Page>
  );
}

export default function ExplorerPages(props: ExplorerPageProps) {
  if (props.page === "stats") return <Statistics {...props} />;
  if (props.page === "accounts") return <Accounts {...props} />;
  if (props.page === "batches")
    return props.id ? <Batch {...props} /> : <Batches {...props} />;
  if (props.page === "dispute-games") return <Games {...props} />;
  if (props.page === "gas-tracker") return <GasTracker {...props} />;
  if (props.page === "op") return <Operation {...props} />;
  if (props.page === "name-services")
    return props.id ? <Domain {...props} /> : <Names {...props} />;
  if (props.page === "apps") return <Apps {...props} />;
  if (props.page === "contract-verification")
    return <Verification {...props} />;
  if (props.page === "public-tags" && props.id === "submit")
    return <PublicTags {...props} />;
  return (
    <Page title="Explorer tools" props={props}>
      <ExplorerDirectory {...props} />
    </Page>
  );
}
