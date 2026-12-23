// The error block shared by every page section: a missing record is told apart from an outage,
// and both from a section whose only source, the index, is closed to this explorer.
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { CircleDot, RefreshCw, SearchX, Unplug } from "lucide-react";
import { getIndexRefusal, subscribeIndexRefusal } from "./api-request";
import { useDataSources } from "./data-sources";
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

// The sections of the page that wait for the index, in the order of the document.
const waiting = new Map<HTMLElement, (first: boolean) => void>();
function arrange() {
  const [first] = [...waiting.keys()].sort((a, b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  waiting.forEach((tell, element) => tell(element === first));
}

/**
 * The first section of a page that needs the closed index explains it; the next ones say it in one
 * line. The same fact is told once, whatever the page and the order in which its sections answer.
 */
function IndexClosed({ t, onRetry, compact }: { t: Translate; onRetry?: () => void; compact?: boolean }) {
  const element = useRef<HTMLDivElement>(null), [first, setFirst] = useState(true);
  const reason = useSyncExternalStore(subscribeIndexRefusal, getIndexRefusal)?.reason;
  const sources = useDataSources(`${API}/sources`);
  useLayoutEffect(() => {
    const own = element.current;
    if (compact || !own) return;
    waiting.set(own, setFirst); arrange();
    return () => { waiting.delete(own); arrange(); };
  }, [compact]);
  const cause = t(reason === "credits" ? "indexUnavailableCredits" : reason === "busy" ? "indexUnavailableBusy" : "indexUnavailable");
  const retry = onRetry && <button type="button" onClick={onRetry}><RefreshCw aria-hidden="true" /> {t("retry")}</button>;
  if (compact || !first) return (
    <div ref={element} className="error-state index-closed compact" role="status">
      <Unplug aria-hidden="true" />
      <p>{reason === "credits" || reason === "busy" ? cause : t("indexUnavailableShort")}</p>
      {retry}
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
        {retry}
      </div>
    </div>
  );
}
