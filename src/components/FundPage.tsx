// FundPage.tsx — the unlisted /fund page (no nav link; SPA route /fund).
// Keeper-fleet funding: the backend only computes the plan (GET /fund +
// POST /fund/plan → keeper/fund.ts in the backend repo, the ratio water-fill
// over keeper_balance / pair_amount), and the connected wallet sends every
// transfer — plain MON sends, permissionless by design. The cold pre-funding
// queue includes future fleet keys (HD-derived from KEEPER_MNEMONIC), so the
// operator can fund keepers BEFORE the manager spawns them.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useAccount, useBalance, useWalletClient } from "wagmi";
import type { Address } from "viem";
import { txUrl } from "../chains";
import { formatAmount, shortAddress } from "../format";
import type { ServerInfo } from "../hooks";
import { BACKEND_URL } from "../networks";
import { ErrorMessage } from "./ErrorMessage";

interface FundKeeperRow {
  name: string;
  address: Address;
  role: "cold" | "hot";
  pairs: number;
  balanceWei: string;
  ratio: string | null; // MON per pair, 6 decimals (null = no pairs)
  /** false = a future fleet key (HD-derived, not in the DB yet) */
  exists: boolean;
}

interface FundState {
  keepers: FundKeeperRow[];
}

interface FundTransfer {
  name: string;
  address: Address;
  amountWei: string;
  pairs: number;
  ratioBefore: string | null;
  ratioAfter: string | null;
  kind: "hot" | "cold";
  exists: boolean;
}

interface FundPlan {
  transfers: FundTransfer[];
  totalWei: string;
  depositWei: string;
  coldWei: string;
  unusedWei: string;
}

interface FundTx {
  hash: string;
  label: string;
}

function useFundState() {
  return useQuery<FundState>({
    queryKey: ["fund-state"],
    queryFn: async () => {
      const res = await fetch(`${BACKEND_URL}/fund/state`);
      if (!res.ok) throw new Error(`backend /fund/state: HTTP ${res.status}`);
      return res.json();
    },
    refetchInterval: 15_000,
    retry: false,
  });
}

function useBackendChain() {
  return useQuery<ServerInfo>({
    queryKey: ["server-info"],
    queryFn: async () => {
      const res = await fetch(`${BACKEND_URL}/info`);
      if (!res.ok) throw new Error(`backend /info: HTTP ${res.status}`);
      return res.json();
    },
    retry: false,
  });
}

export function FundPage() {
  const { address, isConnected, chainId: walletChainId } = useAccount();
  const { data: walletClient } = useWalletClient();
  const queryClient = useQueryClient();
  const stateQ = useFundState();
  const infoQ = useBackendChain();
  const balanceQ = useBalance({ address });

  const [amountMon, setAmountMon] = useState("10");
  const [coldCount, setColdCount] = useState("3");
  const [coldAmountMon, setColdAmountMon] = useState("1");
  const [plan, setPlan] = useState<FundPlan | null>(null);
  const [planBusy, setPlanBusy] = useState(false);
  const [planError, setPlanError] = useState<Error | null>(null);
  const [execBusy, setExecBusy] = useState<number | null>(null); // transfer index being sent
  const [execError, setExecError] = useState<Error | null>(null);
  const [txs, setTxs] = useState<FundTx[]>([]);

  const wrongNetwork =
    isConnected &&
    walletChainId !== undefined &&
    infoQ.data !== undefined &&
    walletChainId !== infoQ.data.chainId;

  async function preview() {
    setPlanError(null);
    const amt = Number(amountMon);
    const count = Number(coldCount);
    const coldAmt = Number(coldAmountMon);
    if (!Number.isFinite(amt) || amt < 0 || !Number.isFinite(count) || !Number.isInteger(count) || count < 0 || !Number.isFinite(coldAmt) || coldAmt < 0) {
      setPlanError(new Error("Enter valid numbers: MON amounts ≥ 0, cold keepers a whole number."));
      return;
    }
    setPlanBusy(true);
    try {
      const res = await fetch(`${BACKEND_URL}/fund/plan`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ amountMon: amt, coldCount: count, coldAmountMon: coldAmt }),
      });
      const body = (await res.json()) as FundPlan & { error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      setPlan(body);
    } catch (e) {
      setPlanError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      setPlanBusy(false);
    }
  }

  /** Sends every transfer of the PREVIEWED plan, in order, from the connected
   * wallet. Stops on the first rejection (the operator re-connects and
   * re-executes; already-sent transfers stay sent). */
  async function execute() {
    setExecError(null);
    if (!isConnected || !address || !walletClient) {
      setExecError(new Error("Connect a wallet to send the funding transfers."));
      return;
    }
    if (!plan || plan.transfers.length === 0) return;
    setTxs([]);
    for (let i = 0; i < plan.transfers.length; i++) {
      const t = plan.transfers[i];
      setExecBusy(i);
      try {
        const hash = await walletClient.sendTransaction({
          // some injected connectors don't populate client.account — the
          // address works too (the wallet signs via its transport)
          account: walletClient.account ?? address,
          to: t.address,
          value: BigInt(t.amountWei),
        });
        setTxs((prev) => [
          ...prev,
          {
            hash,
            label: `→ ${t.name} ${formatAmount(BigInt(t.amountWei))} MON`,
          },
        ]);
      } catch (e) {
        setExecError(
          new Error(
            `Transfer ${i + 1}/${plan.transfers.length} to ${t.name} failed: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`,
          ),
        );
        return;
      }
    }
    setExecBusy(null);
    void queryClient.invalidateQueries({ queryKey: ["fund-state"] });
    void balanceQ.refetch();
  }

  const unused = plan ? BigInt(plan.unusedWei) : 0n;

  return (
    <div className="mx-auto max-w-[1180px] px-5 pt-6 pb-10">
      <header className="flex flex-wrap items-center gap-4 pb-5">
        <div className="flex min-w-[280px] flex-1 items-center gap-3">
          <a href="/" className="btn btn-ghost px-2.5 py-1 text-xs">
            ← back
          </a>
          <div>
            <h1 className="m-0 text-lg tracking-wide">Keeper fleet funding</h1>
            <p className="m-0 text-[0.8rem] text-dim">
              unlisted page · top up keeper balances from your own wallet
            </p>
          </div>
        </div>
        {isConnected && balanceQ.data !== undefined && (
          <p className="m-0 text-sm text-dim">
            your wallet:{" "}
            <span className="text-ink">{formatAmount(balanceQ.data.value)} MON</span>
          </p>
        )}
      </header>

      {wrongNetwork && (
        <div className="warning-note">
          The backend serves chain {infoQ.data?.chainId} — your wallet is on chain {walletChainId}.
          Switch networks before funding, or the transfers will land on the wrong chain.
        </div>
      )}

      <main className="grid items-start gap-5 md:grid-cols-[1fr_380px]">
        <section className="flex min-w-0 flex-col gap-4">
          <div className="card">
            <h2 className="mb-3 text-xs tracking-[0.12em] text-dim uppercase">Fleet state</h2>
            {stateQ.isError && <ErrorMessage error={stateQ.error} />}
            {stateQ.data && stateQ.data.keepers.length === 0 && (
              <p className="text-sm text-dim">No keepers yet — the keeper manager spawns the fleet.</p>
            )}
            {stateQ.data && stateQ.data.keepers.length > 0 && (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>keeper</th>
                    <th>address</th>
                    <th className="text-right">pairs</th>
                    <th className="text-right">balance</th>
                    <th className="text-right">ratio (MON/pair)</th>
                  </tr>
                </thead>
                <tbody>
                  {stateQ.data.keepers.map((k) => (
                    <tr key={k.name}>
                      <td className="font-mono text-xs">
                        {k.name}
                        {!k.exists ? (
                          <span className="badge badge-warn">future</span>
                        ) : k.pairs > 0 ? (
                          <span className="badge">hot</span>
                        ) : (
                          <span className="badge badge-off">
                            {k.role === "hot" ? "hot · 0 pairs" : "cold"}
                          </span>
                        )}
                      </td>
                      <td className="font-mono text-xs text-dim">{shortAddress(k.address)}</td>
                      <td className="text-right">{k.pairs}</td>
                      <td className="text-right font-mono text-xs">
                        {formatAmount(BigInt(k.balanceWei))}
                      </td>
                      <td className="text-right font-mono text-xs">{k.ratio ?? "∞"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {plan && (
            <div className="card">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="m-0 text-xs tracking-[0.12em] text-dim uppercase">Plan preview</h2>
                <span className="text-xs text-dim">
                  total {formatAmount(BigInt(plan.totalWei))} MON
                </span>
              </div>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>to</th>
                    <th className="text-right">amount</th>
                    <th className="text-right">pairs</th>
                    <th className="text-right">ratio before → after</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.transfers.map((t) => (
                    <tr key={`${t.address}-${t.amountWei}`}>
                      <td className="font-mono text-xs">
                        {t.name} {shortAddress(t.address)}
                        {t.kind === "cold" && <span className="badge badge-off">cold</span>}
                        {t.kind === "cold" && !t.exists && <span className="badge badge-warn">future</span>}
                      </td>
                      <td className="text-right font-mono text-xs">
                        {formatAmount(BigInt(t.amountWei))} MON
                      </td>
                      <td className="text-right">{t.pairs}</td>
                      <td className="text-right font-mono text-xs">
                        {t.ratioBefore ?? "∞"} → {t.ratioAfter ?? "∞"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {unused > 0n && (
                <p className="warning-note mt-3">
                  {formatAmount(unused)} MON of the deposit is unused — no keeper has pairs, so
                  the water-fill has no one to fund. Pre-fund cold keepers instead.
                </p>
              )}
              <p className="mt-2 text-xs text-dim">
                Plan computed from the balances at preview time — amounts won&apos;t be re-derived
                when you execute.
              </p>
            </div>
          )}

          {txs.length > 0 && (
            <div className="card">
              <h2 className="mb-3 text-xs tracking-[0.12em] text-dim uppercase">Sent</h2>
              <ul className="m-0 list-none p-0">
                {txs.map((tx) => (
                  <li key={tx.hash} className="border-b border-border-soft py-2 text-sm last:border-b-0">
                    {tx.label}{" "}
                    <a
                      className="font-mono text-xs text-accent"
                      href={infoQ.data ? txUrl(infoQ.data.chainId, tx.hash) : "#"}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {shortAddress(tx.hash, 8)} ↗
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>

        <aside className="flex flex-col gap-4">
          <div className="card">
            <h2 className="mb-3 text-xs tracking-[0.12em] text-dim uppercase">Funding plan</h2>
            <div className="mb-3.5">
              <label htmlFor="fund-amount" className="mb-1.5 block text-sm text-dim">
                Deposit (MON)
              </label>
              <input
                id="fund-amount"
                className="field-input font-mono"
                inputMode="decimal"
                value={amountMon}
                onChange={(e) => setAmountMon(e.target.value)}
              />
              <span className="field-hint">
                Water-filled across hot keepers so balances end up proportional to pairs
                (funding ratio = balance / pairs).
              </span>
            </div>
            <div className="mb-3.5 grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="fund-cold-count" className="mb-1.5 block text-sm text-dim">
                  Cold keepers
                </label>
                <input
                  id="fund-cold-count"
                  className="field-input font-mono"
                  inputMode="numeric"
                  value={coldCount}
                  onChange={(e) => setColdCount(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="fund-cold-amount" className="mb-1.5 block text-sm text-dim">
                  MON each
                </label>
                <input
                  id="fund-cold-amount"
                  className="field-input font-mono"
                  inputMode="decimal"
                  value={coldAmountMon}
                  onChange={(e) => setColdAmountMon(e.target.value)}
                />
              </div>
            </div>
            <span className="field-hint mb-3 block">
              Pre-funds the queue above — current 0-pair keepers first, then keys that don&apos;t
              exist yet (the manager&apos;s next spawns land on already-funded keys).
            </span>
            <button type="button" className="btn btn-secondary btn-block" disabled={planBusy} onClick={() => void preview()}>
              {planBusy ? "Computing…" : "Preview plan"}
            </button>
            <button
              type="button"
              className="btn btn-primary btn-block mt-2"
              disabled={!plan || plan.transfers.length === 0 || execBusy !== null || !isConnected || wrongNetwork}
              onClick={() => void execute()}
            >
              {wrongNetwork
                ? "Switch wallet network"
                : !isConnected
                  ? "Connect wallet to fund"
                  : execBusy !== null
                    ? `Sending ${execBusy + 1}/${plan?.transfers.length ?? 0}…`
                    : `Fund from wallet (${plan ? formatAmount(BigInt(plan.totalWei)) : ""} MON)`}
            </button>
            <ErrorMessage error={planError} />
            <ErrorMessage error={execError} />
          </div>
        </aside>
      </main>
    </div>
  );
}
