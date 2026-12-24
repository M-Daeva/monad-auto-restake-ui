import { useState } from "react";
import { useAccount, useBalance } from "wagmi";
import { parseEther } from "viem";
import {
  useActiveValidators,
  useEpochClock,
  useMyDelegations,
  useServerInfo,
  useValidatorNames,
  useVaultState,
  useWithdrawalRequests,
} from "../hooks";
import { useVaultRestake, type VaultAction } from "../vaultFlow";
import { formatAmount, formatDuration, formatEta, parseAmount, shortAddress } from "../format";
import type { NetworkPreset } from "../networks";
import type { OnTx } from "../types";
import { ErrorMessage } from "./ErrorMessage";

/** Gas buffer kept when computing the MAX delegable amount (~0.05 MON). */
const GAS_BUFFER = parseEther("0.05");

/**
 * VaultCard — the auto-restake path (spec §3): a per-user vault contract IS
 * the staking delegator, the keeper calls compoundFor() on the vault, and
 * every user step is a plain transaction — Rabby and MetaMask work as-is.
 *
 * Flow: deploy (backend pays gas) → delegate MON through the vault (one
 * wallet tx) → enable auto-restake (one tx — the keeper enrollment is
 * derived from the vault's on-chain state, D20) → keeper compounds the
 * vault's rewards. Unstake: undelegate → wait the withdrawal delay →
 * withdraw (pays the vault) → pull the vault balance back to the wallet.
 */
export function VaultCard({
  preset,
  ready,
  onTx,
}: {
  preset: NetworkPreset;
  ready: boolean;
  onTx: OnTx;
}) {
  const { address } = useAccount();
  const walletBalance = useBalance({ address, chainId: preset.chainId, query: { enabled: ready } });

  const vaultState = useVaultState(address, preset.chainId, ready);
  const vault = vaultState.data?.vault;
  const deployed = vaultState.data?.deployed ?? false;
  const vaultBalance = vaultState.data?.balance ?? 0n;
  const autoCompoundEnabled = vaultState.data?.autoCompoundEnabled ?? false;
  const restakeIntervalSeconds = vaultState.data?.restakeIntervalSeconds ?? 0n;
  const codeMatches = vaultState.data?.codeMatches ?? true;

  const vaultDelegations = useMyDelegations(vault, preset.chainId, ready && deployed);
  const rows = vaultDelegations.data ?? [];
  const myVaultValidatorIds = rows.map((d) => d.validatorId);

  const flow = useVaultRestake({
    chainId: preset.chainId,
    address,
    vault: deployed ? vault : undefined,
    onTx,
  });
  const validators = useActiveValidators(preset.chainId, ready && deployed);
  const names = useValidatorNames(preset.chainId, ready && deployed);
  const clock = useEpochClock(preset.chainId, preset);
  const withdrawals = useWithdrawalRequests(vault, rows, preset.chainId, ready && deployed);
  const serverInfo = useServerInfo(ready);

  const [amount, setAmount] = useState("");
  const [amountError, setAmountError] = useState<string | null>(null);
  const [validatorId, setValidatorId] = useState<bigint | null>(null);
  const [period, setPeriod] = useState<number>(
    (() => {
      const known = preset.restakePeriods;
      const current = known.find((p) => p.seconds === Number(restakeIntervalSeconds));
      return current?.seconds ?? known[0].seconds;
    })(),
  );

  const currentPeriod = preset.restakePeriods.find(
    (p) => p.seconds === Number(restakeIntervalSeconds),
  );
  const selectValue = currentPeriod ? String(currentPeriod.seconds) : "custom";
  const selectValueStable = selectValue === "custom" ? String(period) : selectValue;

  const requests = withdrawals.data ?? [];
  const usedWithdrawIds = new Set(requests.map((r) => r.withdrawId));
  const firstFreeWithdrawId = (() => {
    for (let i = 0; i < 64; i++) if (!usedWithdrawIds.has(i)) return i;
    return 64;
  })();

  const maxDelegable = walletBalance.data
    ? walletBalance.data.value - GAS_BUFFER
    : null;

  const enrolledCount =
    serverInfo.data?.enrollment.filter(
      (p) => p.vault && vault && p.vault.toLowerCase() === vault.toLowerCase(),
    ).length ?? 0;

  const actionLabel: Record<Exclude<VaultAction, null>, string> = {
    deploy: "Deploying…",
    delegate: "Delegating…",
    enable: "Enabling…",
    pause: "Pausing…",
    resume: "Resuming…",
    interval: "Updating interval…",
    undelegate: "Undelegating…",
    withdraw: "Withdrawing…",
    pull: "Pulling…",
  };

  async function delegate() {
    setAmountError(null);
    flow.clearError();
    const parsed = parseAmount(amount);
    if (parsed === null || parsed <= 0n) {
      setAmountError("Enter a positive MON amount.");
      return;
    }
    if (validatorId === null) {
      setAmountError("Pick a validator first.");
      return;
    }
    if (maxDelegable !== null && parsed > maxDelegable) {
      setAmountError(
        `Not enough MON for that amount plus gas — max: ${formatAmount(maxDelegable)} MON.`,
      );
      return;
    }
    await flow.delegate(validatorId, parsed);
    setAmount("");
  }

  async function undelegateFull(validatorId_: bigint, activeStake: bigint) {
    await flow.undelegate(validatorId_, activeStake, firstFreeWithdrawId);
  }

  async function enable() {
    if (myVaultValidatorIds.length === 0) {
      flow.clearError();
      return;
    }
    await flow.enable(period);
  }

  const statusRow =
    "flex items-baseline justify-between gap-2.5 border-b border-border-soft py-1.5 last:border-b-0";
  const statusDt = "text-sm text-dim";
  const statusDd = "m-0 text-right text-sm";

  return (
    <div className="card">
      <h2 className="mb-1 text-xs tracking-[0.12em] text-dim uppercase">Auto-restake · Vault</h2>
      <p className="mb-3 text-xs text-dim">
        Works with any wallet — your vault stakes and auto-compounds for you.
      </p>

      {!ready && (
        <p className="text-xs text-dim">
          Connect a wallet on {preset.label} to use the vault.
        </p>
      )}

      {ready && (
        <>
          <dl className="mb-3.5 mt-0">
            <div className={statusRow}>
              <dt className={statusDt}>Vault</dt>
              <dd className={statusDd}>
                {vault ? (
                  <span className="font-mono text-xs" title={vault}>
                    {shortAddress(vault, 6)}
                    {deployed ? (
                      <span className="badge ml-1.5">deployed</span>
                    ) : (
                      <span className="badge badge-off ml-1.5">not deployed</span>
                    )}
                  </span>
                ) : (
                  <span className="text-xs text-dim">backend offline — cannot derive</span>
                )}
              </dd>
            </div>
            {deployed && !codeMatches && (
              <p className="warning-note">
                ⚠ Code at the vault does not match the canonical artifact.
              </p>
            )}
            <div className={statusRow}>
              <dt className={statusDt}>Vault balance</dt>
              <dd className={statusDd}>
                <span className="font-mono">{formatAmount(vaultBalance)} MON</span>
              </dd>
            </div>
            <div className={statusRow}>
              <dt className={statusDt}>Auto-restake</dt>
              <dd className={statusDd}>
                {!deployed || !autoCompoundEnabled ? (
                  <span className="badge badge-off ml-0">off</span>
                ) : (
                  <span className="badge ml-0">on</span>
                )}
              </dd>
            </div>
            <div className={statusRow}>
              <dt className={statusDt}>Restake interval</dt>
              <dd className={statusDd}>
                {restakeIntervalSeconds === 0n ? (
                  <span className="text-xs text-dim">keeper default (every epoch)</span>
                ) : (
                  <span className="font-mono">{formatDuration(Number(restakeIntervalSeconds))}</span>
                )}
              </dd>
            </div>
            <div className={statusRow}>
              <dt className={statusDt}>Keeper enrollment</dt>
              <dd className={statusDd}>
                <span className="font-mono text-xs">{enrolledCount} validator(s)</span>
              </dd>
            </div>
          </dl>

          {!deployed && (
            <div>
              <button
                type="button"
                className="btn btn-primary btn-block"
                disabled={flow.busy || !vault}
                onClick={() => void flow.deploy()}
              >
                {flow.action === "deploy" ? actionLabel.deploy : "Deploy my vault (free)"}
              </button>
              <p className="mt-2 text-xs text-dim">
                The backend pays the deployment gas. The vault address is
                derived from your wallet — the same on every chain.
              </p>
            </div>
          )}

          {deployed && (
            <>
              <div className="mb-3.5">
                <label className="mb-1.5 block text-sm text-dim">Delegate MON through the vault</label>
                <div className="flex flex-col gap-2">
                  <select
                    className="field-input"
                    value={validatorId === null ? "" : validatorId.toString()}
                    disabled={flow.busy || !validators.data}
                    onChange={(e) => setValidatorId(e.target.value === "" ? null : BigInt(e.target.value))}
                  >
                    <option value="">— pick a validator —</option>
                    {(validators.data ?? []).map((v) => (
                      <option key={v.id.toString()} value={v.id.toString()}>
                        {names.data?.get(v.id) ? `${names.data.get(v.id)} · ` : ""}
                        #{v.id.toString()} · {shortAddress(v.authAddress, 6)} ·{" "}
                        {formatAmount(v.stake)} MON
                      </option>
                    ))}
                  </select>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      inputMode="decimal"
                      placeholder="MON amount"
                      className="field-input font-mono"
                      value={amount}
                      disabled={flow.busy}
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
                      className="btn btn-secondary"
                      disabled={flow.busy || validatorId === null}
                      onClick={() => void delegate()}
                    >
                      {flow.action === "delegate" ? actionLabel.delegate : "Delegate"}
                    </button>
                  </div>
                </div>
                {amountError && <p className="mt-1.5 text-xs text-warn">{amountError}</p>}
                <span className="field-hint">
                  The MON flows wallet → vault → staking in one transaction. Staked
                  MON is locked until undelegate → wait → withdraw.
                </span>
              </div>

              <div className="mb-3.5">
                <label htmlFor="vault-period" className="mb-1.5 block text-sm text-dim">
                  Restake period
                </label>
                <select
                  id="vault-period"
                  className="field-input"
                  value={selectValueStable}
                  disabled={flow.busy}
                  onChange={(e) => {
                    setPeriod(Number(e.target.value));
                    flow.clearError();
                  }}
                >
                  {currentPeriod === undefined && (
                    <option value="custom" disabled>
                      custom ({formatDuration(Number(restakeIntervalSeconds))})
                    </option>
                  )}
                  {preset.restakePeriods.map((p) => (
                    <option key={p.seconds} value={p.seconds}>
                      {p.label}
                    </option>
                  ))}
                </select>
                <span className="field-hint">
                  The keeper compounds the vault at most once per period.
                </span>
              </div>

              <div className="mt-3 flex gap-2 [&>.btn]:flex-1">
                {!autoCompoundEnabled && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={flow.busy || myVaultValidatorIds.length === 0}
                    onClick={() => void enable()}
                  >
                    {flow.action === "enable" ? actionLabel.enable : "Enable auto-restake"}
                  </button>
                )}
                {autoCompoundEnabled && (
                  <>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={flow.busy}
                      onClick={() => void flow.pause()}
                    >
                      {flow.action === "pause" ? actionLabel.pause : "Pause"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={flow.busy || period === Number(restakeIntervalSeconds)}
                      onClick={() => void flow.setPeriod(period)}
                    >
                      {flow.action === "interval" ? actionLabel.interval : "Apply period"}
                    </button>
                  </>
                )}
              </div>
              {!autoCompoundEnabled && myVaultValidatorIds.length === 0 && (
                <p className="mt-2 text-xs text-dim">
                  Delegate MON through the vault first — then enable auto-restake.
                </p>
              )}

              {rows.length > 0 && (
                <div className="mt-3.5 border-t border-dashed border-border pt-3">
                  <p className="mb-1.5 text-sm text-dim">Vault delegations</p>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Validator</th>
                        <th className="text-right">Stake</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((d) => {
                        // The validator's total stake (Validators card) includes
                        // pending deltas — the compound lands there immediately.
                        // Show the vault's full position the same way, with the
                        // active/pending breakdown and the activation epoch.
                        const pending = d.deltaStake + d.nextDeltaStake;
                        const epochs = [d.deltaEpoch, d.nextDeltaEpoch].filter((e) => e > 0n);
                        const target =
                          epochs.length > 0
                            ? epochs.reduce((m, e) => (e < m ? e : m))
                            : clock.epoch === undefined
                              ? null
                              : clock.epoch + 1n;
                        const remaining =
                          target === null || clock.epoch === undefined
                            ? 1n
                            : target > clock.epoch
                              ? target - clock.epoch
                              : 1n;
                        const etaMs = Date.now() + Number(remaining) * clock.epochSeconds * 1000;
                        return (
                          <tr key={d.validatorId.toString()}>
                            <td>
                              {names.data?.get(d.validatorId) && (
                                <div className="font-medium break-words">
                                  {names.data.get(d.validatorId)}
                                </div>
                              )}
                              <span className="font-mono">#{d.validatorId.toString()}</span>
                            </td>
                            <td className="text-right font-mono">
                              {formatAmount(d.stake + pending)} MON
                              {pending > 0n && (
                                <div className="text-[0.7rem] text-dim">
                                  {formatAmount(d.stake)} active + {formatAmount(pending)} pending
                                  {target !== null && ` · activates epoch #${target} (${formatEta(etaMs)})`}
                                </div>
                              )}
                            </td>
                            <td className="flex justify-end">
                              <button
                                type="button"
                                className="btn btn-ghost px-2.5 py-1 text-xs"
                                disabled={flow.busy || d.stake === 0n}
                                onClick={() => void undelegateFull(d.validatorId, d.stake)}
                              >
                                {flow.action === "undelegate" ? actionLabel.undelegate : "Undelegate all"}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {requests.length > 0 && (
                <div className="mt-3.5 border-t border-dashed border-border pt-3">
                  <p className="mb-1.5 text-sm text-dim">Unbonding (paid to the vault)</p>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Validator</th>
                        <th className="text-right">Amount</th>
                        <th>Withdrawable</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {requests.map((w) => {
                        const readyToWithdraw =
                          clock.epoch !== undefined && w.withdrawEpoch + 1n <= clock.epoch;
                        const remainingEpochs =
                          clock.epoch === undefined
                            ? 1n
                            : w.withdrawEpoch + 1n > clock.epoch
                              ? w.withdrawEpoch + 1n - clock.epoch
                              : 0n;
                        const etaMs = Date.now() + Number(remainingEpochs) * clock.epochSeconds * 1000;
                        return (
                          <tr key={`${w.validatorId}-${w.withdrawId}`}>
                            <td>
                              {names.data?.get(w.validatorId) && (
                                <div className="font-medium break-words">
                                  {names.data.get(w.validatorId)}
                                </div>
                              )}
                              <span className="font-mono">#{w.validatorId.toString()}</span>{" "}
                              <span className="text-xs text-dim">#{w.withdrawId}</span>
                            </td>
                            <td className="text-right font-mono">{formatAmount(w.amount)} MON</td>
                            <td>
                              {readyToWithdraw ? (
                                <span className="badge ml-0">ready</span>
                              ) : (
                                <span className="text-xs text-dim">
                                  epoch #{w.withdrawEpoch + 1n} ({formatEta(etaMs)})
                                </span>
                              )}
                            </td>
                            <td className="flex justify-end">
                              <button
                                type="button"
                                className="btn btn-secondary px-2.5 py-1 text-xs"
                                disabled={flow.busy || !readyToWithdraw}
                                onClick={() => void flow.withdraw(w.validatorId, w.withdrawId)}
                              >
                                {flow.action === "withdraw" ? actionLabel.withdraw : "Withdraw"}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {vaultBalance > 0n && (
                <div className="mt-3.5 flex items-center justify-between gap-3 border-t border-dashed border-border pt-3">
                  <span className="text-sm text-dim">
                    <span className="font-mono">{formatAmount(vaultBalance)} MON</span> in the
                    vault — pull it back to your wallet anytime.
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={flow.busy}
                    onClick={() => void flow.pull(vaultBalance)}
                  >
                    {flow.action === "pull" ? actionLabel.pull : "Pull to wallet"}
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}

      <ErrorMessage error={flow.error} />
      <p className="mt-2.5 text-xs text-dim">
        Non-custodial: only your wallet can unstake or withdraw — the keeper can
        merely compound your rewards into your stake.
      </p>
    </div>
  );
}
