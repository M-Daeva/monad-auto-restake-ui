import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAccount, useBalance, usePublicClient, useWriteContract } from "wagmi";
import { parseEther } from "viem";
import { useActiveValidators, useMyDelegations } from "../hooks";
import { monadStakingAbi, STAKING_PRECOMPILE } from "../abis";
import { formatAmount, formatCommission, parseAmount, shortAddress } from "../format";
import type { NetworkPreset } from "../networks";
import type { OnTx } from "../types";
import { ErrorMessage } from "./ErrorMessage";

/** Gas buffer kept when computing the MAX amount (~0.05 MON covers all ops). */
const GAS_BUFFER = parseEther("0.05");
/** EIP-7702 floor: while delegated, own txs can't draw the balance below this. */
const DELEGATION_FLOOR = parseEther("10");

/**
 * The active validator set (staking precompile getExecutionValidatorSet) with
 * an inline delegate form per validator. Delegation stakes MON directly with
 * the precompile — the funds never leave the user's wallet custody-wise, but
 * staked MON is locked until undelegate → wait → withdraw.
 */
export function ValidatorsCard({
  preset,
  ready,
  delegated,
  onTx,
  onDelegated,
}: {
  preset: NetworkPreset;
  ready: boolean;
  /** the EOA carries the AutoCompound delegation → the 10 MON floor applies */
  delegated: boolean;
  onTx: OnTx;
  onDelegated: (validatorId: bigint) => void;
}) {
  const { address } = useAccount();
  const queryClient = useQueryClient();
  const publicClient = usePublicClient({ chainId: preset.chainId });
  const balance = useBalance({ address, chainId: preset.chainId, query: { enabled: ready } });
  const validators = useActiveValidators(preset.chainId, ready);
  const myDelegations = useMyDelegations(address, preset.chainId, ready);
  const { mutateAsync: writeAsync, isPending, error, reset } = useWriteContract();

  const [openId, setOpenId] = useState<bigint | null>(null);
  const [amount, setAmount] = useState("");
  const [amountError, setAmountError] = useState<string | null>(null);

  const myIds = new Set((myDelegations.data ?? []).map((d) => d.validatorId.toString()));

  /** The most the user can send: full balance minus gas, and while delegated
   * the 10 MON floor must stay untouched (self-txs revert below it). */
  const maxDelegable = balance.data
    ? balance.data.value - GAS_BUFFER - (delegated ? DELEGATION_FLOOR : 0n)
    : null;

  async function delegate(validatorId: bigint) {
    setAmountError(null);
    reset();
    const parsed = parseAmount(amount);
    if (parsed === null || parsed <= 0n) {
      setAmountError("Enter a positive MON amount.");
      return;
    }
    if (maxDelegable !== null && parsed > maxDelegable) {
      setAmountError(
        delegated
          ? `That would leave less than 10 MON in the wallet — while the EIP-7702 delegation is active, your own transactions below the 10 MON floor are rejected. Max right now: ${formatAmount(maxDelegable)} MON. Drip more MON from the faucet (or revoke the delegation) to stake more.`
          : `Not enough MON for that amount plus gas — max: ${formatAmount(maxDelegable)} MON.`,
      );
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
      onDelegated(validatorId);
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
        <table className="data-table">
          <thead>
            <tr>
              <th>Validator</th>
              <th className="text-right">Total stake</th>
              <th className="text-right">Commission</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {validators.data.map((v) => (
              <tr key={v.id.toString()}>
                <td>
                  <span className="font-mono">#{v.id.toString()}</span>{" "}
                  <span className="font-mono text-xs text-dim">
                    {shortAddress(v.authAddress, 5)}
                  </span>
                  {myIds.has(v.id.toString()) && <span className="badge">delegating</span>}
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
                  title={
                    delegated
                      ? "balance − fees − 10 MON floor (the chain rejects self-txs below the floor while delegated)"
                      : "balance − fees"
                  }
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
            {delegated && (
              <span className="field-hint">
                ⚠ While the EIP-7702 delegation is active, the chain rejects your
                own transactions that would leave less than 10 MON in the wallet.
                MAX = balance − fees − 10 MON floor — it's the largest amount that
                will actually land, not a fee.
                {maxDelegable !== null && maxDelegable <= 0n
                  ? " Right now nothing is delegable — get more MON from the faucet first."
                  : " Drip more MON from the faucet to stake bigger amounts (or revoke the delegation)."}
              </span>
            )}
          </div>
          {amountError && <div className="error-message">{amountError}</div>}
          <ErrorMessage error={error} />
        </div>
      )}
    </div>
  );
}
