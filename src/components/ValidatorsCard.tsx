import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAccount, useBalance, usePublicClient, useWriteContract } from "wagmi";
import { parseEther } from "viem";
import { useActiveValidators, useMyDelegations, useValidatorNames } from "../hooks";
import { monadStakingAbi, STAKING_PRECOMPILE } from "../abis";
import { formatAmount, formatCommission, parseAmount, shortAddress } from "../format";
import type { NetworkPreset } from "../networks";
import type { OnTx } from "../types";
import { ErrorMessage } from "./ErrorMessage";

/** Gas buffer kept when computing the MAX amount (~0.05 MON covers all ops). */
const GAS_BUFFER = parseEther("0.05");

/**
 * The active validator set (staking precompile getExecutionValidatorSet) with
 * an inline delegate form per validator. Delegation stakes MON directly with
 * the precompile — the funds never leave the user's wallet custody-wise, but
 * staked MON is locked until undelegate → wait → withdraw.
 * (For auto-restake, delegate through the vault in VaultCard instead.)
 */
export function ValidatorsCard({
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
  const publicClient = usePublicClient({ chainId: preset.chainId });
  const balance = useBalance({ address, chainId: preset.chainId, query: { enabled: ready } });
  const validators = useActiveValidators(preset.chainId, ready);
  const names = useValidatorNames(preset.chainId, ready);
  const myDelegations = useMyDelegations(address, preset.chainId, ready);
  const { mutateAsync: writeAsync, isPending, error, reset } = useWriteContract();

  const [openId, setOpenId] = useState<bigint | null>(null);
  const [amount, setAmount] = useState("");
  const [amountError, setAmountError] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  const myIds = new Set((myDelegations.data ?? []).map((d) => d.validatorId.toString()));

  /** Search across name (when resolved), #id and auth address. Names arrive
   * asynchronously — filtering on whatever is available re-runs as they fill. */
  const search = query.trim().toLowerCase();
  const rows = search
    ? (validators.data ?? []).filter((v) =>
        `${names.data?.get(v.id) ?? ""} #${v.id.toString()} ${v.authAddress}`
          .toLowerCase()
          .includes(search),
      )
    : (validators.data ?? []);

  /** The most the user can send: full balance minus a gas buffer. */
  const maxDelegable = balance.data ? balance.data.value - GAS_BUFFER : null;

  async function delegate(validatorId: bigint) {
    setAmountError(null);
    reset();
    const parsed = parseAmount(amount);
    if (parsed === null || parsed <= 0n) {
      setAmountError("Enter a positive MON amount.");
      return;
    }
    if (maxDelegable !== null && parsed > maxDelegable) {
      setAmountError(`Not enough MON for that amount plus gas — max: ${formatAmount(maxDelegable)} MON.`);
      return;
    }
    try {
      const hash = await writeAsync({
        address: STAKING_PRECOMPILE,
        abi: monadStakingAbi,
        functionName: "delegate",
        args: [validatorId],
        value: parsed,
      });
      onTx(hash, `Delegate to validator #${validatorId}`);
      await publicClient!.waitForTransactionReceipt({ hash });
      setAmount("");
      setOpenId(null);
      void queryClient.invalidateQueries();
    } catch {
      /* error rendered below */
    }
  }

  return (
    <div className="card" id="validators-card">
      <h2 className="mb-3 text-xs tracking-[0.12em] text-dim uppercase">
        Validators (active set)
      </h2>
      {validators.isLoading && <p className="text-xs text-dim">Loading the active set…</p>}
      {validators.error && (
        <p className="text-xs text-dim">
          Couldn't load validators: {validators.error.message.split("\n")[0]}
        </p>
      )}
      {validators.data && validators.data.length === 0 && (
        <p className="text-xs text-dim">The active set is empty on this chain.</p>
      )}
      {validators.data && validators.data.length > 0 && (
        <>
          <div className="mb-3 flex gap-2">
            <input
              type="text"
              className="field-input flex-1"
              placeholder="Search by name, #id or address…"
              aria-label="Search validators"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button
                type="button"
                className="btn btn-ghost px-2.5 text-xs"
                onClick={() => setQuery("")}
              >
                Clear
              </button>
            )}
          </div>
          {rows.length === 0 ? (
            <p className="text-xs text-dim">No validators match “{query.trim()}”.</p>
          ) : (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th className="w-[42%]">Validator</th>
                    <th className="w-[20%] text-right">Total stake</th>
                    <th className="w-[15%] text-right">Commission</th>
                    <th className="w-[23%]"></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((v) => (
                    <tr key={v.id.toString()}>
                      <td>
                        {names.data?.get(v.id) ? (
                          <>
                            <div className="flex flex-wrap items-center gap-x-1.5">
                              <span className="min-w-0 font-medium break-words">
                                {names.data.get(v.id)}
                              </span>
                              {myIds.has(v.id.toString()) && (
                                <span className="badge ml-0">delegating</span>
                              )}
                            </div>
                            <div className="font-mono text-xs text-dim">
                              #{v.id.toString()} · {shortAddress(v.authAddress, 5)}
                            </div>
                          </>
                        ) : (
                          <>
                            <span className="font-mono">#{v.id.toString()}</span>{" "}
                            <span className="font-mono text-xs text-dim">
                              {shortAddress(v.authAddress, 5)}
                            </span>
                            {myIds.has(v.id.toString()) && (
                              <span className="badge">delegating</span>
                            )}
                          </>
                        )}
                      </td>
                      <td className="text-right font-mono">{formatAmount(v.stake)} MON</td>
                      <td className="text-right font-mono">{formatCommission(v.commission)}</td>
                      <td className="flex flex-wrap justify-end gap-1.5">
                        <button
                          type="button"
                          className="btn btn-secondary px-2.5 py-1 text-xs"
                          disabled={!ready || isPending}
                          onClick={() => {
                            setOpenId(openId === v.id ? null : v.id);
                            setAmount("");
                            setAmountError(null);
                          }}
                        >
                          {openId === v.id ? "Close" : "Delegate"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      {openId !== null && (
        <div className="mt-3.5 rounded-lg border border-border-soft bg-bg-soft p-3.5">
          <div className="mb-3.5">
            <label htmlFor="delegate-amount" className="mb-1.5 block text-sm text-dim">
              Amount (MON)
            </label>
            <div className="flex gap-2">
              <input
                id="delegate-amount"
                inputMode="decimal"
                placeholder="0.0"
                className="field-input flex-1"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
              {maxDelegable !== null && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={maxDelegable <= 0n}
                  title="balance − fees"
                  onClick={() => setAmount(formatAmount(maxDelegable, 18, 6))}
                >
                  MAX
                </button>
              )}
              <button
                type="button"
                className="btn btn-primary"
                disabled={!ready || isPending}
                onClick={() => void delegate(openId)}
              >
                {isPending ? "Delegating…" : `Delegate to #${openId.toString()}`}
              </button>
            </div>
            <span className="field-hint">
              Stake activates at the next epoch boundary (n+2 if submitted in the
              delay window). Undelegating locks the stake for ~2 epochs before it
              can be withdrawn.
            </span>
          </div>
          {amountError && <div className="error-message">{amountError}</div>}
          <ErrorMessage error={error} />
        </div>
      )}
    </div>
  );
}
