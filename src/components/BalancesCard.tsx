import { useAccount, useBalance } from "wagmi";
import { useEpochClock, useWithdrawalRequests, type MyDelegation } from "../hooks";
import { formatAmount, formatDuration, formatEta } from "../format";
import type { NetworkPreset } from "../networks";

/**
 * Wallet MON balance + staking summary: active stake, pending stake (with
 * activation ETA), unclaimed rewards, unbonding total (with ETA).
 */
export function BalancesCard({
  preset,
  ready,
  delegations,
}: {
  preset: NetworkPreset;
  ready: boolean;
  delegations: MyDelegation[] | undefined;
}) {
  const { address } = useAccount();
  const balance = useBalance({ address, chainId: preset.chainId, query: { enabled: ready } });
  const clock = useEpochClock(preset.chainId, preset);
  const withdrawals = useWithdrawalRequests(address, delegations, preset.chainId, ready);

  const active = (delegations ?? []).reduce((sum, d) => sum + d.stake, 0n);
  const pending = (delegations ?? []).reduce(
    (sum, d) => sum + d.deltaStake + d.nextDeltaStake,
    0n,
  );
  const unclaimed = (delegations ?? []).reduce((sum, d) => sum + d.unclaimedRewards, 0n);
  const unbonding = (withdrawals.data ?? []).reduce((sum, w) => sum + w.amount, 0n);

  // pending activation ETA = the earliest delta epoch among delegations with
  // pending stake (0 = quirk: the precompile sometimes reports 0 in the delay
  // window — then fall back to "next epoch")
  const activationEpochs = (delegations ?? [])
    .filter((d) => d.deltaStake + d.nextDeltaStake > 0n)
    .map((d) => [d.deltaEpoch, d.nextDeltaEpoch].filter((e) => e > 0n))
    .flat();
  const earliestActivation =
    activationEpochs.length > 0
      ? activationEpochs.reduce((min, e) => (e < min ? e : min))
      : null;
  const activationEtaMs =
    pending > 0n && clock.epoch !== undefined
      ? Date.now() +
        Math.max(0, Number((earliestActivation ?? clock.epoch + 1n) - clock.epoch)) *
          clock.epochSeconds *
          1000
      : null;

  // unbonding ETA = the earliest not-yet-withdrawable request
  const earliestWithdrawal = (withdrawals.data ?? []).find(
    (w) => clock.epoch === undefined || w.withdrawEpoch + 1n > clock.epoch,
  );
  const unbondingEtaMs =
    earliestWithdrawal && clock.epoch !== undefined
      ? Date.now() +
        Math.max(
          0,
          Number(earliestWithdrawal.withdrawEpoch + 1n - clock.epoch) *
            clock.epochSeconds *
            1000,
        )
      : null;

  return (
    <div className="card">
      <h2 className="mb-3 text-xs tracking-[0.12em] text-dim uppercase">Balances</h2>
      <dl className="m-0">
        <div className="flex items-baseline justify-between gap-2.5 border-b border-border-soft py-1.5">
          <dt className="text-sm text-dim">MON balance</dt>
          <dd className="m-0 text-right font-mono text-sm">
            {balance.data ? formatAmount(balance.data.value) : "—"} MON
          </dd>
        </div>
        <div className="flex items-baseline justify-between gap-2.5 border-b border-border-soft py-1.5">
          <dt className="text-sm text-dim">Delegated (active)</dt>
          <dd className="m-0 text-right font-mono text-sm">{formatAmount(active)} MON</dd>
        </div>
        <div className="flex items-baseline justify-between gap-2.5 border-b border-border-soft py-1.5">
          <dt className="text-sm text-dim">Pending activation</dt>
          <dd className="m-0 text-right font-mono text-sm">
            {formatAmount(pending)} MON
            {activationEtaMs ? (
              <span className="text-xs text-dim"> ({formatEta(activationEtaMs)})</span>
            ) : null}
          </dd>
        </div>
        <div className="flex items-baseline justify-between gap-2.5 border-b border-border-soft py-1.5">
          <dt className="text-sm text-dim">Unclaimed rewards</dt>
          <dd className="m-0 text-right font-mono text-sm">{formatAmount(unclaimed)} MON</dd>
        </div>
        <div className="flex items-baseline justify-between gap-2.5 border-b border-border-soft py-1.5">
          <dt className="text-sm text-dim">Unbonding</dt>
          <dd className="m-0 text-right font-mono text-sm">
            {formatAmount(unbonding)} MON
            {unbondingEtaMs ? (
              <span className="text-xs text-dim"> ({formatEta(unbondingEtaMs)})</span>
            ) : null}
          </dd>
        </div>
        <div className="flex items-baseline justify-between gap-2.5 py-1.5">
          <dt className="text-sm text-dim">Epoch</dt>
          <dd className="m-0 text-right font-mono text-sm">
            {clock.epoch === undefined ? "—" : `#${clock.epoch}`}
            {clock.inDelay ? <span className="badge badge-warn">delay window</span> : null}
            <span className="text-xs text-dim">
              {" "}
              ({formatDuration(Math.round(clock.epochSeconds))})
            </span>
          </dd>
        </div>
      </dl>
    </div>
  );
}
