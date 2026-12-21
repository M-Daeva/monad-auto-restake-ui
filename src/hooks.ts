import { useQuery } from "@tanstack/react-query";
import { useRef } from "react";
import { usePublicClient, useReadContract } from "wagmi";
import type { Address, Hex } from "viem";
import { autoCompoundVaultAbi, monadStakingAbi, STAKING_PRECOMPILE } from "./abis";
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

// ── backend /info (faucet policy, keeper, epoch, enrollment) ─────────────────

export interface ServerInfo {
  network: string;
  chainId: number;
  block: string;
  epoch: { epoch: string; inDelay: boolean; length: number; delay: number } | null;
  faucet: { enabled: boolean; amountMon: number; cooldownSec: number };
  keeper: Address;
  enrollment: { delegator: Address; vault: Address; validatorId: number }[];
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
  /** compressed secp256k1 pubkey (33 bytes) — keys the validator-info directory */
  secpPubkey: Hex;
}

/** getValidator's 12-field tuple → ValidatorInfo. */
type GetValidatorRaw = readonly [
  Address,
  bigint,
  bigint,
  bigint,
  bigint,
  bigint,
  bigint,
  bigint,
  bigint,
  bigint,
  Hex,
  Hex,
];

function toValidatorInfo(id: bigint, raw: GetValidatorRaw): ValidatorInfo {
  return {
    id,
    authAddress: raw[0],
    flags: raw[1],
    stake: raw[2],
    commission: raw[4],
    secpPubkey: raw[10],
  };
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
        out.push(toValidatorInfo(ids[i], r as unknown as GetValidatorRaw));
      });
      return out.sort((a, b) => (a.stake > b.stake ? -1 : 1));
    },
    enabled: enabled && !!chainId && !!publicClient,
    refetchInterval: chainId === 20143 ? 15_000 : 60_000,
  });
}

// ── validator display names (community validator-info directory) ─────────────
// The staking precompile knows nothing human-readable, and MRC-13 on-chain
// registries are still nascent (one validator registered on testnet). What
// explorers read today is the curated directory at
// https://github.com/monad-developers/validator-info — one JSON per validator,
// named after the validator's compressed secp256k1 pubkey (the same bytes the
// precompile returns as secpPubkey). One small request per validator in the
// active set, fetched from raw.githubusercontent.com (always current, CORS
// open), chunked to stay polite.

const VALIDATOR_INFO_URL =
  "https://raw.githubusercontent.com/monad-developers/validator-info/main";

/** Directory per chain; solonet validators aren't listed there. */
function validatorInfoDir(chainId: number | undefined): "testnet" | "mainnet" | null {
  if (chainId === 10143) return "testnet";
  if (chainId === 143) return "mainnet";
  return null;
}

/** Strip 0x + verify the 33-byte compressed key shape (0x + 66 hex) before
 * use in a URL — the validator-info filenames are exactly those 66 hex chars. */
function infoFileKey(secpPubkey: Hex): string | null {
  const key = secpPubkey.toLowerCase();
  if (!key.startsWith("0x") || key.length !== 68) return null;
  return key.slice(2);
}

/**
 * Human-readable validator names (validator id → name) from the off-chain
 * validator-info directory. Testnet/mainnet only; keyed by the active set's
 * secp keys so a newly joined validator triggers a refetch immediately.
 */
export function useValidatorNames(chainId: number | undefined, enabled: boolean) {
  const active = useActiveValidators(chainId, enabled);
  const dir = validatorInfoDir(chainId);
  const secpKeys = (active.data ?? [])
    .map((v) => infoFileKey(v.secpPubkey))
    .filter((k): k is string => k !== null)
    .sort()
    .join(",");
  return useQuery({
    queryKey: ["validator-names", chainId, secpKeys],
    queryFn: async () => {
      const out = new Map<bigint, string>();
      if (dir === null) return out;
      // id → file key; the file's declared id must match the on-chain id
      // holding that secp key, so a re-used key can't mislabel anyone.
      const byKey = new Map(
        (active.data ?? [])
          .map((v) => [infoFileKey(v.secpPubkey), v.id] as const)
          .filter((p): p is readonly [string, bigint] => p[0] !== null),
      );
      const pairs = [...byKey.entries()];
      const CONCURRENCY = 10;
      for (let i = 0; i < pairs.length; i += CONCURRENCY) {
        await Promise.all(
          pairs.slice(i, i + CONCURRENCY).map(async ([key, id]) => {
            try {
              const res = await fetch(`${VALIDATOR_INFO_URL}/${dir}/${key}.json`);
              if (!res.ok) return;
              const data = (await res.json()) as {
                id?: number | string;
                name?: string;
                decommissioned?: boolean;
              };
              const name = typeof data.name === "string" ? data.name.trim() : "";
              if (!name || data.decommissioned) return;
              if (data.id !== undefined && data.id !== null && String(data.id) !== id.toString())
                return;
              out.set(id, name);
            } catch {
              /* malformed JSON / network hiccup — no name for this one */
            }
          }),
        );
      }
      return out;
    },
    enabled: enabled && dir !== null && !!active.data?.length,
    staleTime: 6 * 60 * 60 * 1000,
    gcTime: 24 * 60 * 60 * 1000,
    retry: false,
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
          validator = toValidatorInfo(id, v as unknown as GetValidatorRaw);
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

// ── vault state (spec §3) ────────────────────────────────────────────────────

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
