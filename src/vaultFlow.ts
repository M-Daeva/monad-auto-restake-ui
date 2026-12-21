// vaultFlow.ts — the vault flow (spec §3): every user action is a plain
// wallet transaction against the user's per-user AutoCompoundVault.
// The vault is the staking delegator; a keeper calls its permissionless
// compoundFor(). The UI backend deploys the vault (CREATE2, admin pays gas)
// and keeps the keeper's enrollment set in sync.
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { usePublicClient, useSignTypedData, useWriteContract } from "wagmi";
import type { Address } from "viem";
import { autoCompoundVaultAbi } from "./abis";
import { BACKEND_URL } from "./networks";
import { rememberWithdrawId } from "./hooks";
import type { OnTx } from "./types";

export type VaultAction =
  | "deploy"
  | "delegate"
  | "enable"
  | "pause"
  | "resume"
  | "interval"
  | "undelegate"
  | "withdraw"
  | "pull"
  | null;

/** EIP-712 typed data for enrollment mutations — the delegator's wallet
 * signature is the enrollment authorization (no API keys). MUST match
 * scripts/backend/server-elysia.ts — same sync contract as abis.ts. */
export const ENROLLMENT_DOMAIN = {
  name: "Monad Auto-Restake",
  version: "1",
} as const;

export const ENROLLMENT_TYPES = {
  Enrollment: [
    { name: "op", type: "string" },
    { name: "delegator", type: "address" },
    { name: "vault", type: "address" },
    { name: "validatorId", type: "uint64" },
  ],
} as const;

/** Add/remove a (vault, validator) pair from the keeper's enrollment set.
 * The backend validates the vault against the canonical derivation for the
 * delegator AND recovers the delegator from `sig` — only the vault owner's
 * wallet can enroll its own pair. */
export async function syncEnrollmentPair(
  op: "POST" | "DELETE",
  delegator: Address,
  validatorId: bigint,
  vault: Address,
  sig: `0x${string}`,
): Promise<void> {
  const res = await fetch(`${BACKEND_URL}/enrollment`, {
    method: op,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ delegator, validatorId: Number(validatorId), vault, sig }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(`enrollment ${op}: ${(body as { error?: string }).error ?? res.statusText}`);
  }
}

export interface VaultRestakeArgs {
  chainId: number;
  /** the user's EOA (owner) */
  address?: Address;
  /** the derived vault address (useVaultState) */
  vault?: Address;
  /** the vault's active delegations (validator ids) */
  myVaultValidatorIds: bigint[];
  onTx: OnTx;
}

export function useVaultRestake(args: VaultRestakeArgs) {
  const { chainId, address, vault, myVaultValidatorIds, onTx } = args;
  const queryClient = useQueryClient();
  const publicClient = usePublicClient({ chainId });
  const {
    mutateAsync: writeAsync,
    isPending: writePending,
    reset: resetWrite,
  } = useWriteContract();
  const { signTypedDataAsync } = useSignTypedData();
  const [action, setAction] = useState<VaultAction>(null);
  const [error, setError] = useState<Error | null>(null);

  const busy = action !== null || writePending;

  const fail = (e: unknown): Error =>
    e instanceof Error ? e : new Error(String(e));

  function refresh() {
    void queryClient.invalidateQueries();
  }

  /** The connected wallet signs the enrollment op + pair (EIP-712) — the
   * backend recovers the signer and accepts only the vault owner's signature. */
  async function signEnrollment(op: "add" | "remove", validatorId: bigint): Promise<`0x${string}`> {
    if (!address || !vault) throw new Error("Connect a wallet first.");
    return signTypedDataAsync({
      account: address,
      domain: { ...ENROLLMENT_DOMAIN, chainId },
      types: ENROLLMENT_TYPES,
      primaryType: "Enrollment",
      message: { op, delegator: address, vault, validatorId },
    });
  }

  /** Deploy the user's vault via the backend (CREATE2 factory tx — the admin
   * signer pays the gas; idempotent). No wallet tx needed for this step. */
  async function deploy(): Promise<Address> {
    if (!address) throw new Error("Connect a wallet first.");
    setAction("deploy");
    setError(null);
    try {
      const res = await fetch(`${BACKEND_URL}/vault/deploy`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ owner: address }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      const body = (await res.json()) as { vault: Address; txHash: `0x${string}` | null };
      if (body.txHash) onTx(body.txHash, "Deploy auto-restake vault");
      refresh();
      return body.vault;
    } catch (e) {
      setError(fail(e));
      throw e;
    } finally {
      setAction(null);
    }
  }

  /** Delegate MON to a validator THROUGH the vault (value flows owner → vault
   * → staking in one wallet tx). */
  async function delegate(validatorId: bigint, amount: bigint): Promise<void> {
    if (!address || !vault) throw new Error("Connect a wallet first.");
    setAction("delegate");
    setError(null);
    try {
      const hash = await writeAsync({
        address: vault,
        abi: autoCompoundVaultAbi,
        functionName: "delegate",
        args: [validatorId],
        value: amount,
      });
      onTx(hash, `Delegate through vault → validator #${validatorId}`);
      await publicClient!.waitForTransactionReceipt({ hash });
      refresh();
    } catch (e) {
      setError(fail(e));
    } finally {
      setAction(null);
    }
  }

  /** Vault enable: configure(true, period) on the vault + keeper enrollment. */
  async function enable(periodSeconds: number): Promise<void> {
    if (!address || !vault) throw new Error("Connect a wallet first.");
    setAction("enable");
    setError(null);
    try {
      const hash = await writeAsync({
        address: vault,
        abi: autoCompoundVaultAbi,
        functionName: "configure",
        args: [true, BigInt(periodSeconds)],
      });
      onTx(hash, `Enable vault auto-restake (every ${periodSeconds}s)`);
      await publicClient!.waitForTransactionReceipt({ hash });
      for (const id of myVaultValidatorIds) {
        const sig = await signEnrollment("add", id);
        await syncEnrollmentPair("POST", address, id, vault, sig);
      }
      refresh();
    } catch (e) {
      setError(fail(e));
    } finally {
      setAction(null);
    }
  }

  async function pause(): Promise<void> {
    if (!vault) throw new Error("Connect a wallet first.");
    setAction("pause");
    setError(null);
    try {
      const hash = await writeAsync({
        address: vault,
        abi: autoCompoundVaultAbi,
        functionName: "setAutoCompoundEnabled",
        args: [false],
      });
      onTx(hash, "Pause vault auto-restake");
      await publicClient!.waitForTransactionReceipt({ hash });
      refresh();
    } catch (e) {
      setError(fail(e));
    } finally {
      setAction(null);
    }
  }

  async function resume(): Promise<void> {
    if (!address || !vault) throw new Error("Connect a wallet first.");
    setAction("resume");
    setError(null);
    try {
      const hash = await writeAsync({
        address: vault,
        abi: autoCompoundVaultAbi,
        functionName: "setAutoCompoundEnabled",
        args: [true],
      });
      onTx(hash, "Resume vault auto-restake");
      await publicClient!.waitForTransactionReceipt({ hash });
      for (const id of myVaultValidatorIds) {
        const sig = await signEnrollment("add", id);
        await syncEnrollmentPair("POST", address, id, vault, sig);
      }
      refresh();
    } catch (e) {
      setError(fail(e));
    } finally {
      setAction(null);
    }
  }

  async function setPeriod(seconds: number): Promise<void> {
    if (!vault) throw new Error("Connect a wallet first.");
    setAction("interval");
    setError(null);
    try {
      const hash = await writeAsync({
        address: vault,
        abi: autoCompoundVaultAbi,
        functionName: "setRestakeInterval",
        args: [BigInt(seconds)],
      });
      onTx(hash, `Vault restake interval → ${seconds}s`);
      await publicClient!.waitForTransactionReceipt({ hash });
      refresh();
    } catch (e) {
      setError(fail(e));
    } finally {
      setAction(null);
    }
  }

  /** Start an unstake of the vault's active stake with a validator. */
  async function undelegate(validatorId: bigint, amount: bigint, withdrawId: number): Promise<void> {
    if (!address || !vault) throw new Error("Connect a wallet first.");
    setAction("undelegate");
    setError(null);
    try {
      const hash = await writeAsync({
        address: vault,
        abi: autoCompoundVaultAbi,
        functionName: "undelegate",
        args: [validatorId, amount, withdrawId],
      });
      onTx(hash, `Undelegate ${validatorId} through vault (withdrawal #${withdrawId})`);
      await publicClient!.waitForTransactionReceipt({ hash });
      rememberWithdrawId(vault, chainId, validatorId, withdrawId);
      refresh();
    } catch (e) {
      setError(fail(e));
    } finally {
      setAction(null);
    }
  }

  /** Claim a matured withdrawal — the precompile pays the VAULT. */
  async function withdraw(validatorId: bigint, withdrawId: number): Promise<void> {
    if (!vault) throw new Error("Connect a wallet first.");
    setAction("withdraw");
    setError(null);
    try {
      const hash = await writeAsync({
        address: vault,
        abi: autoCompoundVaultAbi,
        functionName: "withdraw",
        args: [validatorId, withdrawId],
      });
      onTx(hash, `Withdraw vault request #${withdrawId} → vault balance`);
      await publicClient!.waitForTransactionReceipt({ hash });
      refresh();
    } catch (e) {
      setError(fail(e));
    } finally {
      setAction(null);
    }
  }

  /** Pull the vault's balance back to the owner's EOA. */
  async function pull(amount: bigint): Promise<void> {
    if (!vault) throw new Error("Connect a wallet first.");
    setAction("pull");
    setError(null);
    try {
      const hash = await writeAsync({
        address: vault,
        abi: autoCompoundVaultAbi,
        functionName: "withdrawTo",
        args: [amount],
      });
      onTx(hash, "Pull vault balance → wallet");
      await publicClient!.waitForTransactionReceipt({ hash });
      refresh();
    } catch (e) {
      setError(fail(e));
    } finally {
      setAction(null);
    }
  }

  return {
    busy,
    action,
    error,
    clearError: () => {
      setError(null);
      resetWrite();
    },
    deploy,
    delegate,
    enable,
    pause,
    resume,
    setPeriod,
    undelegate,
    withdraw,
    pull,
  };
}
