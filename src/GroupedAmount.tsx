import { Fragment } from "react";

/** A very long number wraps between two groups of digits, never inside one. */
export default function GroupedAmount({ text }: { text: string }) {
  if (text.length <= 16) return text;
  return text.split(/(?<=\d[,.\s٬])(?=\d{3}(?:\D|$))/u).map((part, index) => <Fragment key={index}>{index > 0 && <wbr/>}{part}</Fragment>);
}
