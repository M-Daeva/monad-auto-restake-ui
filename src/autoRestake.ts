import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  usePublicClient,
  useWalletClient,
  useWriteContract,
} from "wagmi";
import { signAuthorization } from "viem/actions";
import { privateKeyToAccount, signAuthorization as signAuthorizationLocal } from "viem/accounts";
import { verifyAuthorization } from "viem/utils";
import {
  concatHex,
  numberToHex,
  toRlp,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { autoCompoundAbi } from "./abis";
import { BACKEND_URL } from "./networks";
import type { OnTx } from "./types";

/**
 * Auto-restake flow: EIP-7702 delegation + on-chain config + keeper
 * enrollment, per docs/autocompound-spec.md §7.
 *
 * Delegation (spec §3.1, D8 — self-submission nonce rule verified on
 * solonet). Three paths, tried in order:
 *   1. wallet_signAuthorization + backend relay (native support; the user
 *      pays no gas; third-party submission, plain current nonce);
 *   2. eth_sign over the authorization preimage + backend relay — the
 *      workhorse for Rabby (which has eth_sign but neither of the other
 *      two), verified client-side with verifyAuthorization before relaying;
 *   3. wallet-submitted type-0x04 transaction (self-submission, auth
 *      nonce + 1) — last resort when the backend is unreachable.
 *
 * Browser extension wallets (Rabby AND MetaMask, as of 2026) support NONE of
 * the three — Rabby blocks eth_sign and refuses type-4 ("EIP-7702 is not
 * supported yet", RabbyHub/Rabby #3102); MetaMask rejects external type-4
 * and has no eth_sign. Only embedded wallets (Privy/Dynamic) implement
 * wallet_signAuthorization. For the localnet/testnet DEMO the UI therefore
 * also offers developer-mode local signing: the dev account's private key
 * signs the authorization in the page (viem local account, verified against
 * the connected address), the backend relays it, and every other step stays
 * plain wallet transactions. The product-grade answer for extension wallets
 * is the spec §7 vault fallback — see the user's decision.
 */

export type AutoRestakeAction =
  | "enable"
  | "pause"
  | "resume"
  | "revoke"
  | "interval"
  | "exclude"
  | null;

export interface AutoRestakeArgs {
  chainId: number;
  autoCompound: Address;
  address?: Address;
  delegated: boolean;
  /** validators the user currently delegates to (for keeper enrollment) */
  myValidatorIds: bigint[];
  onTx: OnTx;
}

/** Add/remove a (delegator, validator) pair from the keeper's enrollment set. */
export async function syncEnrollmentPair(
  op: "POST" | "DELETE",
  delegator: Address,
  validatorId: bigint,
): Promise<void> {
  const res = await fetch(`${BACKEND_URL}/enrollment`, {
    method: op,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ delegator, validatorId: Number(validatorId) }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(`enrollment ${op}: ${(body as { error?: string }).error ?? res.statusText}`);
  }
}

export function useAutoRestake(args: AutoRestakeArgs) {
  const { chainId, autoCompound, address, delegated, myValidatorIds, onTx } = args;
  const queryClient = useQueryClient();
  const publicClient = usePublicClient({ chainId });
  const { data: walletClient } = useWalletClient({ chainId });
  const {
    mutateAsync: writeAsync,
    isPending: writePending,
    reset: resetWrite,
  } = useWriteContract();
  const [action, setAction] = useState<AutoRestakeAction>(null);
  const [error, setError] = useState<Error | null>(null);

  const busy = action !== null || writePending;

  const fail = (e: unknown): Error =>
    e instanceof Error ? e : new Error(String(e));

  /**
   * Submit a signed authorization. Three paths, in order of preference:
   *
   * 1. wallet_signAuthorization + backend relay (native support — embedded
   *    wallets; the user pays no gas; third-party submission uses the PLAIN
   *    current nonce, D8);
   * 2. eth_sign over the authorization preimage (0x05 ‖ rlp([chainId,
   *    address, nonce])) + backend relay — works with Rabby, which exposes
   *    eth_sign but neither wallet_signAuthorization nor external type-4
   *    sends; the signature is verified client-side before relaying;
   * 3. the wallet submits its own type-0x04 transaction (self-submission —
   *    the auth is signed with nonce + 1 because the tx consumes the nonce
   *    first; D8). Last resort when the backend is unreachable.
   *
   * `expectDelegated` distinguishes attach (code must appear) from
   * revocation (code must clear).
   */
  async function submitAuthorization(
    target: Address,
    expectDelegated: boolean,
    localKey?: Hex,
  ): Promise<void> {
    if (!address || !walletClient || !publicClient) {
      throw new Error("Connect a wallet first.");
    }
    const nonce = await publicClient.getTransactionCount({
      address,
      blockTag: "pending",
    });
    const failures: string[] = [];
    const label = expectDelegated ? "Enable 7702 delegation" : "Revoke 7702 delegation";

    const codeMatches = async (): Promise<boolean> => {
      const code = (await publicClient!.getCode({ address })) ?? "0x";
      return (code !== "0x") === expectDelegated;
    };

    async function relay(
      authorization: { address: Address; chainId: number; nonce: number; yParity: number; r: Hex; s: Hex },
      pathLabel: string,
    ): Promise<void> {
      const res = await fetch(`${BACKEND_URL}/relay/authorization`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ authorization }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      const { txHash } = (await res.json()) as { txHash: `0x${string}` };
      onTx(txHash, `${label} (${pathLabel})`);
      await publicClient!.waitForTransactionReceipt({ hash: txHash });
      if (!(await codeMatches())) {
        throw new Error("the relay tx confirmed but the delegation state didn't change");
      }
    }

    // path 0 (developer mode): the dev account's key signs the authorization
    // in the page; the backend relays it. Only for localnet/testnet dev
    // accounts — the key must match the connected address.
    if (localKey) {
      const account = privateKeyToAccount(localKey);
      if (account.address.toLowerCase() !== address.toLowerCase()) {
        throw new Error(
          "The pasted private key doesn't match the connected wallet address — it would delegate the wrong account.",
        );
      }
      const signed = await signAuthorizationLocal({
        contractAddress: target,
        chainId,
        nonce, // third-party submission — plain current nonce (D8)
        privateKey: localKey,
      });
      await relay(
        {
          address: signed.address,
          chainId: signed.chainId,
          nonce: Number(signed.nonce),
          yParity: Number(signed.yParity),
          r: signed.r,
          s: signed.s,
        },
        "dev-mode local signing",
      );
      return;
    }

    // path 1: native wallet authorization signing
    try {
      const signed = await signAuthorization(walletClient, {
        contractAddress: target,
        chainId,
        nonce,
      });
      await relay(
        {
          address: signed.address,
          chainId: signed.chainId,
          nonce: Number(signed.nonce),
          yParity: Number(signed.yParity),
          r: signed.r,
          s: signed.s,
        },
        "wallet-signed",
      );
      return;
    } catch (e) {
      console.warn("[auto-restake] path 1 (wallet_signAuthorization + relay) failed:", fail(e));
      failures.push(`wallet-signed auth: ${fail(e).message.split("\n")[0]}`);
    }

    // path 2: eth_sign over the authorization preimage. The wallet signs
    // keccak256(message) directly, so signing the preimage yields exactly the
    // EIP-7702 digest signature. Rabby shows a "Sign message" warning — the
    // signature is verified with verifyAuthorization before it is relayed.
    try {
      const preimage = concatHex([
        "0x05",
        toRlp([numberToHex(chainId), target, nonce ? numberToHex(nonce) : "0x"]),
      ]);
      const sigHex = (await walletClient.request({
        method: "eth_sign",
        params: [address, preimage],
      } as never)) as Hex;
      const r = `0x${sigHex.slice(2, 66)}` as Hex;
      const s = `0x${sigHex.slice(66, 130)}` as Hex;
      const v = parseInt(sigHex.slice(130, 132) || "0", 16);
      const yParity = v >= 27 ? v - 27 : v;
      const authorization = { address: target, chainId, nonce };
      const valid = await verifyAuthorization({
        address,
        authorization,
        signature: { r, s, yParity },
      });
      if (!valid) {
        throw new Error("the wallet returned a signature that doesn't verify against the authorization");
      }
      await relay({ ...authorization, yParity, r, s }, "eth_sign");
      return;
    } catch (e) {
      console.warn("[auto-restake] path 2 (eth_sign + relay) failed:", fail(e));
      failures.push(`eth_sign auth: ${fail(e).message.split("\n")[0]}`);
    }

    // path 3: the wallet submits its own type-0x04 transaction
    try {
      const hash = await walletClient.sendTransaction({
        to: address,
        value: 0n,
        data: "0x",
        type: "eip7702",
        authorizationList: [{ address: target, chainId, nonce: nonce + 1 }],
      });
      onTx(hash, `${label} (wallet type-4)`);
      await publicClient.waitForTransactionReceipt({ hash });
      if (!(await codeMatches())) {
        throw new Error(
          "the tx confirmed but the delegation didn't stick — the wallet likely signed the authorization with the wrong nonce",
        );
      }
      return;
    } catch (e) {
      console.warn("[auto-restake] path 3 (wallet type-4) failed:", fail(e));
      failures.push(`wallet type-4 tx: ${fail(e).message.split("\n")[0]}`);
    }

    const hint = failures.some((f) => f.includes("fetch") || f.includes("Failed"))
      ? `The UI backend also looks unreachable — start it in the contracts repo (bun run server) so the relay paths can work.`
      : failures.some((f) => f.includes("method not found") || f.includes("not supported"))
        ? "Your wallet exposes neither authorization signing nor eth_sign — Rabby supports eth_sign (approve its Sign-message prompt)."
        : "";
    throw new Error(
      `Couldn't set up the EIP-7702 delegation.\n` +
        failures.map((f) => `· ${f}`).join("\n") +
        (hint ? `\n${hint}` : ""),
    );
  }

  /** Refresh every read (code, flags, interval, stakes) after a flow step. */
  function refresh() {
    void queryClient.invalidateQueries();
  }

  /** Full opt-in: delegate 7702 (if needed) → configure(true, period) → enroll
   * every validator the user delegates to with the keeper. */
  async function enable(periodSeconds: number): Promise<void> {
    await doEnable(periodSeconds);
  }

  /** Developer-mode enable: the authorization is signed locally with the
   * pasted dev key; everything else goes through the wallet as usual. */
  async function enableWithKey(periodSeconds: number, localKey: Hex): Promise<void> {
    await doEnable(periodSeconds, localKey);
  }

  async function doEnable(periodSeconds: number, localKey?: Hex): Promise<void> {
    if (!address) throw new Error("Connect a wallet first.");
    setAction("enable");
    setError(null);
    try {
      if (!delegated) {
        await submitAuthorization(autoCompound, true, localKey);
      }
      const hash = await writeAsync({
        address,
        abi: autoCompoundAbi,
        functionName: "configure",
        args: [true, BigInt(periodSeconds)],
      });
      onTx(hash, `Enable auto-restake (every ${periodSeconds}s)`);
      await publicClient!.waitForTransactionReceipt({ hash });
      for (const id of myValidatorIds) {
        await syncEnrollmentPair("POST", address, id);
      }
      refresh();
    } catch (e) {
      setError(fail(e));
    } finally {
      setAction(null);
    }
  }

  /** Pause (keep the delegation and interval, stop compounding). */
  async function pause(): Promise<void> {
    if (!address) throw new Error("Connect a wallet first.");
    setAction("pause");
    setError(null);
    try {
      const hash = await writeAsync({
        address,
        abi: autoCompoundAbi,
        functionName: "setAutoCompoundEnabled",
        args: [false],
      });
      onTx(hash, "Pause auto-restake");
      await publicClient!.waitForTransactionReceipt({ hash });
      refresh();
    } catch (e) {
      setError(fail(e));
    } finally {
      setAction(null);
    }
  }

  /** Resume with the previously stored interval (0 → keeper default). */
  async function resume(): Promise<void> {
    if (!address) throw new Error("Connect a wallet first.");
    setAction("resume");
    setError(null);
    try {
      const hash = await writeAsync({
        address,
        abi: autoCompoundAbi,
        functionName: "setAutoCompoundEnabled",
        args: [true],
      });
      onTx(hash, "Resume auto-restake");
      await publicClient!.waitForTransactionReceipt({ hash });
      for (const id of myValidatorIds) {
        await syncEnrollmentPair("POST", address, id);
      }
      refresh();
    } catch (e) {
      setError(fail(e));
    } finally {
      setAction(null);
    }
  }

  /** Change the restake interval (requires delegation; the flag can stay off). */
  async function setPeriod(seconds: number): Promise<void> {
    if (!address) throw new Error("Connect a wallet first.");
    setAction("interval");
    setError(null);
    try {
      const hash = await writeAsync({
        address,
        abi: autoCompoundAbi,
        functionName: "setRestakeInterval",
        args: [BigInt(seconds)],
      });
      onTx(hash, `Restake interval → ${seconds}s`);
      await publicClient!.waitForTransactionReceipt({ hash });
      refresh();
    } catch (e) {
      setError(fail(e));
    } finally {
      setAction(null);
    }
  }

  /** Per-validator exclusion (keeper skips it) + enrollment sync. */
  async function setValidatorExcluded(validatorId: bigint, excluded: boolean): Promise<void> {
    if (!address) throw new Error("Connect a wallet first.");
    setAction("exclude");
    setError(null);
    try {
      const hash = await writeAsync({
        address,
        abi: autoCompoundAbi,
        functionName: "setValidatorExcluded",
        args: [validatorId, excluded],
      });
      onTx(hash, `${excluded ? "Exclude" : "Include"} validator #${validatorId} from auto-restake`);
      await publicClient!.waitForTransactionReceipt({ hash });
      await syncEnrollmentPair(excluded ? "DELETE" : "POST", address, validatorId);
      refresh();
    } catch (e) {
      setError(fail(e));
    } finally {
      setAction(null);
    }
  }

  /** Full revocation: empty-designator authorization clears the delegation
   * (restores the wallet, lifts the 10 MON floor) + unenrolls every pair. */
  async function revoke(): Promise<void> {
    await doRevoke();
  }

  /** Developer-mode revocation (locally signed empty-designator auth). */
  async function revokeWithKey(localKey: Hex): Promise<void> {
    await doRevoke(localKey);
  }

  async function doRevoke(localKey?: Hex): Promise<void> {
    if (!address) throw new Error("Connect a wallet first.");
    setAction("revoke");
    setError(null);
    try {
      await submitAuthorization(zeroAddress, false, localKey);
      for (const id of myValidatorIds) {
        try {
          await syncEnrollmentPair("DELETE", address, id);
        } catch {
          /* backend unreachable — keeper gates will skip the pair anyway */
        }
      }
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
    enable,
    enableWithKey,
    pause,
    resume,
    setPeriod,
    setValidatorExcluded,
    revoke,
    revokeWithKey,
  };
}
