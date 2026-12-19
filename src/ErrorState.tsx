// The error block shared by every page section: a missing record is told apart from an outage,
// and an outage offers a retry.
import { CircleDot, RefreshCw, SearchX } from "lucide-react";
import { network } from "./network";

type Props = { t: (key: string) => string; error: string; onRetry?: () => void };

// One block for every failed read. A missing record is not an outage, and an
// outage needs no second sentence. `error` is a message key or its translation.
export default function ErrorState({ t, error, onRetry }: Props) {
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
