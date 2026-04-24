/**
 * packages/ui/src/components/Badge.tsx
 *
 * Status badge — circuit breaker state, enabled/disabled, success/error.
 */

interface BadgeProps {
  label: string;
  color: string; // CSS color
  bg?: string;
}

export function Badge({ label, color, bg }: BadgeProps) {
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
        fontSize: 11,
        fontWeight: 500,
        padding: "2px 8px",
        borderRadius: 20,
        background: bg ?? `${color}18`,
        color,
        border: `1px solid ${color}30`,
      }}
    >
      <span
        style={{ width: 5, height: 5, borderRadius: "50%", background: color, flexShrink: 0 }}
      />
      {label}
    </span>
  );
}

export function CircuitBadge({ status }: { status: string }) {
  const map: Record<string, { label: string; color: string }> = {
    closed: { label: "Healthy", color: "#22c55e" },
    open: { label: "Tripped", color: "#ef4444" },
    "half-open": { label: "Probing", color: "#f59e0b" },
  };
  const { label, color } = map[status] ?? { label: status, color: "#6b7280" };
  return <Badge label={label} color={color} />;
}

export function EnabledBadge({ enabled }: { enabled: boolean }) {
  return <Badge label={enabled ? "Enabled" : "Disabled"} color={enabled ? "#22c55e" : "#6b7280"} />;
}
