import { defineChain } from "viem";
import { monad, monadTestnet } from "viem/chains";

/**
 * Monad solonet (monad-solonet docker, chain id 20143).
 * Browser wallets talk to the dashboard port's `/rpc/` path — the plain RPC
 * port has no CORS headers, 48082/rpc/ does (`Access-Control-Allow-Origin: *`,
 * verified). For a VPS demo, set VITE_MONAD_LOCALNET_RPC to
 * `http://<vps-ip>:48082/rpc/`.
 */
export const monadSolonet = defineChain({
  id: 20143,
  name: "Monad Solonet",
  nativeCurrency: { name: "Monad", symbol: "MON", decimals: 18 },
  rpcUrls: {
    default: {
      http: [
        import.meta.env.VITE_MONAD_LOCALNET_RPC ?? "http://127.0.0.1:48082/rpc/",
      ],
    },
  },
  blockExplorers: {
    default: {
      name: "Solonet Dashboard",
      url:
        (import.meta.env.VITE_MONAD_LOCALNET_RPC ?? "http://127.0.0.1:48082/rpc/")
          .replace(/\/rpc\/?$/, ""),
    },
  },
});

/** Testnet (10143) / mainnet (143) with env-overridable public RPCs. */
export const monadTestnetRpc = defineChain({
  ...monadTestnet,
  rpcUrls: {
    default: {
      http: [import.meta.env.VITE_MONAD_TESTNET_RPC ?? "https://testnet-rpc.monad.xyz"],
    },
  },
});

export const monadMainnetRpc = defineChain({
  ...monad,
  rpcUrls: {
    default: {
      http: [import.meta.env.VITE_MONAD_RPC ?? "https://rpc.monad.xyz"],
    },
  },
});

/** Every chain the app supports. */
export const APP_CHAINS = [monadSolonet, monadTestnetRpc, monadMainnetRpc] as const;

export const EXPLORERS: Record<number, string> = {
  20143: (import.meta.env.VITE_MONAD_LOCALNET_RPC ?? "http://127.0.0.1:48082/rpc/")
    .replace(/\/rpc\/?$/, ""),
  10143: "https://testnet.monadscan.com",
  143: "https://monadscan.com",
};

/** Explorer URL for a tx hash on the given chain id. */
export function txUrl(chainId: number, hash: string): string {
  return `${EXPLORERS[chainId]}/tx/${hash}`;
}
