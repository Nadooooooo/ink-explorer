// Tells a reader where the values come from and whether each source answers: one quiet line at
// the foot of every page while the index is closed, and the whole answer on the network page.
import { Database, Server, Unplug } from "lucide-react";
import { ExplorerLink } from "./ExplorerLink";
import { indexClosed, useDataSources } from "./data-sources";
import { API } from "./network";

type Translate = (key: string) => string;

export function IndexFootnote({ t }: { t: Translate }) {
  const sources = useDataSources(`${API}/sources`);
  // Without our own node the sentence would be false; the footer already tells that outage.
  if (!indexClosed(sources) || !sources?.node.synced) return null;
  return <div className="footer-sources">
    <Unplug aria-hidden="true"/>
    <p>{t("indexFooter")} <ExplorerLink to="/network">{t("Data sources")}</ExplorerLink></p>
  </div>;
}

export function SourcesPanel({ t, locale }: { t: Translate; locale: string }) {
  const sources = useDataSources(`${API}/sources`), index = sources?.index, closed = indexClosed(sources);
  const since = index?.since && new Date(index.since).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
  const note = !closed ? "" : index?.reason === "credits" ? t("sourceIndexCredits") : since ? t("sourceIndexSince").replace("{date}", since) : "";
  const status = (ok: boolean) => <span className={`status ${ok ? "ok" : "idle"}`}><i/>{t(ok ? "Available" : "Unavailable")}</span>;
  return <section className="data-sources">
    <h2>{t("sourcesHeading")}</h2>
    <dl>
      <div>
        <dt><Server aria-hidden="true"/>{t("sourceOwnNode")}</dt>
        <dd><p>{t("sourceOwnNodeNote")}</p>{sources ? status(sources.node.synced) : <span className="status">N/A</span>}</dd>
      </div>
      <div>
        <dt><Database aria-hidden="true"/>{t("sourceIndexName")}</dt>
        <dd><p>{t("sourceIndexNote")}{note && <small>{note}</small>}</p>
          {!index ? <span className="status">N/A</span> : index.state === "unknown" ? <span className="status">{t("sourceIndexUnknown")}</span> : status(!closed)}</dd>
      </div>
    </dl>
  </section>;
}
