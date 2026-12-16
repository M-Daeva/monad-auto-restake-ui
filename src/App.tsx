import { useCallback, useEffect, useState } from "react";
import { useAccount } from "wagmi";
import { syncEnrollmentPair, useAutoRestake } from "./autoRestake";
import { useDelegationState, useMyDelegations, useServerInfo, useValidatorExcluded } from "./hooks";
import {
  AUTO_COMPOUND_FALLBACK,
  NETWORKS,
  type NetworkKey,
} from "./networks";
import { AutoRestakeCard } from "./components/AutoRestakeCard";
import { BalancesCard } from "./components/BalancesCard";
import { ConnectButton } from "./components/ConnectButton";
import { DelegationsCard } from "./components/DelegationsCard";
import { FaucetCard } from "./components/FaucetCard";
import { NetworkSwitch } from "./components/NetworkSwitch";
import { NetworkWarning } from "./components/NetworkWarning";
import { TxHistory } from "./components/TxHistory";
import { ValidatorsCard } from "./components/ValidatorsCard";
import { WithdrawalsCard } from "./components/WithdrawalsCard";
import type { TxRecord } from "./types";

const NETWORK_KEY_STORAGE = "monad-auto-restake:network";

function loadNetworkKey(): NetworkKey {
  const stored = localStorage.getItem(NETWORK_KEY_STORAGE);
  return stored === "localnet" || stored === "testnet" || stored === "mainnet"
    ? stored
    : "localnet";
}

function App() {
  const [networkKey, setNetworkKey] = useState<NetworkKey>(loadNetworkKey);
  const preset = NETWORKS[networkKey];
  const { address, isConnected, chainId: walletChainId } = useAccount();

  useEffect(() => {
    localStorage.setItem(NETWORK_KEY_STORAGE, networkKey);
  }, [networkKey]);

  // Actions are only safe on the selected network: elsewhere the precompile
  // state belongs to a different chain and transactions would be wrong.
  const wrongNetwork =
    isConnected && walletChainId !== undefined && walletChainId !== preset.chainId;
  const ready = isConnected && !wrongNetwork && address !== undefined;

  const [txs, setTxs] = useState<TxRecord[]>([]);
  const onTx = useCallback((hash: string, label: string) => {
    setTxs((prev) => {
      if (prev.some((t) => t.hash === hash)) return prev;
      return [{ hash, label, timestamp: Date.now() }, ...prev].slice(0, 100);
    });
  }, []);

  const delegationsQ = useMyDelegations(address, preset.chainId, ready);
  const delegations = delegationsQ.data;
  const myValidatorIds = (delegations ?? []).map((d) => d.validatorId);
  const delegationState = useDelegationState(address, preset.chainId, ready);
  const validatorExcluded = useValidatorExcluded(
    address,
    myValidatorIds,
    preset.chainId,
    delegationState.delegated,
  );
  const serverInfo = useServerInfo(ready);
  const autoCompound = serverInfo.data?.autoCompound ?? AUTO_COMPOUND_FALLBACK;

  const flow = useAutoRestake({
    chainId: preset.chainId,
    autoCompound,
    address,
    delegated: delegationState.delegated,
    myValidatorIds,
    onTx,
  });

  // keep the keeper's enrollment set in sync with new delegations while the
  // auto-restake opt-in is on
  const handleDelegated = useCallback(
    (validatorId: bigint) => {
      if (address && delegationState.autoCompoundEnabled) {
        void syncEnrollmentPair("POST", address, validatorId).catch(() => undefined);
      }
    },
    [address, delegationState.autoCompoundEnabled],
  );

  const enrolledValidatorIds = myValidatorIds.filter((id) =>
    (serverInfo.data?.enrollment ?? []).some(
      (p) =>
        p.delegator.toLowerCase() === address?.toLowerCase() &&
        BigInt(p.validatorId) === id,
    ),
  );

  const handleToggleValidator = useCallback(
    (id: bigint, excluded: boolean) => flow.setValidatorExcluded(id, excluded),
    [flow],
  );

  return (
    <div className="mx-auto max-w-[1180px] px-5 pt-6 pb-10">
      <header className="flex flex-wrap items-center gap-4 pb-5">
        <div className="flex min-w-[280px] flex-1 items-center gap-3">
          <span className="grid h-10 w-10 place-items-center rounded-xl border border-accent/35 bg-accent/10 text-accent" aria-hidden="true">
            <svg viewBox="0 0 32 32" width="20" height="20">
              <path
                d="M8 24c4-7 8-11.5 12-11.5 2 0 3.4 1.1 3.6 3.2M8 8c4 7 8 11.5 12 11.5 2 0 3.4-1.1 3.6-3.2"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
              />
            </svg>
          </span>
          <div>
            <h1 className="m-0 text-lg tracking-wide">Monad Auto-Restake</h1>
            <p className="m-0 text-[0.8rem] text-dim">
              {preset.tagline} · non-custodial reward compounding
            </p>
          </div>
        </div>
        <NetworkSwitch value={networkKey} onChange={setNetworkKey} />
        <ConnectButton preset={preset} />
      </header>

      {wrongNetwork && <NetworkWarning preset={preset} />}

      <main className="grid items-start gap-5 md:grid-cols-[380px_1fr]">
        <aside className="flex flex-col gap-4">
          <FaucetCard preset={preset} ready={ready} onTx={onTx} />
          <AutoRestakeCard
            preset={preset}
            ready={ready}
            delegated={delegationState.delegated}
            autoCompoundEnabled={delegationState.autoCompoundEnabled}
            restakeIntervalSeconds={delegationState.restakeIntervalSeconds}
            flow={flow}
            enrolledValidatorIds={enrolledValidatorIds}
          />
          <BalancesCard preset={preset} ready={ready} delegations={delegations} />
        </aside>

        <section className="flex min-w-0 flex-col gap-4">
          {!isConnected && (
            <div className="card px-6 py-12 text-center">
              <h2 className="mb-3 text-base text-ink">Connect your wallet to get started</h2>
              <p className="mb-3 text-dim">
                Delegate MON to a validator from the active set, claim rewards
                manually, or enable auto-restake so a keeper compounds your
                rewards on your behalf — your wallet keeps full custody.
              </p>
              <p className="text-xs text-dim">
                Works with Rabby (recommended for EIP-7702), MetaMask and other
                injected wallets. Auto-restake delegation needs a wallet with
                EIP-7702 support — the app feature-detects and explains when
                yours doesn't.
              </p>
            </div>
          )}
          {isConnected && (
            <>
              <DelegationsCard
                preset={preset}
                ready={ready}
                delegated={delegationState.delegated}
                autoCompoundEnabled={delegationState.autoCompoundEnabled}
                validatorExcluded={validatorExcluded.data}
                onToggleValidator={handleToggleValidator}
                onTx={onTx}
              />
              <WithdrawalsCard
                preset={preset}
                ready={ready}
                delegations={delegations}
                onTx={onTx}
              />
              <ValidatorsCard
                preset={preset}
                ready={ready}
                delegated={delegationState.delegated}
                onTx={onTx}
                onDelegated={handleDelegated}
              />
            </>
          )}
          <TxHistory txs={txs} chainId={preset.chainId} onClear={() => setTxs([])} />
        </section>
      </main>

      <footer className="mt-8 border-t border-border-soft pt-4">
        <p className="text-xs text-dim">
          Non-custodial auto-compounding via EIP-7702 on{" "}
          <a href="https://monad.xyz" target="_blank" rel="noreferrer">
            Monad
          </a>
          {" "}· staking precompile{" "}
          <a
            href="https://docs.monad.xyz/reference/staking/api"
            target="_blank"
            rel="noreferrer"
          >
            API
          </a>
          {" "}· testnet faucet{" "}
          <a href="https://faucet.monad.xyz" target="_blank" rel="noreferrer">
            faucet.monad.xyz
          </a>
        </p>
      </footer>
    </div>
  );
}

export default App;
