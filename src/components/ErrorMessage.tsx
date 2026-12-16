/** Renders a user-friendly message for wallet/RPC/chain errors. */
export function ErrorMessage({ error }: { error: Error | null | undefined }) {
  if (!error) return null;
  const raw = error.message ?? String(error);
  let message = raw;

  const lower = raw.toLowerCase();
  if (raw.includes("UserRejected") || raw.includes("rejected the request") || raw.includes("4001")) {
    message = "Transaction cancelled — the signature was rejected in your wallet.";
  } else if (lower.includes("insufficient funds") || lower.includes("insufficient balance")) {
    message =
      "Not enough MON for this transaction. While EIP-7702 delegation is active, your own transactions cannot draw your balance below the 10 MON floor — revoke the delegation to drain the wallet.";
  } else if (lower.includes("nonce too low") || lower.includes("nonce has already been used")) {
    message = "Transaction nonce mismatch — please try again.";
  } else if (lower.includes("rate limit") || lower.includes("429")) {
    message = "The RPC endpoint is rate limited — retry in a moment.";
  } else if (lower.includes("method not found") || lower.includes("method is not supported")) {
    message = "Your wallet does not support this signing method.";
  } else if (lower.includes("reverted") || lower.includes("execution reverted")) {
    message = "The transaction reverted on-chain.";
  } else if (lower.includes("user rejected") || lower.includes("denied")) {
    message = "Transaction cancelled in your wallet.";
  }

  return (
    <div className="error-message" role="alert">
      {message}
    </div>
  );
}
