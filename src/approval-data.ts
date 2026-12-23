import { Interface, ZeroAddress, formatUnits } from "ethers";
export type Approval = {
  key: string; kind: "erc20" | "erc721" | "operator"; token: string; spender: string;
  tokenId?: string;
  /** Null for an allowance read from the chain without the event that granted it. */
  block: number | null; logIndex: number | null; transactionHash: string | null;
  active?: boolean | null; standard?: string; amount?: string; symbol?: string; decimals?: number; error?: string;
};
export const revokeAbi = new Interface([
  "function approve(address,uint256)", "function setApprovalForAll(address,bool)",
]);
export function revokeData(item: Approval) {
  if (!item.active || item.standard === "unknown") throw new Error("approvalStateUnavailable");
  if (item.kind === "operator") return revokeAbi.encodeFunctionData("setApprovalForAll", [item.spender, false]);
  return revokeAbi.encodeFunctionData("approve", item.kind === "erc721" ? [ZeroAddress, BigInt(item.tokenId!)] : [item.spender, 0n]);
}
export function approvalAmount(item: Approval, unlimited: string, raw: string, locale = "en") {
  if (item.amount === undefined) return "—";
  // Spending lowers an unlimited allowance a little; no token supply comes near half the range.
  if (BigInt(item.amount) >= 2n ** 255n) return unlimited;
  const [whole, fraction] = (item.decimals === undefined ? item.amount : formatUnits(item.amount, item.decimals)).split(".");
  const separator = fraction && Number(fraction) ? new Intl.NumberFormat(locale).formatToParts(1.1).find(part => part.type === "decimal")?.value || "." : "";
  return `${BigInt(whole).toLocaleString(locale)}${separator && separator + fraction} ${item.decimals === undefined ? raw : item.symbol || ""}`.trim();
}
