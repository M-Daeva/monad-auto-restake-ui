import type { Address } from "viem";
import { monadMainnetRpc, monadSolonet, monadTestnetRpc } from "./chains";

/** The three deployment targets; the user picks one in the header. */
export type NetworkKey = "localnet" | "testnet" | "mainnet";

export interface RestakePeriod {
  label: string;
  seconds: number;
}

export interface NetworkPreset {
  key: NetworkKey;
  label: string;
  chainId: number;
  chainName: string;
  /** Restake-period options shown in the UI (per-cluster, per requirements). */
  restakePeriods: RestakePeriod[];
  /** Fallback epoch duration (seconds) while the live block-cadence measure warms up. */
  epochSecondsFallback: number;
  epochLengthBlocks: number;
  faucetMode: "backend" | "official" | "none";
  /** Short hint shown under the network name in the header. */
  tagline: string;
}

export const NETWORKS: Record<NetworkKey, NetworkPreset> = {
  localnet: {
    key: "localnet",
    label: "Localnet",
    chainId: monadSolonet.id,
    chainName: monadSolonet.name,
    restakePeriods: [
      { label: "1 min", seconds: 60 },
      { label: "5 min", seconds: 300 },
      { label: "20 min", seconds: 1200 },
      { label: "1 h", seconds: 3600 },
    ],
    // solonet fast-epoch override: 100 blocks at ~3 blocks/s ≈ 33 s
    epochSecondsFallback: 33,
    epochLengthBlocks: 100,
    faucetMode: "backend",
    tagline: "Solonet · fast epochs (~33 s) · free gas",
  },
  testnet: {
    key: "testnet",
    label: "Testnet",
    chainId: monadTestnetRpc.id,
    chainName: monadTestnetRpc.name,
    restakePeriods: [
      { label: "1 h", seconds: 3600 },
      { label: "6 h", seconds: 21600 },
      { label: "24 h", seconds: 86400 },
    ],
    // 50,000-block epochs ≈ 4 h 12 m per the staking docs
    epochSecondsFallback: 15120,
    epochLengthBlocks: 50_000,
    faucetMode: "official",
    tagline: "Public testnet · epochs ~4 h 12 m",
  },
  mainnet: {
    key: "mainnet",
    label: "Mainnet",
    chainId: monadMainnetRpc.id,
    chainName: monadMainnetRpc.name,
    restakePeriods: [
      { label: "1 week", seconds: 604800 },
      { label: "2 weeks", seconds: 1209600 },
      { label: "1 month", seconds: 2592000 },
    ],
    epochSecondsFallback: 15120,
    epochLengthBlocks: 50_000,
    faucetMode: "none",
    tagline: "Monad mainnet",
  },
};

export const NETWORK_LIST = Object.values(NETWORKS);

/** The UI backend (faucet / 7702 relay / keeper enrollment). One server
 * process serves ONE network — override per deployment. */
export const BACKEND_URL: string =
  import.meta.env.VITE_BACKEND_URL ?? "http://localhost:8787";

/** Canonical AutoCompound v2 CREATE2 address — identical on every chain
 * (salt keccak256("monad-auto-restake/AutoCompound/v2")). The backend
 * /info endpoint can override it per network. */
export const AUTO_COMPOUND_FALLBACK: Address =
  "0xB1B1d393bFfBD07CA84b09DBe4B92B9775d9cF5E";

/** Official Monad testnet faucet (captcha, ~1 claim / 12 h). */
export const OFFICIAL_FAUCET_URL = "https://faucet.monad.xyz";
