import { useAccount, useSwitchChain } from "wagmi";
import type { NetworkPreset } from "../networks";
import { ErrorMessage } from "./ErrorMessage";

/**
 * Full-width warning shown when the wallet is connected to a chain other
 * than the app's selected network. Without this guard, transactions would be
 * submitted to the wrong network, where the precompile state is different.
 */
export function NetworkWarning({ preset }: { preset: NetworkPreset }) {
  const { chain } = useAccount();
  const { mutate: switchChain, isPending, error } = useSwitchChain();

  return (
    <div
      className="mb-5 flex items-center gap-3 rounded-2xl border border-warn/35 bg-warn/10 px-4 py-3.5"
      role="alert"
    >
      <span className="text-xl" aria-hidden="true">
        ⚠
      </span>
      <div className="flex flex-1 flex-col gap-0.5 text-sm">
        <strong>Your wallet is on {chain?.name ?? "an unsupported network"}.</strong>
        <span className="text-[0.85rem] text-dim">
          You selected {preset.label} ({preset.chainName}). Switch the wallet to
          use the dashboard — actions are disabled on other networks.
        </span>
        <ErrorMessage error={error} />
      </div>
      <button
        type="button"
        className="btn btn-warn"
        disabled={isPending}
        onClick={() => switchChain({ chainId: preset.chainId })}
      >
        {isPending ? "Switching…" : `Switch to ${preset.chainName}`}
      </button>
    </div>
  );
}
