import { useQuery } from "@tanstack/react-query";
import { useRef } from "react";
import { usePublicClient, useReadContract } from "wagmi";
import type { Address } from "viem";
import { autoCompoundAbi, autoCompoundVaultAbi, monadStakingAbi, STAKING_PRECOMPILE } from "./abis";
import { BACKEND_URL, type NetworkPreset } from "./networks";

/**
 * Batch precompile reads via Promise.all of readContract — NEVER viem's
 * `client.multicall` here: in this viem version that routes through the
 * Multicall3 CONTRACT (not deployed on solonet — "Chain does not support
 * contract 'multicall3'"), and its aggregate3 uses STATICCALL, which the
 * staking precompile rejects outright. Concurrent readContract calls are
 * merged into one HTTP request by the batch transport (config.ts sets
 * batchSize: 100), and each eth_call is a plain CALL — precompile-safe.
 */
async function safeRead<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch {
    return null;
  }
}

// ── backend /info (faucet policy, keeper, AutoCompound address) ──────────────

export interface ServerInfo {
  network: string;
  chainId: number;
  block: string;
  epoch: { epoch: string; inDelay: boolean; length: number; delay: number } | null;
  autoCompound: Address;
  autoCompoundDeployed: boolean;
  faucet: { enabled: boolean; amountMon: number; cooldownSec: number };
  keeper: Address;
  enrollment: { delegator: Address; vault?: Address; validatorId: number }[];
}

export function useServerInfo(enabled: boolean) {
  return useQuery<ServerInfo>({
    queryKey: ["server-info"],
    queryFn: async () => {
      const res = await fetch(`${BACKEND_URL}/info`);
      if (!res.ok) throw new Error(`backend /info: HTTP ${res.status}`);
      return res.json();
    },
    enabled,
    refetchInterval: 30_000,
    retry: false,
  });
}

// ── epoch clock + block cadence (epoch duration for countdowns) ──────────────

export function useEpochClock(chainId: number, preset: NetworkPreset) {
  const publicClient = usePublicClient({ chainId });
  const prev = useRef<{ block: bigint; ts: bigint; bps: number } | null>(null);

  const cadence = useQuery({
    queryKey: ["cadence", chainId],
    queryFn: async () => {
      const block = await publicClient!.getBlock();
      const p = prev.current;
      let bps = p?.bps ?? preset.epochLengthBlocks / preset.epochSecondsFallback;
      if (p && block.number > p.block && block.timestamp > p.ts) {
        bps = Number(block.number - p.block) / Number(block.timestamp - p.ts);
      }
      prev.current = { block: block.number, ts: block.timestamp, bps };
      return bps;
    },
    enabled: !!publicClient,
    refetchInterval: 30_000,
  });

  const epochQ = useReadContract({
    address: STAKING_PRECOMPILE,
    abi: monadStakingAbi,
    functionName: "getEpoch",
    chainId,
    query: {
      refetchInterval: preset.key === "localnet" ? 10_000 : 30_000,
    },
  });

  const bps = cadence.data ?? preset.epochLengthBlocks / preset.epochSecondsFallback;
  return {
    epoch: epochQ.data?.[0] as bigint | undefined,
    inDelay: epochQ.data?.[1] as boolean | undefined,
    bps,
    /** measured epoch duration in seconds (fallback while the cadence warms up) */
    epochSeconds: preset.epochLengthBlocks / bps,
    isLoading: epochQ.isLoading,
  };
}

// ── the active validator set ─────────────────────────────────────────────────

export interface ValidatorInfo {
  id: bigint;
  authAddress: Address;
  stake: bigint;
  commission: bigint;
  flags: bigint;
}

/** getExecutionValidatorSet (paginated, 100/page) + getValidator per id.
 * Uses the client's batch transport — NOT wagmi's useReadContracts, whose
 * Multicall3 staticcall reverts on the precompile. */
export function useActiveValidators(chainId: number | undefined, enabled: boolean) {
  const publicClient = usePublicClient({ chainId });
  return useQuery({
    queryKey: ["validators", chainId],
    queryFn: async () => {
      const ids: bigint[] = [];
      let startIndex = 0;
      for (let page = 0; page < 20; page++) {
        const result = await publicClient!.readContract({
          address: STAKING_PRECOMPILE,
          abi: monadStakingAbi,
          functionName: "getExecutionValidatorSet",
          args: [startIndex],
        });
        const [done, nextIndex, pageIds] = result as [boolean, bigint, readonly bigint[]];
        ids.push(...pageIds);
        if (done) break;
        startIndex = Number(nextIndex);
      }
      const details = await Promise.all(
        ids.map((id) =>
          safeRead(() =>
            publicClient!.readContract({
              address: STAKING_PRECOMPILE,
              abi: monadStakingAbi,
              functionName: "getValidator",
              args: [id],
            }),
          ),
        ),
      );
      const out: ValidatorInfo[] = [];
      details.forEach((r, i) => {
        if (r === null) return;
        const [authAddress, flags, stake, , commission] = r as unknown as [
          Address,
          bigint,
          bigint,
          bigint,
          bigint,
        ];
        out.push({ id: ids[i], authAddress, stake, commission, flags });
      });
      return out.sort((a, b) => (a.stake > b.stake ? -1 : 1));
    },
    enabled: enabled && !!chainId && !!publicClient,
    refetchInterval: chainId === 20143 ? 15_000 : 60_000,
  });
}

// ── my delegations (getDelegations pagination + getDelegator per validator) ──

export interface MyDelegation {
  validatorId: bigint;
  stake: bigint;
  unclaimedRewards: bigint;
  deltaStake: bigint;
  nextDeltaStake: bigint;
  deltaEpoch: bigint;
  nextDeltaEpoch: bigint;
  validator: ValidatorInfo | null;
}

export function useMyDelegations(
  address: Address | undefined,
  chainId: number | undefined,
  enabled: boolean,
) {
  const publicClient = usePublicClient({ chainId });
  return useQuery({
    queryKey: ["delegations", address, chainId],
    queryFn: async () => {
      const ids: bigint[] = [];
      let start = 0n;
      for (let page = 0; page < 10; page++) {
        const result = await publicClient!.readContract({
          address: STAKING_PRECOMPILE,
          abi: monadStakingAbi,
          functionName: "getDelegations",
          args: [address!, start],
        });
        const [done, nextValId, pageIds] = result as [boolean, bigint, readonly bigint[]];
        ids.push(...pageIds);
        if (done) break;
        start = nextValId;
      }

      const [delegators, validators] = await Promise.all([
        Promise.all(
          ids.map((id) =>
            safeRead(() =>
              publicClient!.readContract({
                address: STAKING_PRECOMPILE,
                abi: monadStakingAbi,
                functionName: "getDelegator",
                args: [id, address!],
              }),
            ),
          ),
        ),
        Promise.all(
          ids.map((id) =>
            safeRead(() =>
              publicClient!.readContract({
                address: STAKING_PRECOMPILE,
                abi: monadStakingAbi,
                functionName: "getValidator",
                args: [id],
              }),
            ),
          ),
        ),
      ]);

      const out: MyDelegation[] = [];
      ids.forEach((id, i) => {
        const d = delegators[i];
        const v = validators[i];
        const [stake, , unclaimed, delta, nextDelta, deltaEpoch, nextDeltaEpoch] =
          d !== null
            ? (d as unknown as [bigint, bigint, bigint, bigint, bigint, bigint, bigint])
            : [0n, 0n, 0n, 0n, 0n, 0n, 0n];
        let validator: ValidatorInfo | null = null;
        if (v !== null) {
          const [authAddress, flags, vStake, , commission] = v as unknown as [
            Address,
            bigint,
            bigint,
            bigint,
            bigint,
          ];
          validator = { id, authAddress, stake: vStake, commission, flags };
        }
        out.push({
          validatorId: id,
          stake,
          unclaimedRewards: unclaimed,
          deltaStake: delta,
          nextDeltaStake: nextDelta,
          deltaEpoch,
          nextDeltaEpoch,
          validator,
        });
      });
      return out;
    },
    enabled: enabled && !!address && !!publicClient,
    refetchInterval: 15_000,
  });
}

// ── outstanding withdrawal requests (undelegate → wait → withdraw) ───────────
// The precompile has no withdrawal enumerator; empty slots read back as zeros.
// The UI probes ids 0..63 per validator (ids this UI creates always land in
// that range — it picks the first free one) plus any ids the UI has seen
// before (localStorage), so CLI-created requests with larger ids still show.

export interface WithdrawalRequest {
  validatorId: bigint;
  withdrawId: number;
  amount: bigint;
  withdrawEpoch: bigint;
}

const PROBED_WITHDRAW_IDS = Array.from({ length: 64 }, (_, i) => i);

function knownWithdrawIds(address: Address, chainId: number, validatorId: bigint): number[] {
  try {
    const raw = localStorage.getItem(`withdraw-ids:${chainId}:${address}:${validatorId}`);
    return raw ? (JSON.parse(raw) as number[]) : [];
  } catch {
    return [];
  }
}

export function rememberWithdrawId(
  address: Address,
  chainId: number,
  validatorId: bigint,
  withdrawId: number,
) {
  const key = `withdraw-ids:${chainId}:${address}:${validatorId}`;
  const known = knownWithdrawIds(address, chainId, validatorId);
  if (!known.includes(withdrawId)) {
    localStorage.setItem(key, JSON.stringify([...known, withdrawId]));
  }
}

/** Validator ids this address has EVER had a withdrawal request with, taken
 * from the localStorage keys rememberWithdrawId writes. Needed because the
 * precompile has no enumerator: after a FULL undelegate the delegation list
 * is empty (so it can't supply validator ids), but the requests still exist. */
function rememberedValidatorIds(address: Address, chainId: number): bigint[] {
  const prefix = `withdraw-ids:${chainId}:${address.toLowerCase()}:`;
  const out: bigint[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.toLowerCase().startsWith(prefix)) continue;
      const idStr = key.slice(prefix.length);
      if (/^\d+$/.test(idStr)) out.push(BigInt(idStr));
    }
  } catch {
    /* storage blocked — the delegation list still covers the active case */
  }
  return out;
}

export function useWithdrawalRequests(
  address: Address | undefined,
  delegations: MyDelegation[] | undefined,
  chainId: number | undefined,
  enabled: boolean,
) {
  const publicClient = usePublicClient({ chainId });
  // candidate validators = currently delegated ids ∪ ids from past
  // undelegates (covers the fully-undelegated case)
  const remembered =
    address && chainId !== undefined ? rememberedValidatorIds(address, chainId) : [];
  const validatorIds = [
    ...new Set([
      ...(delegations ?? []).map((d) => d.validatorId),
      ...remembered,
    ]),
  ];
  const keyIds = validatorIds.map((id) => id.toString()).join(",");
  return useQuery({
    queryKey: ["withdrawals", address, chainId, keyIds],
    queryFn: async () => {
      const out: WithdrawalRequest[] = [];
      for (const validatorId of validatorIds) {
        const ids = [
          ...new Set([...PROBED_WITHDRAW_IDS, ...knownWithdrawIds(address!, chainId!, validatorId)]),
        ];
        const results = await Promise.all(
          ids.map((wid) =>
            safeRead(() =>
              publicClient!.readContract({
                address: STAKING_PRECOMPILE,
                abi: monadStakingAbi,
                functionName: "getWithdrawalRequest",
                args: [validatorId, address!, wid],
              }),
            ),
          ),
        );
        results.forEach((r, i) => {
          if (r === null) return;
          const [amount, , withdrawEpoch] = r as unknown as [bigint, bigint, bigint];
          if (amount > 0n) {
            out.push({ validatorId, withdrawId: ids[i], amount, withdrawEpoch });
          }
        });
      }
      return out;
    },
    enabled: enabled && !!address && !!publicClient && validatorIds.length > 0,
    refetchInterval: chainId === 20143 ? 15_000 : 30_000,
  });
}

// ── per-validator exclusion flags (read through the delegated code) ──────────

export function useValidatorExcluded(
  address: Address | undefined,
  validatorIds: bigint[] | undefined,
  chainId: number | undefined,
  delegated: boolean,
) {
  const publicClient = usePublicClient({ chainId });
  return useQuery({
    queryKey: ["validator-excluded", address, chainId, validatorIds?.map((id) => id.toString()).join(",")],
    queryFn: async () => {
      const ids = validatorIds ?? [];
      if (ids.length === 0) return {} as Record<string, boolean>;
      const results = await Promise.all(
        ids.map((id) =>
          safeRead(() =>
            publicClient!.readContract({
              address: address!,
              abi: autoCompoundAbi,
              functionName: "validatorExcluded",
              args: [id],
            }),
          ),
        ),
      );
      const out: Record<string, boolean> = {};
      results.forEach((r, i) => {
        if (r === null) return;
        out[ids[i].toString()] = r as boolean;
      });
      return out;
    },
    enabled: delegated && !!address && !!publicClient && (validatorIds?.length ?? 0) > 0,
    refetchInterval: 15_000,
  });
}

// ── vault state (spec §7 fallback — the primary path for extension wallets) ──

export interface VaultState {
  /** the owner's canonical vault address (derived by the backend) */
  vault: Address;
  deployed: boolean;
  /** true when the code at the vault matches the canonical artifact */
  codeMatches: boolean;
  /** vault MON balance (deposits + claimed rewards + withdrawals paid in) */
  balance: bigint;
  autoCompoundEnabled: boolean;
  restakeIntervalSeconds: bigint;
}

export function useVaultState(
  address: Address | undefined,
  chainId: number | undefined,
  enabled: boolean,
) {
  const publicClient = usePublicClient({ chainId });
  return useQuery<VaultState>({
    queryKey: ["vault-state", address, chainId],
    queryFn: async () => {
      const res = await fetch(`${BACKEND_URL}/vault/address?owner=${address}`);
      if (!res.ok) throw new Error(`backend /vault/address: HTTP ${res.status}`);
      const s = (await res.json()) as {
        vault: Address;
        deployed: boolean;
        codeMatches: boolean;
      };
      if (!s.deployed) {
        return {
          vault: s.vault,
          deployed: false,
          codeMatches: s.codeMatches,
          balance: 0n,
          autoCompoundEnabled: false,
          restakeIntervalSeconds: 0n,
        };
      }
      const [balance, enabled_, interval] = await Promise.all([
        publicClient!.getBalance({ address: s.vault }),
        safeRead(() =>
          publicClient!.readContract({
            address: s.vault,
            abi: autoCompoundVaultAbi,
            functionName: "autoCompoundEnabled",
          }),
        ),
        safeRead(() =>
          publicClient!.readContract({
            address: s.vault,
            abi: autoCompoundVaultAbi,
            functionName: "restakeIntervalSeconds",
          }),
        ),
      ]);
      return {
        vault: s.vault,
        deployed: true,
        codeMatches: s.codeMatches,
        balance,
        autoCompoundEnabled: (enabled_ as boolean | null) ?? false,
        restakeIntervalSeconds: (interval as bigint | null) ?? 0n,
      };
    },
    enabled: enabled && !!address && !!publicClient,
    refetchInterval: 15_000,
  });
}

// ── EIP-7702 delegation state (read through the delegated EOA code) ──────────

export function useDelegationState(
  address: Address | undefined,
  chainId: number | undefined,
  enabled: boolean,
) {
  const publicClient = usePublicClient({ chainId });
  const codeQ = useQuery({
    queryKey: ["code", address, chainId],
    queryFn: async () => (await publicClient!.getCode({ address: address! })) ?? "0x",
    enabled: enabled && !!address && !!publicClient,
    refetchInterval: 10_000,
  });
  const delegated = (codeQ.data ?? "0x") !== "0x";

  const enabledQ = useReadContract({
    address: delegated ? address : undefined,
    abi: autoCompoundAbi,
    functionName: "autoCompoundEnabled",
    chainId,
    query: { enabled: delegated },
  });
  const intervalQ = useReadContract({
    address: delegated ? address : undefined,
    abi: autoCompoundAbi,
    functionName: "restakeIntervalSeconds",
    chainId,
    query: { enabled: delegated },
  });

  return {
    delegated,
    autoCompoundEnabled: delegated ? (enabledQ.data as boolean | undefined) ?? false : false,
    restakeIntervalSeconds: delegated
      ? ((intervalQ.data as bigint | undefined) ?? 0n)
      : 0n,
    isLoading: codeQ.isLoading,
  };
}
