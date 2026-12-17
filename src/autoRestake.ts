import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { usePublicClient, useWriteContract } from "wagmi";
// ── 7702-flow imports — commented with the hidden hook below; restore both ──
// import { useWalletClient } from "wagmi";
// import { signAuthorization } from "viem/actions";
// import { verifyAuthorization } from "viem/utils";
// import { concatHex, numberToHex, toRlp, zeroAddress, type Hex } from "viem";
import type { Address } from "viem";
import { autoCompoundVaultAbi } from "./abis";
// import { autoCompoundAbi, monadStakingAbi, STAKING_PRECOMPILE } from "./abis"; // 7702 + removed migration flow
import { BACKEND_URL } from "./networks";
import { rememberWithdrawId } from "./hooks";
import type { OnTx } from "./types";

/**
 * Auto-restake flows, per docs/autocompound-spec.md §7.
 *
 * THE VAULT (spec §7 fallback, `useVaultRestake`) is the only onboarding
 * path: a per-user vault contract IS the staking delegator; the keeper calls
 * compoundFor() on the vault. Every user step is a plain transaction — works
 * with ANY wallet (Rabby, MetaMask, …), no EIP-7702 anywhere.
 *
 * The direct EIP-7702 flow (`useAutoRestake` below) is HIDDEN (commented,
 * 2026-12-17) — no mainstream extension wallet can sign a 7702 authorization
 * (Rabby blocks eth_sign and refuses type-4 sends; MetaMask rejects external
 * type-4 and has no eth_sign), and after the Oct-2026 Binance 7702-phishing
 * hack wallets are hardening AGAINST exposing authorization signing. Restore
 * it (with src/components/AutoRestakeCard.tsx) when wallets ship
 * wallet_signAuthorization. Its paths, for the record:
 *   1. wallet_signAuthorization + backend relay (native support; the user
 *      pays no gas; third-party submission, plain current nonce);
 *   2. eth_sign over the authorization preimage + backend relay (wallets
 *      with eth_sign only) — verified client-side before relaying;
 *   3. wallet-submitted type-0x04 transaction (self-submission, auth
 *      nonce + 1) — last resort when the backend is unreachable.
 */

export type AutoRestakeAction =
  | "enable"
  | "pause"
  | "resume"
  | "revoke"
  | "interval"
  | "exclude"
  | null;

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

// ── DIRECT EIP-7702 FLOW — HIDDEN (2026-12-17) ──────────────────────────────
// KEEP this code. It is commented, not deleted: restore it together with
// src/components/AutoRestakeCard.tsx (and its <AutoRestakeCard/> usage in
// App.tsx) when wallets ship 7702 authorization signing. The vault flow
// below (useVaultRestake) is the only live onboarding path.
//
// export interface AutoRestakeArgs {
//   chainId: number;
//   autoCompound: Address;
//   address?: Address;
//   delegated: boolean;
//   /** validators the user currently delegates to (for keeper enrollment) */
//   myValidatorIds: bigint[];
//   onTx: OnTx;
// }
// ── LIVE (shared with the vault flow below) ──────────────────────────────────

/** Add/remove a (delegator, validator) pair from the keeper's enrollment set.
 * Vault pairs pass the vault address; the backend validates it against the
 * canonical derivation for the delegator. */
export async function syncEnrollmentPair(
  op: "POST" | "DELETE",
  delegator: Address,
  validatorId: bigint,
  vault?: Address,
): Promise<void> {
  const res = await fetch(`${BACKEND_URL}/enrollment`, {
    method: op,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ delegator, validatorId: Number(validatorId), ...(vault ? { vault } : {}) }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(`enrollment ${op}: ${(body as { error?: string }).error ?? res.statusText}`);
  }
}

// ── HIDDEN 7702 hook continues (commented) ──────────────────────────────────
//
// export function useAutoRestake(args: AutoRestakeArgs) {
//   const { chainId, autoCompound, address, delegated, myValidatorIds, onTx } = args;
//   const queryClient = useQueryClient();
//   const publicClient = usePublicClient({ chainId });
//   const { data: walletClient } = useWalletClient({ chainId });
//   const {
//     mutateAsync: writeAsync,
//     isPending: writePending,
//     reset: resetWrite,
//   } = useWriteContract();
//   const [action, setAction] = useState<AutoRestakeAction>(null);
//   const [error, setError] = useState<Error | null>(null);
// 
//   const busy = action !== null || writePending;
// 
//   const fail = (e: unknown): Error =>
//     e instanceof Error ? e : new Error(String(e));
// 
//   /**
//    * Submit a signed authorization. Three paths, in order of preference:
//    *
//    * 1. wallet_signAuthorization + backend relay (native support — embedded
//    *    wallets; the user pays no gas; third-party submission uses the PLAIN
//    *    current nonce, D8);
//    * 2. eth_sign over the authorization preimage (0x05 ‖ rlp([chainId,
//    *    address, nonce])) + backend relay — works with wallets exposing
//    *    eth_sign; the signature is verified client-side before relaying;
//    * 3. the wallet submits its own type-0x04 transaction (self-submission —
//    *    the auth is signed with nonce + 1 because the tx consumes the nonce
//    *    first; D8). Last resort when the backend is unreachable.
//    *
//    * `expectDelegated` distinguishes attach (code must appear) from
//    * revocation (code must clear).
//    */
//   async function submitAuthorization(
//     target: Address,
//     expectDelegated: boolean,
//   ): Promise<void> {
//     if (!address || !walletClient || !publicClient) {
//       throw new Error("Connect a wallet first.");
//     }
//     const nonce = await publicClient.getTransactionCount({
//       address,
//       blockTag: "pending",
//     });
//     const failures: string[] = [];
//     const label = expectDelegated ? "Enable 7702 delegation" : "Revoke 7702 delegation";
// 
//     const codeMatches = async (): Promise<boolean> => {
//       const code = (await publicClient!.getCode({ address })) ?? "0x";
//       return (code !== "0x") === expectDelegated;
//     };
// 
//     async function relay(
//       authorization: { address: Address; chainId: number; nonce: number; yParity: number; r: Hex; s: Hex },
//       pathLabel: string,
//     ): Promise<void> {
//       const res = await fetch(`${BACKEND_URL}/relay/authorization`, {
//         method: "POST",
//         headers: { "content-type": "application/json" },
//         body: JSON.stringify({ authorization }),
//       });
//       if (!res.ok) {
//         const body = (await res.json().catch(() => ({}))) as { error?: string };
//         throw new Error(body.error ?? `HTTP ${res.status}`);
//       }
//       const { txHash } = (await res.json()) as { txHash: `0x${string}` };
//       onTx(txHash, `${label} (${pathLabel})`);
//       await publicClient!.waitForTransactionReceipt({ hash: txHash });
//       if (!(await codeMatches())) {
//         throw new Error("the relay tx confirmed but the delegation state didn't change");
//       }
//     }
// 
//     // path 1: native wallet authorization signing
//     try {
//       const signed = await signAuthorization(walletClient, {
//         contractAddress: target,
//         chainId,
//         nonce,
//       });
//       await relay(
//         {
//           address: signed.address,
//           chainId: signed.chainId,
//           nonce: Number(signed.nonce),
//           yParity: Number(signed.yParity),
//           r: signed.r,
//           s: signed.s,
//         },
//         "wallet-signed",
//       );
//       return;
//     } catch (e) {
//       console.warn("[auto-restake] path 1 (wallet_signAuthorization + relay) failed:", fail(e));
//       failures.push(`wallet-signed auth: ${fail(e).message.split("\n")[0]}`);
//     }
// 
//     // path 2: eth_sign over the authorization preimage. The wallet signs
//     // keccak256(message) directly, so signing the preimage yields exactly the
//     // EIP-7702 digest signature. Verified with verifyAuthorization before relay.
//     try {
//       const preimage = concatHex([
//         "0x05",
//         toRlp([numberToHex(chainId), target, nonce ? numberToHex(nonce) : "0x"]),
//       ]);
//       const sigHex = (await walletClient.request({
//         method: "eth_sign",
//         params: [address, preimage],
//       } as never)) as Hex;
//       const r = `0x${sigHex.slice(2, 66)}` as Hex;
//       const s = `0x${sigHex.slice(66, 130)}` as Hex;
//       const v = parseInt(sigHex.slice(130, 132) || "0", 16);
//       const yParity = v >= 27 ? v - 27 : v;
//       const authorization = { address: target, chainId, nonce };
//       const valid = await verifyAuthorization({
//         address,
//         authorization,
//         signature: { r, s, yParity },
//       });
//       if (!valid) {
//         throw new Error("the wallet returned a signature that doesn't verify against the authorization");
//       }
//       await relay({ ...authorization, yParity, r, s }, "eth_sign");
//       return;
//     } catch (e) {
//       console.warn("[auto-restake] path 2 (eth_sign + relay) failed:", fail(e));
//       failures.push(`eth_sign auth: ${fail(e).message.split("\n")[0]}`);
//     }
// 
//     // path 3: the wallet submits its own type-0x04 transaction
//     try {
//       const hash = await walletClient.sendTransaction({
//         to: address,
//         value: 0n,
//         data: "0x",
//         type: "eip7702",
//         authorizationList: [{ address: target, chainId, nonce: nonce + 1 }],
//       });
//       onTx(hash, `${label} (wallet type-4)`);
//       await publicClient.waitForTransactionReceipt({ hash });
//       if (!(await codeMatches())) {
//         throw new Error(
//           "the tx confirmed but the delegation didn't stick — the wallet likely signed the authorization with the wrong nonce",
//         );
//       }
//       return;
//     } catch (e) {
//       console.warn("[auto-restake] path 3 (wallet type-4) failed:", fail(e));
//       failures.push(`wallet type-4 tx: ${fail(e).message.split("\n")[0]}`);
//     }
// 
//     const hint = failures.some((f) => f.includes("fetch") || f.includes("Failed"))
//       ? `The UI backend also looks unreachable — start it in the contracts repo (bun run server) so the relay paths can work.`
//       : failures.some((f) => f.includes("method not found") || f.includes("not supported"))
//         ? "Your wallet exposes neither authorization signing nor eth_sign — use the vault mode instead (works with any wallet)."
//         : "";
//     throw new Error(
//       `Couldn't set up the EIP-7702 delegation.\n` +
//         failures.map((f) => `· ${f}`).join("\n") +
//         (hint ? `\n${hint}` : ""),
//     );
//   }
// 
//   /** Refresh every read (code, flags, interval, stakes) after a flow step. */
//   function refresh() {
//     void queryClient.invalidateQueries();
//   }
// 
//   /** Full opt-in: delegate 7702 (if needed) → configure(true, period) → enroll
//    * every validator the user delegates to with the keeper. */
//   async function enable(periodSeconds: number): Promise<void> {
//     if (!address) throw new Error("Connect a wallet first.");
//     setAction("enable");
//     setError(null);
//     try {
//       if (!delegated) {
//         await submitAuthorization(autoCompound, true);
//       }
//       const hash = await writeAsync({
//         address,
//         abi: autoCompoundAbi,
//         functionName: "configure",
//         args: [true, BigInt(periodSeconds)],
//       });
//       onTx(hash, `Enable auto-restake (every ${periodSeconds}s)`);
//       await publicClient!.waitForTransactionReceipt({ hash });
//       for (const id of myValidatorIds) {
//         await syncEnrollmentPair("POST", address, id);
//       }
//       refresh();
//     } catch (e) {
//       setError(fail(e));
//     } finally {
//       setAction(null);
//     }
//   }
// 
//   /** Pause (keep the delegation and interval, stop compounding). */
//   async function pause(): Promise<void> {
//     if (!address) throw new Error("Connect a wallet first.");
//     setAction("pause");
//     setError(null);
//     try {
//       const hash = await writeAsync({
//         address,
//         abi: autoCompoundAbi,
//         functionName: "setAutoCompoundEnabled",
//         args: [false],
//       });
//       onTx(hash, "Pause auto-restake");
//       await publicClient!.waitForTransactionReceipt({ hash });
//       refresh();
//     } catch (e) {
//       setError(fail(e));
//     } finally {
//       setAction(null);
//     }
//   }
// 
//   /** Resume with the previously stored interval (0 → keeper default). */
//   async function resume(): Promise<void> {
//     if (!address) throw new Error("Connect a wallet first.");
//     setAction("resume");
//     setError(null);
//     try {
//       const hash = await writeAsync({
//         address,
//         abi: autoCompoundAbi,
//         functionName: "setAutoCompoundEnabled",
//         args: [true],
//       });
//       onTx(hash, "Resume auto-restake");
//       await publicClient!.waitForTransactionReceipt({ hash });
//       for (const id of myValidatorIds) {
//         await syncEnrollmentPair("POST", address, id);
//       }
//       refresh();
//     } catch (e) {
//       setError(fail(e));
//     } finally {
//       setAction(null);
//     }
//   }
// 
//   /** Change the restake interval (requires delegation; the flag can stay off). */
//   async function setPeriod(seconds: number): Promise<void> {
//     if (!address) throw new Error("Connect a wallet first.");
//     setAction("interval");
//     setError(null);
//     try {
//       const hash = await writeAsync({
//         address,
//         abi: autoCompoundAbi,
//         functionName: "setRestakeInterval",
//         args: [BigInt(seconds)],
//       });
//       onTx(hash, `Restake interval → ${seconds}s`);
//       await publicClient!.waitForTransactionReceipt({ hash });
//       refresh();
//     } catch (e) {
//       setError(fail(e));
//     } finally {
//       setAction(null);
//     }
//   }
// 
//   /** Per-validator exclusion (keeper skips it) + enrollment sync. */
//   async function setValidatorExcluded(validatorId: bigint, excluded: boolean): Promise<void> {
//     if (!address) throw new Error("Connect a wallet first.");
//     setAction("exclude");
//     setError(null);
//     try {
//       const hash = await writeAsync({
//         address,
//         abi: autoCompoundAbi,
//         functionName: "setValidatorExcluded",
//         args: [validatorId, excluded],
//       });
//       onTx(hash, `${excluded ? "Exclude" : "Include"} validator #${validatorId} from auto-restake`);
//       await publicClient!.waitForTransactionReceipt({ hash });
//       await syncEnrollmentPair(excluded ? "DELETE" : "POST", address, validatorId);
//       refresh();
//     } catch (e) {
//       setError(fail(e));
//     } finally {
//       setAction(null);
//     }
//   }
// 
//   /** Full revocation: empty-designator authorization clears the delegation
//    * (restores the wallet, lifts the 10 MON floor) + unenrolls every pair. */
//   async function revoke(): Promise<void> {
//     if (!address) throw new Error("Connect a wallet first.");
//     setAction("revoke");
//     setError(null);
//     try {
//       await submitAuthorization(zeroAddress, false);
//       for (const id of myValidatorIds) {
//         try {
//           await syncEnrollmentPair("DELETE", address, id);
//         } catch {
//           /* backend unreachable — keeper gates will skip the pair anyway */
//         }
//       }
//       refresh();
//     } catch (e) {
//       setError(fail(e));
//     } finally {
//       setAction(null);
//     }
//   }
// 
//   return {
//     busy,
//     action,
//     error,
//     clearError: () => {
//       setError(null);
//       resetWrite();
//     },
//     enable,
//     pause,
//     resume,
//     setPeriod,
//     setValidatorExcluded,
//     revoke,
//   };
// }
// 
// ── vault flows (spec §7 — the primary path for extension wallets) ──────────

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
  const [action, setAction] = useState<VaultAction>(null);
  const [error, setError] = useState<Error | null>(null);

  const busy = action !== null || writePending;

  const fail = (e: unknown): Error =>
    e instanceof Error ? e : new Error(String(e));

  function refresh() {
    void queryClient.invalidateQueries();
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
        await syncEnrollmentPair("POST", address, id, vault);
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
        await syncEnrollmentPair("POST", address, id, vault);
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

