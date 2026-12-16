import { NETWORK_LIST, type NetworkKey } from "../networks";

/**
 * Segmented localnet / testnet / mainnet selector. The selection drives which
 * chain every read targets, which restake periods are offered, and the
 * faucet mode. Persisted across reloads.
 */
export function NetworkSwitch({
  value,
  onChange,
}: {
  value: NetworkKey;
  onChange: (key: NetworkKey) => void;
}) {
  return (
    <div className="inline-flex gap-1 rounded-lg border border-border bg-panel p-1" role="tablist" aria-label="Network">
      {NETWORK_LIST.map((n) => (
        <button
          key={n.key}
          type="button"
          role="tab"
          aria-selected={value === n.key}
          className={`cursor-pointer rounded-md px-3.5 py-1.5 text-[0.85rem] ${
            value === n.key
              ? "bg-accent/10 font-semibold text-accent"
              : "text-dim"
          }`}
          onClick={() => onChange(n.key)}
        >
          {n.label}
        </button>
      ))}
    </div>
  );
}
