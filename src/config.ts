import { QueryClient } from "@tanstack/react-query";
import { createConfig, fallback, http } from "wagmi";
import { metaMask } from "wagmi/connectors";
import {
  monadMainnetRpc,
  monadSolonet,
  monadTestnetRpc,
} from "./chains";

/**
 * Wagmi config.
 *
 * Wallet support:
 * - `metaMask()` gives MetaMask its dedicated connector (SDK deep-links).
 * - wagmi's default EIP-6963 multi-injected-provider discovery surfaces every
 *   other wallet (Rabby, Phantom, OKX, …) with zero configuration.
 *
 * Every user action in this app is a plain transaction (the per-user vault is
 * the staking delegator), so any injected wallet works — no special signing
 * support needed.
 */
export const wagmiConfig = createConfig({
  chains: [monadSolonet, monadTestnetRpc, monadMainnetRpc],
  connectors: [metaMask({ dappMetadata: { name: "Monad Auto-Restake" } })],
  transports: {
    [monadSolonet.id]: http(monadSolonet.rpcUrls.default.http[0], {
      batch: { batchSize: 100 },
    }),
    // Deployed builds set VITE_MONAD_TESTNET_RPC=/rpc (deploy-ui.sh): all
    // testnet reads then go through the backend's same-origin /rpc proxy —
    // no public RPC dialed from the page (no CORS/CSP noise), and the proxy
    // itself fails over upstream. Local dev (no env) reads the public
    // endpoints directly with failover. testnet-rpc2.monad.xyz was removed:
    // it answers 401 for everyone (2026-12-20).
    [monadTestnetRpc.id]: import.meta.env.VITE_MONAD_TESTNET_RPC
      ? http(monadTestnetRpc.rpcUrls.default.http[0], { batch: { batchSize: 100 } })
      : fallback([
          http(monadTestnetRpc.rpcUrls.default.http[0], { batch: { batchSize: 100 } }),
          http("https://monad-testnet.drpc.org", { batch: { batchSize: 100 } }),
        ]),
    [monadMainnetRpc.id]: fallback([
      http(monadMainnetRpc.rpcUrls.default.http[0], { batch: { batchSize: 100 } }),
      http("https://monad-rpc.publicnode.com", { batch: { batchSize: 100 } }),
    ]),
  },
});

export const queryClient = new QueryClient();
