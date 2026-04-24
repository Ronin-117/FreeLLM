/**
 * packages/ui/src/components/StatCard.tsx
 *
 * Metric summary card — used on the dashboard overview.
 * Shows a label + large value with optional trend/subtitle.
 */

interface StatCardProps {
  label: string;
  value: string | number;
  subtitle?: string;
  accent?: string; // CSS color for left border accent
}

export function StatCard({ label, value, subtitle, accent }: StatCardProps) {
  return (
    <div
      style={{
        background: "#17171a",
        border: "1px solid #2a2a30",
        borderLeft: accent ? `3px solid ${accent}` : "1px solid #2a2a30",
        borderRadius: 8,
        padding: "18px 20px",
      }}
    >
      <div
        style={{
          fontSize: 11,
          color: "#606070",
          textTransform: "uppercase",
          letterSpacing: "0.06em",
          marginBottom: 8,
        }}
      >
        {label}
      </div>
      <div style={{ fontSize: 26, fontWeight: 600, color: "#f0f0f5", letterSpacing: "-0.02em" }}>
        {value}
      </div>
      {subtitle && <div style={{ fontSize: 12, color: "#606070", marginTop: 4 }}>{subtitle}</div>}
    </div>
  );
}
