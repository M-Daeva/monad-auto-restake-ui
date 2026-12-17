import { useState } from "react";
import { useAccount } from "wagmi";
import { useServerInfo } from "../hooks";
import { formatDuration, shortAddress } from "../format";
import { BACKEND_URL, type NetworkPreset } from "../networks";
import type { AutoRestakeAction } from "../autoRestake";
import { ErrorMessage } from "./ErrorMessage";

/**
 * ⚠ HIDDEN (2026-12-17) — NOT rendered. The direct EIP-7702 flow is
 * commented out in src/autoRestake.ts (useAutoRestake) and its usage in
 * App.tsx. This file is KEPT for restoration when wallets ship 7702
 * authorization signing.
 *
 * Direct EIP-7702 auto-restake (advanced): attaches AutoCompound code to the
 * user's EOA. Enable flow: sign + submit the 7702 authorization (wallet-signed
 * + relay, or wallet-submitted type-4), then one self-tx `configure(true,
 * period)` — the self-tx works because delegated-code config requires
 * msg.sender == the EOA itself — then the keeper enrollment is updated.
 *
 * As of 2026 no mainstream extension wallet can sign 7702 authorizations —
 * only embedded wallets (Privy/Dynamic). For Rabby/MetaMask use the VAULT card
 * (spec §7), which needs no special wallet support at all.
 */
export function AutoRestakeCard({
  preset,
  ready,
  delegated,
  autoCompoundEnabled,
  restakeIntervalSeconds,
  flow,
  enrolledValidatorIds,
}: {
  preset: NetworkPreset;
  ready: boolean;
  delegated: boolean;
  autoCompoundEnabled: boolean;
  restakeIntervalSeconds: bigint;
  flow: {
    busy: boolean;
    action: AutoRestakeAction;
    error: Error | null;
    clearError: () => void;
    enable: (periodSeconds: number) => Promise<void>;
    pause: () => Promise<void>;
    resume: () => Promise<void>;
    setPeriod: (seconds: number) => Promise<void>;
    revoke: () => Promise<void>;
  };
  enrolledValidatorIds: bigint[];
}) {
  const { address } = useAccount();
  const serverInfo = useServerInfo(ready);
  const [confirmRevoke, setConfirmRevoke] = useState(false);

  const knownPeriods = preset.restakePeriods;
  const currentPeriod = knownPeriods.find(
    (p) => p.seconds === Number(restakeIntervalSeconds),
  );
  const [pendingPeriod, setPendingPeriod] = useState<number>(
    currentPeriod?.seconds ?? knownPeriods[0].seconds,
  );
  // keep the select in sync when the on-chain value changes externally
  const selectValue = currentPeriod ? String(currentPeriod.seconds) : "custom";
  const selectValueStable =
    selectValue === "custom" ? String(pendingPeriod) : selectValue;

  const backendMismatch =
    serverInfo.data !== undefined && serverInfo.data.chainId !== preset.chainId;
  const keeper = serverInfo.data?.keeper;

  const actionLabel: Record<Exclude<AutoRestakeAction, null>, string> = {
    enable: "Enabling…",
    pause: "Pausing…",
    resume: "Resuming…",
    revoke: "Revoking…",
    interval: "Updating interval…",
    exclude: "Updating validator…",
  };

  const statusRow =
    "flex items-baseline justify-between gap-2.5 border-b border-border-soft py-1.5 last:border-b-0";
  const statusDt = "text-sm text-dim";
  const statusDd = "m-0 text-right text-sm";

  return (
    <div className="card">
      <h2 className="mb-1 text-xs tracking-[0.12em] text-dim uppercase">
        Auto-restake · Direct (EIP-7702)
      </h2>
      <p className="mb-3 text-xs text-dim">
        Advanced — needs a wallet with 7702 signing (embedded wallets). For
        Rabby/MetaMask use the Vault card instead.
      </p>

      <dl className="mb-3.5 mt-0">
        <div className={statusRow}>
          <dt className={statusDt}>EIP-7702 delegation</dt>
          <dd className={statusDd}>
            {delegated ? (
              <span className="badge ml-0">active</span>
            ) : (
              <span className="text-dim">not set up</span>
            )}
          </dd>
        </div>
        <div className={statusRow}>
          <dt className={statusDt}>Auto-restake</dt>
          <dd className={statusDd}>
            {!delegated || !autoCompoundEnabled ? (
              <span className="badge badge-off ml-0">off</span>
            ) : (
              <span className="badge ml-0">on</span>
            )}
          </dd>
        </div>
        <div className={statusRow}>
          <dt className={statusDt}>Restake interval</dt>
          <dd className={statusDd}>
            {restakeIntervalSeconds === 0n ? (
              <span className="text-xs text-dim">not set — keeper default (every epoch)</span>
            ) : (
              <span className="font-mono">{formatDuration(Number(restakeIntervalSeconds))}</span>
            )}
          </dd>
        </div>
        <div className={statusRow}>
          <dt className={statusDt}>Keeper enrollment</dt>
          <dd className={statusDd}>
            {keeper ? (
              <span className="font-mono text-xs" title={keeper}>
                {shortAddress(keeper, 6)} · {enrolledValidatorIds.length} validator(s)
              </span>
            ) : (
              <span className="text-xs text-dim">backend not reachable at {BACKEND_URL}</span>
            )}
          </dd>
        </div>
      </dl>

      {backendMismatch && serverInfo.data && (
        <p className="warning-note">
          ⚠ The backend at {BACKEND_URL} serves chain id {serverInfo.data.chainId},
          not {preset.label} ({preset.chainId}). Faucet, 7702 relay and keeper
          enrollment are unavailable — run the backend with{" "}
          <code className="font-mono">SERVER_NETWORK</code> set for this network.
        </p>
      )}

      <div className="mb-3.5">
        <label htmlFor="restake-period" className="mb-1.5 block text-sm text-dim">
          Restake period
        </label>
        <select
          id="restake-period"
          className="field-input"
          value={selectValueStable}
          disabled={flow.busy}
          onChange={(e) => {
            setPendingPeriod(Number(e.target.value));
            flow.clearError();
          }}
        >
          {currentPeriod === undefined && (
            <option value="custom" disabled>
              custom ({formatDuration(Number(restakeIntervalSeconds))})
            </option>
          )}
          {knownPeriods.map((p) => (
            <option key={p.seconds} value={p.seconds}>
              {p.label}
            </option>
          ))}
        </select>
        <span className="field-hint">
          The keeper compounds at most once per period, subject to its timing
          gates (delay window, boundary margin) and the economics gate.
        </span>
      </div>

      <div className="mt-3 flex gap-2 [&>.btn]:flex-1">
        {!delegated && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={!ready || flow.busy}
            onClick={() => void flow.enable(pendingPeriod)}
          >
            {flow.action === "enable" ? actionLabel.enable : "Enable auto-restake"}
          </button>
        )}
        {delegated && !autoCompoundEnabled && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={!ready || flow.busy}
            onClick={() => void flow.enable(pendingPeriod)}
          >
            {flow.action === "enable" ? actionLabel.enable : "Enable auto-restake"}
          </button>
        )}
        {delegated && autoCompoundEnabled && (
          <>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={!ready || flow.busy}
              onClick={() => void flow.pause()}
            >
              {flow.action === "pause" ? actionLabel.pause : "Pause"}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={!ready || flow.busy || pendingPeriod === Number(restakeIntervalSeconds)}
              onClick={() => void flow.setPeriod(pendingPeriod)}
            >
              {flow.action === "interval" ? actionLabel.interval : "Apply period"}
            </button>
          </>
        )}
      </div>

      {delegated && (
        <div className="mt-3 border-t border-dashed border-border pt-3">
          {!confirmRevoke ? (
            <button
              type="button"
              className="btn btn-ghost btn-block"
              disabled={!ready || flow.busy}
              onClick={() => {
                setConfirmRevoke(true);
                flow.clearError();
              }}
            >
              Revoke delegation…
            </button>
          ) : (
            <div className="flex flex-col gap-2">
              <span className="text-sm">
                Revoking removes the auto-restake code from your wallet and lifts
                the 10 MON floor. It does not undelegate your staked MON.
              </span>
              <button
                type="button"
                className="btn btn-warn"
                disabled={!ready || flow.busy}
                onClick={() => {
                  setConfirmRevoke(false);
                  void flow.revoke();
                }}
              >
                {flow.action === "revoke" ? actionLabel.revoke : "Yes, revoke"}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={flow.busy}
                onClick={() => setConfirmRevoke(false)}
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      )}

      {delegated && (
        <p className="mt-2.5 text-xs text-dim">
          While delegated, your own transactions cannot draw your balance below
          the 10 MON floor — revoke to drain the wallet. Revocation never needs
          keeper cooperation.
        </p>
      )}
      {!delegated && ready && (
        <p className="mt-2.5 text-xs text-dim">
          Browser extension wallets (Rabby, MetaMask) can't sign EIP-7702
          authorizations as of 2026 — only embedded wallets (Privy/Dynamic)
          implement <code className="font-mono">wallet_signAuthorization</code>.
          For extension wallets, use the <strong>Vault</strong> card above: the
          same auto-restake, plain transactions only.
        </p>
      )}
      {autoCompoundEnabled && enrolledValidatorIds.length === 0 && ready && (
        <p className="warning-note">
          Auto-restake is on, but you don't delegate to any validator yet — the
          keeper has nothing to compound.{" "}
          <a href="#validators-card">Delegate to a validator ↓</a> (its
          enrollment is added automatically).
        </p>
      )}
      {!ready && address && (
        <p className="mt-2.5 text-xs text-dim">
          Switch your wallet to {preset.label} to manage auto-restake.
        </p>
      )}

      <ErrorMessage error={flow.error} />
    </div>
  );
}
