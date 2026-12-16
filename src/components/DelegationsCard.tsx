import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAccount, usePublicClient, useWriteContract } from "wagmi";
import {
  rememberWithdrawId,
  useEpochClock,
  useMyDelegations,
  useWithdrawalRequests,
  type MyDelegation,
} from "../hooks";
import { monadStakingAbi, STAKING_PRECOMPILE } from "../abis";
import { formatAmount, formatDuration, formatEta, parseAmount, shortAddress } from "../format";
import type { NetworkPreset } from "../networks";
import type { OnTx } from "../types";
import { ErrorMessage } from "./ErrorMessage";

/**
 * The user's own delegations: per-validator active/pending stake, unclaimed
 * rewards, manual claim + compound, undelegate (with auto-picked withdrawal
 * id), and a per-validator auto-restake exclusion toggle (only when the EOA
 * carries the AutoCompound delegation).
 */
export function DelegationsCard({
  preset,
  ready,
  delegated,
  autoCompoundEnabled,
  validatorExcluded,
  onToggleValidator,
  onTx,
}: {
  preset: NetworkPreset;
  ready: boolean;
  delegated: boolean;
  autoCompoundEnabled: boolean;
  /** id → excluded flag (read through the delegation) */
  validatorExcluded: Record<string, boolean> | undefined;
  onToggleValidator: (id: bigint, excluded: boolean) => Promise<void>;
  onTx: OnTx;
}) {
  const { address } = useAccount();
  const queryClient = useQueryClient();
  const publicClient = usePublicClient({ chainId: preset.chainId });
  const delegations = useMyDelegations(address, preset.chainId, ready);
  const clock = useEpochClock(preset.chainId, preset);
  const withdrawals = useWithdrawalRequests(address, delegations.data, preset.chainId, ready);
  const { mutateAsync: writeAsync, isPending, error, reset } = useWriteContract();

  const [openUndelegateId, setOpenUndelegateId] = useState<bigint | null>(null);
  const [amount, setAmount] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [toggleBusyId, setToggleBusyId] = useState<bigint | null>(null);

  const rows = delegations.data ?? [];

  function firstFreeWithdrawId(validatorId: bigint): number {
    const used = new Set(
      (withdrawals.data ?? [])
        .filter((w) => w.validatorId === validatorId)
        .map((w) => w.withdrawId),
    );
    for (let i = 0; i < 256; i++) {
      if (!used.has(i)) return i;
    }
    return 255; // all 256 slots in use — the precompile will revert with WithdrawalIdExists
  }

  async function action(validatorId: bigint, fn: "claimRewards" | "compound", label: string) {
    reset();
    try {
      const hash = await writeAsync({
        address: STAKING_PRECOMPILE,
        abi: monadStakingAbi,
        functionName: fn,
        args: [validatorId],
      });
      onTx(hash, `${label} (validator #${validatorId})`);
      await publicClient!.waitForTransactionReceipt({ hash });
      void queryClient.invalidateQueries();
    } catch {
      /* error rendered below */
    }
  }

  async function undelegate(d: MyDelegation) {
    setFormError(null);
    reset();
    const parsed = parseAmount(amount);
    if (parsed === null || parsed <= 0n) {
      setFormError("Enter a positive MON amount.");
      return;
    }
    if (parsed > d.stake) {
      setFormError(`You can undelegate at most ${formatAmount(d.stake)} MON (active stake).`);
      return;
    }
    const withdrawId = firstFreeWithdrawId(d.validatorId);
    try {
      const hash = await writeAsync({
        address: STAKING_PRECOMPILE,
        abi: monadStakingAbi,
        functionName: "undelegate",
        args: [d.validatorId, parsed, withdrawId],
      });
      onTx(hash, `Undelegate from validator #${d.validatorId} (withdrawal #${withdrawId})`);
      await publicClient!.waitForTransactionReceipt({ hash });
      if (address) rememberWithdrawId(address, preset.chainId, d.validatorId, withdrawId);
      setAmount("");
      setOpenUndelegateId(null);
      void queryClient.invalidateQueries();
    } catch {
      /* error rendered below */
    }
  }

  function activationInfo(d: MyDelegation): string | null {
    const pending = d.deltaStake + d.nextDeltaStake;
    if (pending === 0n) return null;
    const epochs = [d.deltaEpoch, d.nextDeltaEpoch].filter((e) => e > 0n);
    const target = epochs.length ? epochs.reduce((m, e) => (e < m ? e : m)) : clock.epoch! + 1n;
    const remaining = clock.epoch === undefined ? 1n : (target > clock.epoch ? target - clock.epoch : 1n);
    const eta = Date.now() + Number(remaining) * clock.epochSeconds * 1000;
    return `${formatAmount(pending)} MON activates at epoch #${target} (${formatEta(eta)})`;
  }

  return (
    <div className="card">
      <h2 className="mb-3 text-xs tracking-[0.12em] text-dim uppercase">My delegations</h2>
      {!ready && <p className="text-xs text-dim">Connect a wallet on {preset.label} to see your stakes.</p>}
      {ready && delegations.isLoading && <p className="text-xs text-dim">Loading your delegations…</p>}
      {ready && rows.length === 0 && !delegations.isLoading && (
        <p className="text-xs text-dim">
          You don't delegate to any validator yet —{" "}
          <a href="#validators-card">pick one from the active set below and delegate</a>.
        </p>
      )}
      {rows.length > 0 && (
        <table className="data-table">
          <thead>
            <tr>
              <th>Validator</th>
              <th className="text-right">Active stake</th>
              <th className="text-right">Unclaimed</th>
              <th className="text-right">Auto-restake</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((d) => {
              const excluded = validatorExcluded?.[d.validatorId.toString()] ?? false;
              return (
                <tr key={d.validatorId.toString()}>
                  <td>
                    <span className="font-mono">#{d.validatorId.toString()}</span>{" "}
                    <span className="font-mono text-xs text-dim">
                      {d.validator ? shortAddress(d.validator.authAddress, 5) : ""}
                    </span>
                    <div className="text-xs text-dim">
                      {activationInfo(d) ??
                        (d.stake === 0n
                          ? "no active stake"
                          : `rewards: ${formatAmount(d.unclaimedRewards)} MON`)}
                    </div>
                  </td>
                  <td className="text-right font-mono">{formatAmount(d.stake)} MON</td>
                  <td className="text-right font-mono">{formatAmount(d.unclaimedRewards)} MON</td>
                  <td className="text-right">
                    {delegated && autoCompoundEnabled ? (
                      <button
                        type="button"
                        className={`toggle ${excluded ? "off" : "on"}`}
                        disabled={!ready || isPending || toggleBusyId === d.validatorId}
                        onClick={() => {
                          setToggleBusyId(d.validatorId);
                          void onToggleValidator(d.validatorId, !excluded).finally(() =>
                            setToggleBusyId(null),
                          );
                        }}
                        title={excluded ? "Excluded — click to include" : "Included — click to exclude"}
                      >
                        {excluded ? "excluded" : "included"}
                      </button>
                    ) : (
                      <span className="text-xs text-dim">off</span>
                    )}
                  </td>
                  <td className="flex flex-wrap justify-end gap-1.5">
                    <button
                      type="button"
                      className="btn btn-ghost px-2.5 py-1 text-xs"
                      disabled={!ready || isPending || d.unclaimedRewards === 0n}
                      title={
                        d.unclaimedRewards === 0n
                          ? "Nothing to claim yet — rewards accrue after the stake activates"
                          : "Send unclaimed rewards to your wallet"
                      }
                      onClick={() => void action(d.validatorId, "claimRewards", "Claim rewards")}
                    >
                      Claim
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost px-2.5 py-1 text-xs"
                      disabled={!ready || isPending || d.unclaimedRewards === 0n}
                      title="Move unclaimed rewards into your stake"
                      onClick={() => void action(d.validatorId, "compound", "Compound now")}
                    >
                      Compound
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost px-2.5 py-1 text-xs"
                      disabled={!ready || isPending || d.stake === 0n}
                      onClick={() => {
                        setOpenUndelegateId(openUndelegateId === d.validatorId ? null : d.validatorId);
                        setAmount("");
                        setFormError(null);
                      }}
                    >
                      Undelegate
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {openUndelegateId !== null &&
        (() => {
          const row = rows.find((r) => r.validatorId === openUndelegateId);
          return (
            <div className="mt-3.5 rounded-lg border border-border-soft bg-bg-soft p-3.5">
              <div className="mb-3.5">
                <label htmlFor="undelegate-amount" className="mb-1.5 block text-sm text-dim">
                  Amount to undelegate (MON)
                </label>
                <div className="flex gap-2">
                  <input
                    id="undelegate-amount"
                    inputMode="decimal"
                    placeholder="0.0"
                    className="field-input flex-1"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                  />
                  {row && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={row.stake === 0n}
                      title="undelegate the full active stake"
                      onClick={() => setAmount(formatAmount(row.stake, 18, 6))}
                    >
                      MAX
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-warn"
                    disabled={!ready || isPending || !row}
                    onClick={() => {
                      if (row) void undelegate(row);
                    }}
                  >
                    {isPending ? "Undelegating…" : `Undelegate from #${openUndelegateId.toString()}`}
                  </button>
                </div>
                <span className="field-hint">
                  Undelegating creates a withdrawal request: the stake deactivates
                  at the next epoch boundary and becomes withdrawable one epoch
                  later — ≈ {formatDuration(Math.round(clock.epochSeconds * 2))} total.
                  Rewards keep accruing while unbonding. A withdrawal id is picked
                  for you automatically.
                </span>
              </div>
              {formError && <div className="error-message">{formError}</div>}
              <ErrorMessage error={error} />
            </div>
          );
        })()}
    </div>
  );
}
