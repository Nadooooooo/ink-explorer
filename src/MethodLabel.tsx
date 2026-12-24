// The method of a call, the same in every list and on the record's own page.
import { formatMessage, message, type Locale } from "./i18n";
import { isSelector, methodName, methodSignature } from "./method-names";

// The index gives a category when a transaction calls no function.
const categories: Record<string, string> = {
  contract_call: "contractCall", contract_interaction: "contractCall", "contract call": "contractCall",
  contract_creation: "contractCreation", coin_transfer: "nativeTransfer", token_transfer: "token transfer",
};

export function MethodLabel({ value, locale }: { value: string; locale: Locale }) {
  if (isSelector(value)) {
    const signature = methodSignature(value);
    // Four raw bytes are not a name: they look different, and the hint says what they are.
    return signature ? <span className="method" title={`${signature} · ${value}`}>{methodName(value)}</span>
      : <span className="method method-selector" title={formatMessage(locale, "methodSelectorUnknown", { selector: value })}>{value}</span>;
  }
  const text = Object.hasOwn(categories, value) ? message(locale, categories[value]) : value.replaceAll("_", " ");
  return <span className="method" title={text}>{text}</span>;
}
