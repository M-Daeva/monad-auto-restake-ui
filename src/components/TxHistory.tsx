import { txUrl } from "../chains";
import { shortAddress } from "../format";
import type { TxRecord } from "../types";

/**
 * In-memory transaction log (capped at 100, deduped by hash). Links each tx
 * to the chain explorer.
 */
export function TxHistory({
  txs,
  chainId,
  onClear,
}: {
  txs: TxRecord[];
  chainId: number;
  onClear: () => void;
}) {
  if (txs.length === 0) {
    return (
      <div className="card">
        <h2 className="mb-3 text-xs tracking-[0.12em] text-dim uppercase">Transactions</h2>
        <p className="text-xs text-dim">No transactions yet in this session.</p>
      </div>
    );
  }

  return (
    <div className="card">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="m-0 text-xs tracking-[0.12em] text-dim uppercase">Transactions</h2>
        <button type="button" className="btn btn-ghost px-2.5 py-1 text-xs" onClick={onClear}>
          Clear
        </button>
      </div>
      <ul className="m-0 list-none p-0">
        {txs.map((tx) => (
          <li
            key={tx.hash}
            className="flex items-center gap-3 border-b border-border-soft py-2 last:border-b-0"
          >
            <div className="min-w-0 flex-1 truncate text-sm">{tx.label}</div>
            <a
              className="font-mono text-accent"
              href={txUrl(chainId, tx.hash)}
              target="_blank"
              rel="noreferrer"
              title={tx.hash}
            >
              {shortAddress(tx.hash, 8)}
            </a>
            <span className="min-w-16 text-right text-xs text-dim">
              {new Date(tx.timestamp).toLocaleTimeString()}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
