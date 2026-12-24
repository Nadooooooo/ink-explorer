// Messages about where a value comes from (our node, the index) and what a page shows when the
// index is closed. Each file under source-messages/ belongs to one group of pages.
import type { Locale } from "./i18n";
import { chainSourceCopy } from "./source-messages/chain";
import { transactionsSourceCopy } from "./source-messages/transactions";
import { addressesSourceCopy } from "./source-messages/addresses";
import { tokensSourceCopy } from "./source-messages/tokens";
import { contractsSourceCopy } from "./source-messages/contracts";
import { statesSourceCopy } from "./source-messages/states";
import { listsSourceCopy } from "./source-messages/lists";
import { recordsSourceCopy } from "./source-messages/records";
import { shellSourceCopy } from "./source-messages/shell";

const locales = ["en", "zh", "hi", "es", "fr", "ar", "bn", "pt", "ru", "ja"] as const;
const parts = [chainSourceCopy, transactionsSourceCopy, addressesSourceCopy, tokensSourceCopy, contractsSourceCopy, statesSourceCopy, listsSourceCopy, recordsSourceCopy, shellSourceCopy];

export const sourceCopy = Object.fromEntries(locales.map(locale => [locale, Object.assign({}, ...parts.map(part => part[locale]))])) as Record<Locale, Record<string, string>>;
