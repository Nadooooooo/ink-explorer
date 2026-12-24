// The error block shared by every page section: a missing record is told apart from an outage,
// and both from a section whose only source, the index, is closed to this explorer.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { CircleDot, RefreshCw, SearchX, Unplug } from "lucide-react";
import { getIndexRefusal, subscribeIndexRefusal } from "./api-request";
import { indexClosed, readSources, useDataSources } from "./data-sources";
import { API, network } from "./network";

type Translate = (key: string) => string;
type Props = {
  t: Translate; error: string; onRetry?: () => void;
  /** One line instead of a block, when only the index knows the section. Left out, the page decides: see IndexClosed. */
  compact?: boolean;
};

/** Is this error (a message key, its translation, or several joined ones) the closed index? */
export const isIndexUnavailable = (error: string, t: Translate) =>
  error.split(" · ").some(part => part === "indexUnavailable" || part === t("indexUnavailable"));

// One block for every failed read. A missing record is not an outage, and an
// outage needs no second sentence. `error` is a message key or its translation.
export default function ErrorState({ t, error, onRetry, compact }: Props) {
  if (isIndexUnavailable(error, t)) return <IndexClosed t={t} onRetry={onRetry} compact={compact}/>;
  const is = (...keys: string[]) => keys.some(key => error === key || error === t(key));
  const missing = is("recordNotFound");
  const detail = missing ? t("recordNotFoundHint") : is("Data source unavailable", "unavailable") ? "" : t(error);
  return (
    <div className={missing ? "error-state record-missing" : "error-state"} role="alert">
      {missing ? <SearchX aria-hidden="true" /> : <CircleDot aria-hidden="true" />}
      <div>
        <strong>{missing ? t("recordNotFoundOn").replace("{network}", network.name) : t("unavailable")}</strong>
        {detail && <p>{detail}</p>}
        {onRetry && <button type="button" onClick={onRetry}>
          <RefreshCw aria-hidden="true" /> {t("retry")}
        </button>}
      </div>
    </div>
  );
}

// The sections of the page that wait for the index. In the order of the document, the first one that
// is not a single line explains the closure, and it carries the only button: one look answers for all.
type Section = { compact: boolean; retry?: () => void; tell: (place: Place) => void };
type Place = { explains: boolean; leads: boolean };
const waiting = new Map<HTMLElement, Section>();
function arrange() {
  const order = [...waiting].sort(([a], [b]) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  const first = order.find(([, section]) => !section.compact), leader = first ?? order[0];
  order.forEach(entry => entry[1].tell({ explains: entry === first, leads: entry === leader }));
}

// The section is drawn again after each look, so the time of the look is kept outside of it.
let lookedAt = 0;
const LOOK_SHOWN = 60_000;
const sourcesUrl = `${API}/sources`;
/** Every waiting section asks again. The status is read too: it makes the server look at the index itself. */
function lookAgain() {
  lookedAt = Date.now();
  waiting.forEach(section => section.retry?.());
  void readSources(sourcesUrl, 0).then(() => setTimeout(() => void readSources(sourcesUrl, 0), 3_000));
}

/**
 * The first section of a page that needs the closed index explains it; the next ones say it in one
 * line. The same fact is told once, whatever the page and the order in which its sections answer.
 */
function IndexClosed({ t, onRetry, compact = false }: { t: Translate; onRetry?: () => void; compact?: boolean }) {
  const element = useRef<HTMLDivElement>(null), retry = useRef(onRetry);
  const [{ explains, leads }, setPlace] = useState<Place>({ explains: !compact, leads: true });
  const reason = useSyncExternalStore(subscribeIndexRefusal, getIndexRefusal)?.reason;
  const sources = useDataSources(sourcesUrl), open = sources?.index.state === "open", closed = indexClosed(sources), wasClosed = useRef(closed);
  useLayoutEffect(() => { retry.current = onRetry; });
  useLayoutEffect(() => {
    const own = element.current;
    if (!own) return;
    waiting.set(own, { compact, retry: () => retry.current?.(), tell: setPlace }); arrange();
    return () => { waiting.delete(own); arrange(); };
  }, [compact]);
  // The index opened while the section waited: it reads its list without being asked. Most readers wait
  // for the index themselves (recovery.ts): only a section still here after a moment asks.
  useEffect(() => {
    const opened = open && wasClosed.current;
    if (open || closed) wasClosed.current = closed;
    if (!opened) return;
    const timer = setTimeout(() => retry.current?.(), 2_500);
    return () => clearTimeout(timer);
  }, [open, closed]);
  const cause = t(reason === "credits" ? "indexUnavailableCredits" : reason === "busy" ? "indexUnavailableBusy" : "indexUnavailable");
  // Nothing a reader does opens the index: the button looks at it again, and says when it did.
  const looked = Date.now() - lookedAt < LOOK_SHOWN && reason !== "busy" ? new Date(lookedAt).toLocaleTimeString(document.documentElement.lang, { timeStyle: "short" }) : "";
  const button = onRetry && leads && <button type="button" onClick={lookAgain}><RefreshCw aria-hidden="true" /> {t(reason === "busy" ? "retry" : "indexCheckAgain")}</button>;
  const note = looked && leads && <small>{t("indexChecked").replace("{time}", looked)}</small>;
  if (!explains) return (
    <div ref={element} className="error-state index-closed compact" role="status">
      <Unplug aria-hidden="true" />
      <p>{reason === "credits" || reason === "busy" ? cause : t("indexUnavailableShort")}{note}</p>
      {button}
    </div>
  );
  // Our own node is praised only while it follows the chain.
  const nodeCurrent = !sources || sources.node.synced;
  return (
    <div ref={element} className="error-state index-closed" role="status">
      <Unplug aria-hidden="true" />
      <div>
        <strong>{t("indexUnavailableTitle")}</strong>
        <p>{cause}{nodeCurrent && <> {t("indexUnavailableNode")}</>}</p>
        {(button || note) && <div className="index-look">{button}{note}</div>}
      </div>
    </div>
  );
}
