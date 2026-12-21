import { useQueryClient } from "@tanstack/react-query";
import { useAccount, usePublicClient, useWriteContract } from "wagmi";
import {
  useEpochClock,
  useValidatorNames,
  useWithdrawalRequests,
  type MyDelegation,
} from "../hooks";
import { monadStakingAbi, STAKING_PRECOMPILE } from "../abis";
import { formatAmount, formatEta } from "../format";
import type { NetworkPreset } from "../networks";
import type { OnTx } from "../types";
import { ErrorMessage } from "./ErrorMessage";

/**
 * Outstanding unbonding requests. Withdrawability (staking contract source):
 * a request created at epoch e carries withdrawEpoch = e+1 (e+2 in the delay
 * window) and becomes withdrawable when withdrawEpoch + 1 ≤ current epoch —
 * i.e. ~2 epochs after the undelegate. Withdraw pays amount + accrued
 * rewards back to the wallet.
 */
export function WithdrawalsCard({
  preset,
  ready,
  delegations,
  onTx,
}: {
  preset: NetworkPreset;
  ready: boolean;
  delegations: MyDelegation[] | undefined;
  onTx: OnTx;
}) {
  const { address } = useAccount();
  const queryClient = useQueryClient();
  const publicClient = usePublicClient({ chainId: preset.chainId });
  const rows = delegations ?? [];
  const clock = useEpochClock(preset.chainId, preset);
  const names = useValidatorNames(preset.chainId, ready);
  const withdrawals = useWithdrawalRequests(address, rows, preset.chainId, ready);
  const { mutateAsync: writeAsync, isPending, error, reset } = useWriteContract();

  async function withdraw(validatorId: bigint, withdrawId: number) {
    reset();
    try {
      const hash = await writeAsync({
        address: STAKING_PRECOMPILE,
        abi: monadStakingAbi,
        functionName: "withdraw",
        args: [validatorId, withdrawId],
      });
      onTx(hash, `Withdraw from validator #${validatorId} (withdrawal #${withdrawId})`);
      await publicClient!.waitForTransactionReceipt({ hash });
      void queryClient.invalidateQueries();
    } catch {
      /* error rendered below */
    }
  }

  const requests = withdrawals.data ?? [];

  return (
    <div className="card">
      <h2 className="mb-3 text-xs tracking-[0.12em] text-dim uppercase">Unbonding</h2>
      {!ready && (
        <p className="text-xs text-dim">Connect a wallet on {preset.label} to see withdrawals.</p>
      )}
      {ready && requests.length === 0 && !withdrawals.isLoading && (
        <p className="text-xs text-dim">No unbonding requests.</p>
      )}
      {requests.length > 0 && (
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
                      <div className="font-medium break-words">{names.data.get(w.validatorId)}</div>
                    )}
                    <span className="font-mono">#{w.validatorId.toString()}</span>{" "}
                    <span className="text-xs text-dim">withdrawal #{w.withdrawId}</span>
                  </td>
                  <td className="text-right font-mono">{formatAmount(w.amount)} MON</td>
                  <td>
                    {readyToWithdraw ? (
                      <span className="badge ml-0">ready</span>
                    ) : (
                      <span>
                        epoch #{w.withdrawEpoch + 1n}{" "}
                        <span className="text-xs text-dim">({formatEta(etaMs)})</span>
                      </span>
                    )}
                  </td>
                  <td className="flex justify-end">
                    <button
                      type="button"
                      className="btn btn-secondary px-2.5 py-1 text-xs"
                      disabled={!ready || isPending || !readyToWithdraw}
                      onClick={() => void withdraw(w.validatorId, w.withdrawId)}
                    >
                      {isPending ? "Withdrawing…" : "Withdraw"}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <ErrorMessage error={error} />
    </div>
  );
}
