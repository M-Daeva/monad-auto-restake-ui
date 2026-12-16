import { formatUnits, parseUnits } from "viem";

/** Shorten an address to `0x1234…abcd`. */
export function shortAddress(address: string | undefined, chars = 4): string {
  if (!address) return "";
  if (address.length <= 2 + chars * 2) return address;
  return `${address.slice(0, 2 + chars)}…${address.slice(-chars)}`;
}

/** Format a raw bigint amount in wei (18 decimals) for display. */
export function formatAmount(
  value: bigint | undefined,
  decimals = 18,
  maxFractionDigits = 4,
): string {
  if (value === undefined) return "";
  const [int, frac = ""] = formatUnits(value, decimals).split(".");
  if (!frac || /^0*$/.test(frac)) return int;
  const trimmed = frac.slice(0, maxFractionDigits).replace(/0+$/, "");
  return trimmed ? `${int}.${trimmed}` : int;
}

/** Parse a human-readable amount into wei; `null` when invalid. */
export function parseAmount(input: string, decimals = 18): bigint | null {
  if (!input.trim()) return null;
  try {
    return parseUnits(input.trim(), decimals);
  } catch {
    return null;
  }
}

/** Format a duration in seconds: "5 min", "20 min", "3 h", "2 d 4 h", "1 w". */
export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  if (seconds < 86400) {
    const h = seconds / 3600;
    return `${h % 1 === 0 ? h : h.toFixed(1)} h`;
  }
  if (seconds < 604800) {
    const d = Math.floor(seconds / 86400);
    const h = Math.round((seconds % 86400) / 3600);
    return h ? `${d} d ${h} h` : `${d} d`;
  }
  if (seconds < 2592000) return `${Math.round(seconds / 604800)} w`;
  return `${Math.round(seconds / 2592000)} mo`;
}

/** `formatUnits(commission, 18) × 100` — commission_rate / 1e18 → percent. */
export function formatCommission(commission: bigint | undefined): string {
  if (commission === undefined) return "";
  const pct = Number(formatUnits(commission, 18)) * 100;
  return `${pct % 1 === 0 ? pct.toFixed(0) : pct.toFixed(2)}%`;
}

/** ETA timestamp (ms) → "in 2 h 5 min" / "now". */
export function formatEta(etaMs: number): string {
  const diff = etaMs - Date.now();
  if (diff <= 0) return "ready";
  return `in ${formatDuration(Math.ceil(diff / 1000))}`;
}
