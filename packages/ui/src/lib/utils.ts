/**
 * packages/ui/src/lib/utils.ts
 *
 * Shared UI utility functions.
 */

/** Format a number with commas: 1234567 → "1,234,567" */
export function formatNumber(n: number): string {
  return n.toLocaleString();
}

/** Format token count in K/M: 1234567 → "1.2M" */
export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

/** Format uptime in seconds to human-readable string */
export function formatUptime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

/** Format ISO timestamp to relative time: "2 mins ago" */
export function timeAgo(iso: string | null): string {
  if (!iso) return "never";
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

/** Circuit breaker status → colour token */
export function circuitColor(status: string): string {
  switch (status) {
    case "closed":
      return "#22c55e"; // green
    case "open":
      return "#ef4444"; // red
    case "half-open":
      return "#f59e0b"; // amber
    default:
      return "#6b7280";
  }
}

/** Calculate success rate percentage */
export function successRate(total: number, success: number): number {
  if (total === 0) return 100;
  return Math.round((success / total) * 100);
}
