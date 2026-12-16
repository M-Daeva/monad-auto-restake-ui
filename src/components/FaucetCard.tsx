import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAccount } from "wagmi";
import { isAddress } from "viem";
import { useServerInfo } from "../hooks";
import { BACKEND_URL, OFFICIAL_FAUCET_URL, type NetworkPreset } from "../networks";
import type { OnTx } from "../types";
import { ErrorMessage } from "./ErrorMessage";

/**
 * MON faucet:
 * - localnet: drips from the UI backend (the server's signer sends MON);
 * - testnet: link to the official Monad faucet (captcha, ~1 claim / 12 h);
 * - mainnet: nothing to see here.
 */
export function FaucetCard({
  preset,
  ready,
  onTx,
}: {
  preset: NetworkPreset;
  ready: boolean;
  onTx: OnTx;
}) {
  const { address } = useAccount();
  const queryClient = useQueryClient();
  const serverInfo = useServerInfo(ready);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<Error | null>(null);

  if (preset.faucetMode === "none") return null;

  if (preset.faucetMode === "official") {
    return (
      <div className="card">
        <h2 className="mb-3 text-xs tracking-[0.12em] text-dim uppercase">MON faucet</h2>
        <p className="mb-3 text-xs text-dim">
          You need MON on the Monad testnet to pay for staking transactions. The
          official faucet drips testnet MON (~1 claim per 12 h).
        </p>
        <a
          className="btn btn-secondary btn-block"
          href={OFFICIAL_FAUCET_URL}
          target="_blank"
          rel="noreferrer"
        >
          Open the official faucet ↗
        </a>
      </div>
    );
  }

  async function drip() {
    setError(null);
    setResult(null);
    const target = input.trim() || address;
    if (!target || !isAddress(target)) {
      setError(new Error("Enter a valid address or connect a wallet."));
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`${BACKEND_URL}/faucet`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address: target }),
      });
      const body = (await res.json()) as {
        txHash?: string;
        amountMon?: number;
        error?: string;
      };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      if (body.txHash) onTx(body.txHash, `Faucet: +${body.amountMon} MON`);
      setResult(`Sent ${body.amountMon} MON to ${target.slice(0, 10)}…`);
      void queryClient.invalidateQueries();
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      setBusy(false);
    }
  }

  const amountMon = serverInfo.data?.faucet.amountMon ?? 30;

  return (
    <div className="card">
      <h2 className="mb-3 text-xs tracking-[0.12em] text-dim uppercase">MON faucet</h2>
      <p className="mb-3 text-xs text-dim">
        Localnet MON — {amountMon} MON per request
        {serverInfo.data?.faucet.cooldownSec
          ? `, once per ${serverInfo.data.faucet.cooldownSec}s per address`
          : ""}
        .
      </p>
      <div className="mb-3.5">
        <label htmlFor="faucet-address" className="mb-1.5 block text-sm text-dim">
          Address
        </label>
        <div className="flex gap-2">
          <input
            id="faucet-address"
            className="field-input flex-1 font-mono"
            placeholder={address ?? "0x…"}
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy || !ready}
            onClick={() => void drip()}
          >
            {busy ? "Sending…" : "Drip"}
          </button>
        </div>
        <span className="field-hint">
          {address ? "Defaults to your connected address." : "Connect a wallet to prefill."}
        </span>
      </div>
      {result && <p className="success-message">{result}</p>}
      <ErrorMessage error={error} />
    </div>
  );
}
