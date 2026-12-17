// Hand-written ABIs, mirrored from the contracts repo
// (scripts/common/schema/monad-staking.ts + generated auto-compound.ts /
// auto-compound-vault.ts). Keep in sync when the contracts repo changes.

import type { Address } from "viem";

/** Monad native staking precompile. Getters are `nonpayable` on purpose
 * (STATICCALL reverts) — eth_call works because it is a plain CALL. */
export const STAKING_PRECOMPILE: Address =
  "0x0000000000000000000000000000000000001000";

export const monadStakingAbi = [
  {
    type: "function",
    name: "delegate",
    stateMutability: "payable",
    inputs: [{ name: "validatorId", type: "uint64" }],
    outputs: [{ name: "success", type: "bool" }],
  },
  {
    type: "function",
    name: "undelegate",
    stateMutability: "nonpayable",
    inputs: [
      { name: "validatorId", type: "uint64" },
      { name: "amount", type: "uint256" },
      { name: "withdrawId", type: "uint8" },
    ],
    outputs: [{ name: "success", type: "bool" }],
  },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [
      { name: "validatorId", type: "uint64" },
      { name: "withdrawId", type: "uint8" },
    ],
    outputs: [{ name: "success", type: "bool" }],
  },
  {
    type: "function",
    name: "compound",
    stateMutability: "nonpayable",
    inputs: [{ name: "validatorId", type: "uint64" }],
    outputs: [{ name: "success", type: "bool" }],
  },
  {
    type: "function",
    name: "claimRewards",
    stateMutability: "nonpayable",
    inputs: [{ name: "validatorId", type: "uint64" }],
    outputs: [{ name: "success", type: "bool" }],
  },
  {
    type: "function",
    name: "getDelegator",
    stateMutability: "nonpayable",
    inputs: [
      { name: "validatorId", type: "uint64" },
      { name: "delegator", type: "address" },
    ],
    outputs: [
      { name: "stake", type: "uint256" },
      { name: "accRewardPerToken", type: "uint256" },
      { name: "unclaimedRewards", type: "uint256" },
      { name: "deltaStake", type: "uint256" },
      { name: "nextDeltaStake", type: "uint256" },
      { name: "deltaEpoch", type: "uint64" },
      { name: "nextDeltaEpoch", type: "uint64" },
    ],
  },
  {
    type: "function",
    name: "getEpoch",
    stateMutability: "nonpayable",
    inputs: [],
    outputs: [
      { name: "epoch", type: "uint64" },
      { name: "inEpochDelayPeriod", type: "bool" },
    ],
  },
  {
    type: "function",
    name: "getWithdrawalRequest",
    stateMutability: "nonpayable",
    inputs: [
      { name: "validatorId", type: "uint64" },
      { name: "delegator", type: "address" },
      { name: "withdrawId", type: "uint8" },
    ],
    outputs: [
      { name: "withdrawalAmount", type: "uint256" },
      { name: "accRewardPerToken", type: "uint256" },
      { name: "withdrawEpoch", type: "uint64" },
    ],
  },
  {
    type: "function",
    name: "getDelegations",
    stateMutability: "nonpayable",
    inputs: [
      { name: "delegator", type: "address" },
      { name: "startValId", type: "uint64" },
    ],
    outputs: [
      { name: "done", type: "bool" },
      { name: "nextValId", type: "uint64" },
      { name: "valIds", type: "uint64[]" },
    ],
  },
  {
    type: "function",
    name: "getExecutionValidatorSet",
    stateMutability: "nonpayable",
    inputs: [{ name: "startIndex", type: "uint32" }],
    outputs: [
      { name: "done", type: "bool" },
      { name: "nextIndex", type: "uint32" },
      { name: "valIds", type: "uint64[]" },
    ],
  },
  {
    type: "function",
    name: "getValidator",
    stateMutability: "nonpayable",
    inputs: [{ name: "validatorId", type: "uint64" }],
    outputs: [
      { name: "authAddress", type: "address" },
      { name: "flags", type: "uint64" },
      { name: "stake", type: "uint256" },
      { name: "accRewardPerToken", type: "uint256" },
      { name: "commission", type: "uint256" },
      { name: "unclaimedRewards", type: "uint256" },
      { name: "consensusStake", type: "uint256" },
      { name: "consensusCommission", type: "uint256" },
      { name: "snapshotStake", type: "uint256" },
      { name: "snapshotCommission", type: "uint256" },
      { name: "secpPubkey", type: "bytes" },
      { name: "blsPubkey", type: "bytes" },
    ],
  },
] as const;

/** AutoCompound v2 (EIP-7702 delegation target) — canonical CREATE2 address
 * 0xB1B1d393bFfBD07CA84b09DBe4B92B9775d9cF5E on every chain. */
export const autoCompoundAbi = [
  {
    type: "function",
    name: "autoCompoundEnabled",
    inputs: [],
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "restakeIntervalSeconds",
    inputs: [],
    outputs: [{ name: "", type: "uint64" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "validatorExcluded",
    inputs: [{ name: "validatorId", type: "uint64" }],
    outputs: [{ name: "excluded", type: "bool" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "setAutoCompoundEnabled",
    inputs: [{ name: "enabled", type: "bool" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "setRestakeInterval",
    inputs: [{ name: "intervalSeconds", type: "uint64" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "setValidatorExcluded",
    inputs: [
      { name: "validatorId", type: "uint64" },
      { name: "excluded", type: "bool" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "configure",
    inputs: [
      { name: "enabled", type: "bool" },
      { name: "intervalSeconds", type: "uint64" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "compoundFor",
    inputs: [{ name: "validatorId", type: "uint64" }],
    outputs: [{ name: "success", type: "bool" }],
    stateMutability: "nonpayable",
  },
] as const;

/**
 * AutoCompoundVault — the spec §7 per-user vault fallback. The vault is the
 * DELEGATOR itself (no EIP-7702): owner-only staking/config, permissionless
 * compoundFor for the keeper. Mirrors the generated
 * scripts/common/schema/abi/auto-compound-vault.ts (contracts repo).
 */
export const autoCompoundVaultAbi = [
  {
    type: "constructor",
    inputs: [{ name: "owner_", type: "address" }],
    stateMutability: "payable",
  },
  { type: "receive", stateMutability: "payable" },
  {
    type: "function",
    name: "owner",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "deposit",
    inputs: [],
    outputs: [],
    stateMutability: "payable",
  },
  {
    type: "function",
    name: "withdrawTo",
    inputs: [{ name: "amount", type: "uint256" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "delegate",
    inputs: [{ name: "validatorId", type: "uint64" }],
    outputs: [{ name: "success", type: "bool" }],
    stateMutability: "payable",
  },
  {
    type: "function",
    name: "undelegate",
    inputs: [
      { name: "validatorId", type: "uint64" },
      { name: "amount", type: "uint256" },
      { name: "withdrawId", type: "uint8" },
    ],
    outputs: [{ name: "success", type: "bool" }],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "withdraw",
    inputs: [
      { name: "validatorId", type: "uint64" },
      { name: "withdrawId", type: "uint8" },
    ],
    outputs: [{ name: "success", type: "bool" }],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "claimRewards",
    inputs: [{ name: "validatorId", type: "uint64" }],
    outputs: [{ name: "success", type: "bool" }],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "autoCompoundEnabled",
    inputs: [],
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "validatorExcluded",
    inputs: [{ name: "validatorId", type: "uint64" }],
    outputs: [{ name: "excluded", type: "bool" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "restakeIntervalSeconds",
    inputs: [],
    outputs: [{ name: "", type: "uint64" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "setAutoCompoundEnabled",
    inputs: [{ name: "enabled", type: "bool" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "setValidatorExcluded",
    inputs: [
      { name: "validatorId", type: "uint64" },
      { name: "excluded", type: "bool" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "setRestakeInterval",
    inputs: [{ name: "intervalSeconds", type: "uint64" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "configure",
    inputs: [
      { name: "enabled", type: "bool" },
      { name: "intervalSeconds", type: "uint64" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "compoundFor",
    inputs: [{ name: "validatorId", type: "uint64" }],
    outputs: [{ name: "success", type: "bool" }],
    stateMutability: "nonpayable",
  },
] as const;
