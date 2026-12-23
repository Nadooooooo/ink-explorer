// Messages about where a value comes from (our node, the index) and what a page shows when the
// index is closed. Each file under source-copy/ belongs to one group of pages.
import type { Locale } from "./i18n";
import { chainSourceCopy } from "./source-copy/chain";
import { transactionsSourceCopy } from "./source-copy/transactions";
import { addressesSourceCopy } from "./source-copy/addresses";
import { tokensSourceCopy } from "./source-copy/tokens";
import { contractsSourceCopy } from "./source-copy/contracts";
import { statesSourceCopy } from "./source-copy/states";

const locales = ["en", "zh", "hi", "es", "fr", "ar", "bn", "pt", "ru", "ja"] as const;
const parts = [chainSourceCopy, transactionsSourceCopy, addressesSourceCopy, tokensSourceCopy, contractsSourceCopy, statesSourceCopy];

export const sourceCopy = Object.fromEntries(locales.map(locale => [locale, Object.assign({}, ...parts.map(part => part[locale]))])) as Record<Locale, Record<string, string>>;
