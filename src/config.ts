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
 * NOTE on EIP-7702 (2026 state): browser extension wallets can't produce
 * 7702 authorizations at all — Rabby blocks eth_sign AND refuses type-4
 * sends ("EIP-7702 is not supported yet"), MetaMask rejects external type-4
 * and has no eth_sign; only embedded wallets (Privy/Dynamic) implement
 * wallet_signAuthorization. The enable flow tries (1) wallet-signed auth +
 * relay, (2) eth_sign over the authorization preimage + relay, (3) a
 * wallet-submitted type-4 tx — and for the localnet/testnet DEMO offers
 * developer mode: paste the dev account's key, sign the authorization
 * locally, relay it, and let the wallet sign only the plain configure()
 * self-tx. The product-grade path for extension wallets is the spec §7
 * vault fallback (deferred).
 */
export const wagmiConfig = createConfig({
  chains: [monadSolonet, monadTestnetRpc, monadMainnetRpc],
  connectors: [metaMask({ dappMetadata: { name: "Monad Auto-Restake" } })],
  transports: {
    [monadSolonet.id]: http(monadSolonet.rpcUrls.default.http[0], {
      batch: { batchSize: 100 },
    }),
    // public-node failover for testnet / mainnet
    [monadTestnetRpc.id]: fallback([
      http(monadTestnetRpc.rpcUrls.default.http[0], { batch: { batchSize: 100 } }),
      http("https://testnet-rpc2.monad.xyz", { batch: { batchSize: 100 } }),
    ]),
    [monadMainnetRpc.id]: fallback([
      http(monadMainnetRpc.rpcUrls.default.http[0], { batch: { batchSize: 100 } }),
      http("https://monad-rpc.publicnode.com", { batch: { batchSize: 100 } }),
    ]),
  },
});

export const queryClient = new QueryClient();
