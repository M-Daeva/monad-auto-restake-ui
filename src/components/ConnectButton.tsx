import { useEffect, useMemo, useRef, useState } from "react";
import {
  useAccount,
  useConnect,
  useConnectors,
  useDisconnect,
  type Connector,
} from "wagmi";
import { shortAddress } from "../format";
import type { NetworkPreset } from "../networks";
import { ErrorMessage } from "./ErrorMessage";

/**
 * Connect / disconnect button with a dropdown listing every available wallet
 * (MetaMask connector + all EIP-6963 injected wallets discovered by wagmi).
 * Connecting also asks the wallet to switch to the app's selected network.
 */
export function ConnectButton({ preset }: { preset: NetworkPreset }) {
  const { address, isConnected, chain } = useAccount();
  const { mutate: connect, isPending, error, reset } = useConnect();
  const { disconnect } = useDisconnect();
  const connectors = useConnectors();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  // Deduplicate connectors (a wallet can appear both as its dedicated
  // connector and as a discovered injected provider).
  const unique = useMemo(() => {
    const seen = new Set<string>();
    const out: Connector[] = [];
    for (const c of connectors) {
      const key = `${c.id}:${c.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(c);
    }
    return out;
  }, [connectors]);

  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  if (isConnected && address) {
    return (
      <div className="flex items-center gap-2.5">
        <div className="inline-flex items-center gap-2 rounded-full border border-border bg-panel px-3 py-1.5 text-sm" title={address}>
          <span className="h-2 w-2 rounded-full bg-accent" aria-hidden="true" />
          <span className="font-mono">{shortAddress(address, 5)}</span>
        </div>
        <span className="badge badge-off ml-0">{chain?.name ?? "Unknown network"}</span>
        <button type="button" className="btn btn-ghost" onClick={() => disconnect()}>
          Disconnect
        </button>
      </div>
    );
  }

  return (
    <div className="relative flex items-center gap-2.5" ref={rootRef}>
      <div className="relative">
        <button
          type="button"
          className="btn btn-primary"
          disabled={isPending}
          onClick={() => {
            setOpen((o) => !o);
            reset();
          }}
        >
          {isPending ? "Connecting…" : "Connect Wallet"}
        </button>
        {open && (
          <div className="absolute top-full right-0 z-10 mt-2 min-w-[240px] rounded-lg border border-border bg-panel-2 p-1.5 shadow-2xl">
            {unique.length === 0 && (
              <p className="px-3 py-2.5 text-[0.82rem] text-dim">
                No wallet found. Install a browser wallet (e.g. Rabby or
                MetaMask) and reload the page.
              </p>
            )}
            {unique.map((connector) => (
              <button
                key={connector.id + connector.name}
                type="button"
                className="flex w-full cursor-pointer items-center gap-2.5 rounded-md bg-transparent px-3 py-2.5 text-left text-ink hover:bg-panel"
                onClick={() => {
                  // Ask the wallet to switch to the selected network as part
                  // of connect, so a stale network can't cause reverts later.
                  connect({ connector, chainId: preset.chainId });
                  setOpen(false);
                }}
              >
                {connector.icon && (
                  <img src={connector.icon} alt="" className="h-5 w-5 rounded" />
                )}
                <span>{connector.name}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <ErrorMessage error={error} />
    </div>
  );
}
