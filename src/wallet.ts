import { useEffect, useRef, useState } from "react";
import { toQuantity } from "ethers";
import { network, networkPath } from "./network";

export type Provider = {
  request: (args: { method: string; params?: unknown[] }) => Promise<any>;
  on?: (name: "accountsChanged" | "chainChanged" | "disconnect", listener: (...args: any[]) => void) => void;
  removeListener?: (name: "accountsChanged" | "chainChanged" | "disconnect", listener: (...args: any[]) => void) => void;
  disconnect?: () => Promise<void>;
};
export type Wallet = { provider: Provider; account: string; chain: number; kind?: "browser" | "walletconnect" };

/** Every message of an error and of the errors it wraps: wallets nest the reason at different depths. */
function reasons(error: any): { code?: unknown; message: string }[] {
  const found: { code?: unknown; message: string }[] = [];
  for (const value of [error, error?.data, error?.data?.originalError, error?.cause, error?.error])
    if (value && typeof value === "object") found.push({ code: value.code, message: typeof value.message === "string" ? value.message : "" });
  return found;
}
/** 4902 is the agreed code; MetaMask on phones wraps it, and some wallets only say it in words. */
const unknownChain = (error: unknown) => reasons(error).some(({ code, message }) => code === 4902 || /unrecognized chain|unknown chain|chain .*not (?:been )?added|wallet_addEthereumChain/i.test(message));
const ownMessage = /^(?:wallet[A-Z]\w+|invalidApiResponse|requestFailed)$/;
/** The key of the text to show when a connection fails. The wallet's own words are in one language and rarely help. */
export function walletErrorKey(error: unknown): string {
  const all = reasons(error);
  // 5000 to 5002 are the refusals of WalletConnect, whose client keeps only the words.
  if (all.some(({ code }) => code === 4001 || code === "ACTION_REJECTED" || code === 5000 || code === 5001 || code === 5002)
    || all.some(({ message }) => /^user (?:rejected|disapproved)/i.test(message))) return "walletRejected";
  if (all.some(({ code }) => code === -32002)) return "walletPending";
  const own = all.find(({ message }) => ownMessage.test(message));
  return own ? own.message : "walletFailed";
}
/** Some wallets answer the switch before they have made it: give the new network a moment to show. */
async function readChain(provider: Provider): Promise<number> {
  for (let attempt = 0; ; attempt++) {
    const chain = Number(await provider.request({ method: "eth_chainId" }));
    if (chain === network.chainId || attempt >= 10) return chain;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
}

export async function selectWallet(provider: Provider, kind: Wallet["kind"] = "browser"): Promise<Wallet> {
  await provider.request({ method: "eth_requestAccounts" });
  if (Number(await provider.request({ method: "eth_chainId" })) !== network.chainId) {
    try {
      await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: toQuantity(network.chainId) }] });
    } catch (error: any) {
      if (!unknownChain(error)) throw error;
      await provider.request({ method: "wallet_addEthereumChain", params: [{
        chainId: toQuantity(network.chainId), chainName: network.name,
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        rpcUrls: [network.rpc], blockExplorerUrls: [new URL(networkPath("/"), location.origin).href],
      }] });
      await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: toQuantity(network.chainId) }] });
    }
  }
  const chain = await readChain(provider);
  const accounts = await provider.request({ method: "eth_accounts" });
  if (chain !== network.chainId || !Array.isArray(accounts) || !/^0x[\da-f]{40}$/i.test(accounts[0]))
    throw new Error("walletWrongNetwork");
  return { provider, account: accounts[0], chain, kind };
}

export function useWallet() {
  const [wallet, setWallet] = useState<Wallet>();
  const [error, setError] = useState("");
  const generation = useRef(0);
  useEffect(() => {
    if (!wallet) return;
    const changed = () => { generation.current++; setWallet(undefined); setError("walletChangedReconnect"); };
    // A wallet may announce the network or account it was just asked for after answering: that is not a change.
    const listeners = {
      accountsChanged: (accounts?: unknown) => { if (!Array.isArray(accounts) || String(accounts[0]).toLowerCase() !== wallet.account.toLowerCase()) changed(); },
      chainChanged: (chain?: unknown) => { if (Number(chain) !== wallet.chain) changed(); },
      // 1013 is a short loss of the wallet's own connection, which it repairs itself.
      disconnect: (error?: any) => { if (error?.code !== 1013) changed(); },
    };
    const events = Object.keys(listeners) as (keyof typeof listeners)[];
    for (const event of events) wallet.provider.on?.(event, listeners[event]);
    return () => { for (const event of events) wallet.provider.removeListener?.(event, listeners[event]); };
  }, [wallet]);
  useEffect(() => () => { generation.current++; }, []);
  return { wallet, error, setError,
    connect: async (provider: Provider, kind: Wallet["kind"], active = () => true) => {
      const request = ++generation.current;
      setError("");
      const next = await selectWallet(provider, kind);
      if (request === generation.current && active()) setWallet(next);
    },
    disconnect: async () => {
      generation.current++;
      const previous = wallet;
      setWallet(undefined); setError("");
      if (previous?.kind === "walletconnect") await previous.provider.disconnect?.();
    },
  };
}
