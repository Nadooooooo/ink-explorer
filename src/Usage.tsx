// The public /usage page: request totals of the explorer, its data API and its public RPC, by period.
import { Fragment, useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { ChevronDown, Code2 } from "lucide-react";
import { API } from "./network";
import { requestJson } from "./api-request";
import { ExplorerLink } from "./ExplorerLink";
import { Info } from "./Info";
import { observePageResource } from "./page-resource";
import ErrorState from "./ErrorState";
import type { Locale } from "./i18n";
import { readUsageReport, usageKinds, usageRanges, usageReaders, usageScale, usageShare, usageSlots, type UsageKind, type UsageRange, type UsageReport, type UsageRow } from "./usage-data";

type Translate = (key: string) => string;
const kindLabels: Record<UsageKind, string> = { rpc: "usageRpc", api: "usageApi", pages: "usagePages", other: "usageOther" };
const rangeLabels: Record<UsageRange, string> = { "24h": "usage24h", "7d": "usage7d", "30d": "usage30d", "90d": "usage90d" };
const routeLabels: Record<string, string> = {
  home: "explorerHome", search: "search", blocks: "blocks", block: "block", transactions: "transactions", transaction: "usageTransaction", address: "Address", tokens: "tokens", token: "Token", nft: "nftInstance",
  pools: "pools", pool: "pool", contracts: "contracts", analytics: "Chain stats", stats: "All statistics", advanced: "Explorer tools", developers: "Developer API", network: "network", usage: "usageTitle", accounts: "Top accounts",
  "internal-txs": "Internal transactions", "token-transfers": "Token transfers", deposits: "L1 → L2 deposits", withdrawals: "L2 → L1 withdrawals", batches: "Transaction batches", "dispute-games": "Dispute games",
  ops: "User operations", op: "User operation", "name-services": "Name services", "gas-tracker": "Gas tracker", apps: "Ink ecosystem", "contract-verification": "Verify contract", "public-tags": "Submit public tag", approvals: "approvalsTitle",
};
/** A robot keeps the name of its owner; two groups gather the rest. */
const robotLabels: Record<string, string> = { named: "usageRobotNamed", unnamed: "usageRobotUnnamed" };

function UsageChart({ data, t, locale }: { data: UsageReport; t: Translate; locale: Locale }) {
  const [selected, setSelected] = useState<number | null>(null), plot = useRef<HTMLDivElement>(null), description = useId();
  const slots = usageSlots[data.range], empty = slots - data.points.length, hourly = data.step === "hour";
  const top = usageScale(Math.max(0, ...data.points.map(usageReaders)));
  const number = new Intl.NumberFormat(locale), short = new Intl.NumberFormat(locale, { notation: top >= 10_000 ? "compact" : "standard" });
  const tick = new Intl.DateTimeFormat(locale, hourly ? { hour: "numeric", minute: "2-digit" } : { day: "numeric", month: "short", timeZone: "UTC" });
  const full = new Intl.DateTimeFormat(locale, hourly ? { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" } : { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const step = hourly ? 3_600_000 : 86_400_000, last = Date.parse(data.points.at(-1)!.at), timeOf = (slot: number) => last - (slots - 1 - slot) * step;
  const spacing = slots === 7 ? 3 : slots / 6;
  const point = selected === null ? undefined : data.points[selected];
  const separated = data.robotsSince && data.period.mixed > 0 && new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(Date.parse(data.robotsSince));
  // Pages counted with the robots only: how many people opened is unknown, not zero.
  const shown = (row: UsageReport["points"][number], kind: UsageKind) => kind === "pages" && !row.pages && row.mixed > 0 ? "—" : number.format(row[kind]);
  useEffect(() => setSelected(null), [data.range]);
  useEffect(() => {
    if (selected === null) return;
    const outside = (event: PointerEvent) => { if (!plot.current?.contains(event.target as Node)) setSelected(null); };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [selected]);
  const move = (event: KeyboardEvent) => {
    const end = data.points.length - 1, from = selected ?? end;
    const next = { ArrowLeft: Math.max(0, selected === null ? end : from - 1), ArrowRight: Math.min(end, from + 1), Home: 0, End: end }[event.key];
    if (event.key === "Escape") setSelected(null);
    else if (next === undefined) return;
    else setSelected(next);
    event.preventDefault();
  };
  return <section className="usage-panel">
    <div className="usage-panel-heading"><div><h2>{t("usageByTime")}</h2><p id={description}>{t(hourly ? "usageHourly" : "usageDaily")} · {t("usagePartial")}</p>
      {separated && <p>{t("usageMixed").replace("{date}", separated).replace("{count}", number.format(data.period.mixed))}</p>}</div>
      <ul className="usage-legend">{usageKinds.map(kind => <li key={kind}><i className={`usage-${kind}`} aria-hidden="true"/>{t(kindLabels[kind])}</li>)}</ul></div>
    <div className="usage-chart" dir="ltr">
      <div className="usage-scale" aria-hidden="true"><span>{short.format(top)}</span><span>{short.format(top / 2)}</span><span>0</span></div>
      <div ref={plot} className="usage-plot" role="group" tabIndex={0} aria-label={t("usageByTime")} aria-describedby={description} onKeyDown={move} onBlur={() => setSelected(null)} onPointerLeave={event => { if (event.pointerType === "mouse") setSelected(null); }}>
        <div className="usage-bars">
          {Array.from({ length: slots }, (_, slot) => {
            const index = slot - empty, bar = data.points[index];
            if (!bar) return <span key={slot}/>;
            return <span key={slot} data-selected={selected === index || undefined} onPointerEnter={event => { if (event.pointerType === "mouse") setSelected(index); }} onClick={() => setSelected(index)}>
              <span className="usage-bar" style={{ height: `${usageReaders(bar) / top * 100}%` }}>{[...usageKinds].reverse().map(kind => bar[kind] > 0 && <i key={kind} className={`usage-${kind}`} style={{ flexGrow: bar[kind] }}/>)}</span>
            </span>;
          })}
        </div>
        {point && <div className="usage-tooltip" data-side={selected! + empty < slots / 2 ? "end" : "start"} style={{ "--usage-at": `${(selected! + empty < slots / 2 ? selected! + empty + 1 : slots - selected! - empty) / slots * 100}%` } as CSSProperties} dir={locale === "ar" ? "rtl" : "ltr"}>
          <p>{full.format(Date.parse(point.at))}</p><strong>{number.format(usageReaders(point))}</strong> <span>{t("usageRequests")}</span>
          <ul>{usageKinds.map(kind => <li key={kind}><i className={`usage-${kind}`} aria-hidden="true"/><b>{shown(point, kind)}</b> {t(kindLabels[kind])}</li>)}</ul>
        </div>}
        <p className="sr-only" role="status">{point && `${full.format(Date.parse(point.at))} · ${number.format(usageReaders(point))} ${t("usageRequests")}`}</p>
      </div>
      <div className="usage-times" data-many={slots > 7 || undefined} aria-hidden="true">{Array.from({ length: slots }, (_, slot) => (slots - 1 - slot) % spacing === 0 && <span key={slot} style={{ left: `${(slot + .5) / slots * 100}%` }}>{tick.format(timeOf(slot))}</span>)}</div>
    </div>
    <details className="usage-table"><summary>{t("usageTable")}<ChevronDown size={18} aria-hidden="true"/></summary><div tabIndex={0} role="region" aria-label={t("usageTable")}><table>
      <thead><tr><th scope="col">{t(hourly ? "usageTime" : "Date")}</th><th scope="col">{t("usageRequests")}</th>{usageKinds.map(kind => <th scope="col" key={kind}>{t(kindLabels[kind])}</th>)}<th scope="col">{t("usageCalls")}</th><th scope="col">{t("usageRobots")}</th></tr></thead>
      <tbody>{[...data.points].reverse().map(row => <tr key={row.at}><th scope="row">{full.format(Date.parse(row.at))}</th><td>{number.format(usageReaders(row))}</td>{usageKinds.map(kind => <td key={kind}>{shown(row, kind)}</td>)}<td>{number.format(row.calls)}</td><td>{!row.robots && row.mixed > 0 ? "—" : number.format(row.robots)}</td></tr>)}</tbody>
    </table></div></details>
  </section>;
}

function UsageTop({ title, note, rows, label, code = false, locale, t }: { title: string; note?: string; rows: UsageRow[]; label: (name: string) => string; code?: boolean; locale: Locale; t: Translate }) {
  const number = new Intl.NumberFormat(locale), most = Math.max(1, ...rows.map(row => row.requests));
  return <section className="usage-panel usage-top"><h2>{title}</h2>{note && <p className="usage-empty">{note}</p>}
    {rows.length ? <ol>{rows.map(row => <li key={row.name}><span>{code && row.name !== "other" ? <code dir="ltr">{label(row.name).split(/(?<=\/)/).map((part, index) => <Fragment key={index}>{part}<wbr/></Fragment>)}</code> : label(row.name)}</span><strong>{number.format(row.requests)}</strong><i aria-hidden="true"><b style={{ width: `${row.requests / most * 100}%` }}/></i></li>)}</ol> : <p className="usage-empty">{t("usageEmpty")}</p>}
  </section>;
}

export default function Usage({ t, locale }: { t: Translate; locale: Locale }) {
  const [range, setRange] = useState<UsageRange>("24h"), [report, setReport] = useState<UsageReport>(), [error, setError] = useState(""), [retry, setRetry] = useState(0);
  useEffect(() => observePageResource({
    interval: 15_000,
    onStart: () => {},
    load: async signal => readUsageReport(await requestJson(`${API}/usage?range=${range}`, { signal }, 12_000), range),
    onValue: value => { setReport(value); setError(""); },
    // No record is missing here: a host without counters has no such route.
    onError: problem => setError(problem instanceof Error && problem.message !== "recordNotFound" ? problem.message : "Data source unavailable"),
  }), [range, retry]);
  // Figures of the previous range stay while the next one loads, never under its name once it failed.
  const data = error && report?.range !== range ? undefined : report;
  const number = new Intl.NumberFormat(locale), percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 });
  const date = (value: string) => new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric" }).format(Date.parse(value));
  const fill = (key: string, values: Record<string, string>) => t(key).replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? "");
  const period = data?.period, speed = period?.responseMs.most, answered = period ? period.rpc + period.api + period.pages + period.robots + period.mixed : 0;
  const time = (ms: number) => new Intl.NumberFormat(locale, { style: "unit", unit: ms < 1_000 ? "millisecond" : "second", unitDisplay: "short" }).format(ms < 1_000 ? ms : ms / 1_000);
  const waiting = <span className="pending-value" role="img" aria-label={t("loadingRecords")}/>;
  const tiles: [string, string | undefined, string?][] = [
    ["usageRequests", period && number.format(usageReaders(period)), data?.robotsSince && t("usageNotesRobots")],
    ["usageCalls", period && number.format(period.calls), t("usageCallsHelp")],
    ["usageSpeed", period && (speed ? `≤ ${time(speed)}` : answered ? `> ${time(10_000)}` : "—"), t("usageSpeedHelp")],
    ["usageSuccess", period && (period.requests ? percent.format(usageShare(period.requests - period.failures, period.requests)) : "—"), period && fill("usageSuccessHelp", { count: number.format(period.limited) })],
  ];
  return <div className="usage-page">
    <div className="stats-heading"><h1>{t("usageTitle")}</h1><ExplorerLink className="stats-gas-link" to="/developers"><Code2 size={18} aria-hidden="true"/><span>{t("Developer API")}</span></ExplorerLink></div>
    <p className="usage-intro">{t("usageIntro")}</p>
    <div className="usage-toolbar">
      <label className="chart-range"><span className="sr-only">{t("chartTimeframe")}</span><select value={range} onChange={event => setRange(event.target.value as UsageRange)}>{usageRanges.map(value => <option key={value} value={value}>{t(rangeLabels[value])}</option>)}</select><ChevronDown size={14} aria-hidden="true"/></label>
      {(report || !error) && <p className="usage-now" aria-hidden={!report || undefined}><span>{fill("usageNow", { count: number.format((report?.live.requestsLastMinute ?? 0) - (report?.live.robotsLastMinute ?? 0)) })}</span>{report?.robotsSince && <span>{fill("usageRobotsNow", { count: number.format(report?.live.robotsLastMinute ?? 0) })}</span>}<span>{fill("usageLive", { count: number.format(report?.live.connections ?? 0) })}</span></p>}
    </div>
    {error && <ErrorState t={t} error={error} onRetry={() => { setError(""); setRetry(value => value + 1); }}/>}
    {(data || !error) && <div className="usage-results" data-updating={Boolean(data && data.range !== range) || undefined} aria-busy={!data && !error}>
      <section className="stats-counters" aria-label={t("usageTitle")}>{tiles.map(([label, value, help], index) => <article key={label} className={index ? "" : "featured-counter"}><div><span>{t(label)}</span>{help && <Info label={t(label)}>{help}</Info>}</div><strong><span>{value ?? waiting}</span></strong></article>)}</section>
      {data && (data.points.some(usageReaders) ? <UsageChart data={data} t={t} locale={locale}/> : <section className="usage-panel"><p className="usage-empty">{t("usageEmpty")}</p></section>)}
      {data && <div className="usage-tops">
        <UsageTop title={t("usageMethods")} rows={data.top.methods} code label={name => name === "other" ? t("Other") : name} locale={locale} t={t}/>
        <UsageTop title={t("usageEndpoints")} rows={data.top.endpoints} code label={name => name === "other" ? t("Other") : name} locale={locale} t={t}/>
        <UsageTop title={t("usageRoutes")} rows={data.top.routes} label={name => t(routeLabels[name] || name)} locale={locale} t={t}/>
        {data.robotsSince && <UsageTop title={t("usageRobotsTitle")} note={fill("usageRobotsApart", { count: number.format(data.period.robots) })} rows={data.top.robots ?? []} label={name => t(robotLabels[name] ?? name)} locale={locale} t={t}/>}
      </div>}
      {data && <section className="usage-panel usage-notes"><h2>{t("usageNotes")}</h2>
        <p><strong>{fill("usageTotal", { count: number.format(data.allTime.requests), date: date(data.since) })}</strong></p>
        {data.earlier && <p>{fill("usageEarlier", { count: number.format(data.earlier.requests), from: date(data.earlier.from), to: date(data.earlier.to) })}</p>}
        {data.period.service > 0 && <p>{fill("usageService", { share: percent.format(usageShare(data.period.service, usageReaders(data.period))) })}</p>}
        <p>{t("usageNotesCount")}</p>{data.robotsSince && <p>{t("usageNotesRobots")}</p>}<p>{t("usageNotesPrivacy")}</p>
      </section>}
    </div>}
  </div>;
}
