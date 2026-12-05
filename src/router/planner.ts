import type { ProviderConfigRecord } from "@/db/database";
import {
  PROVIDER_CATALOG,
  type LoadLevel,
  type ProviderDefinition,
  type ProviderId,
  type QualityTier,
} from "@/providers/catalog";
import type { ProviderCircuitBreaker } from "./circuit-breaker";

export interface RouteCandidate {
  providerId: ProviderId;
  providerName: string;
  modelId: string;
  apiKey: string;
  baseUrl: string;
  protocol: "gemini" | "openai";
  tier: QualityTier;
}

const LOAD_CHAIN_LIMITS: Record<LoadLevel, number> = {
  low: 2,
  medium: 4,
  high: 12,
};

function isProviderConfigured(
  def: ProviderDefinition,
  cfg: ProviderConfigRecord | undefined,
): boolean {
  if (!cfg || !cfg.enabled) return false;
  if (def.requiresKey) {
    return Boolean(cfg.apiKey && cfg.apiKey.trim().length > 0);
  }
  return Boolean(cfg.baseUrl && cfg.baseUrl.trim().length > 0);
}

/**
 * Builds an ordered fallback chain tailored to the project's Load & Quality policy:
 *
 * - Quality = "high":
 *     STRICTLY uses top-accuracy models (`modelsByQuality.high`). Never downgrades to smaller models.
 * - Quality = "balanced":
 *     Uses `modelsByQuality.balanced`. When load is "high", can also include `high` models as extra steps.
 * - Quality = "fast":
 *     Prioritizes ultra-low-latency models (`modelsByQuality.fast`), with balanced fallbacks on high load.
 *
 * - Load = "low":    Short chain (up to 2 steps)
 * - Load = "medium": Balanced chain (up to 4 steps)
 * - Load = "high":   Long cross-provider resilience chain (up to 12 steps)
 */
export function buildRoutingPlan(params: {
  qualityTier: QualityTier;
  loadLevel: LoadLevel;
  providers: ProviderConfigRecord[];
  breaker?: ProviderCircuitBreaker;
  requestedModel?: string;
  includeOpenCircuits?: boolean;
}): RouteCandidate[] {
  const {
    qualityTier,
    loadLevel,
    providers,
    breaker,
    requestedModel,
    includeOpenCircuits = false,
  } = params;

  const configMap = new Map(providers.map((p) => [p.providerId, p]));
  const maxSteps = LOAD_CHAIN_LIMITS[loadLevel];

  // Collect eligible providers
  const eligible: Array<{ def: ProviderDefinition; cfg: ProviderConfigRecord }> = [];
  for (const def of PROVIDER_CATALOG) {
    const cfg = configMap.get(def.id);
    if (!cfg || !isProviderConfigured(def, cfg)) continue;
    if (!includeOpenCircuits && breaker && !breaker.canAttempt(def.id)) continue;
    eligible.push({ def, cfg });
  }

  const candidates: RouteCandidate[] = [];
  const seen = new Set<string>();

  const pushCandidate = (
    def: ProviderDefinition,
    cfg: ProviderConfigRecord,
    modelId: string,
    tier: QualityTier,
  ) => {
    const key = `${def.id}:${modelId}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({
      providerId: def.id,
      providerName: def.name,
      modelId,
      apiKey: cfg.apiKey ?? "",
      baseUrl: def.id === "ollama" ? cfg.baseUrl || def.defaultBaseUrl : def.defaultBaseUrl,
      protocol: def.protocol,
      tier,
    });
  };

  // Optional explicit "provider:model" override if client requested one
  if (requestedModel?.includes(":") && !requestedModel.endsWith(":free")) {
    const colonIdx = requestedModel.indexOf(":");
    const pid = requestedModel.slice(0, colonIdx);
    const mid = requestedModel.slice(colonIdx + 1);
    const match = eligible.find((e) => e.def.id === pid);
    if (match && mid) {
      pushCandidate(match.def, match.cfg, mid, qualityTier);
    }
  }

  // Build breadth-first cross-provider layers so every fallback step switches providers first
  const tiersToInclude: QualityTier[] =
    qualityTier === "high"
      ? ["high"] // Strict high-accuracy only: good response or none
      : qualityTier === "balanced"
        ? loadLevel === "high"
          ? ["balanced", "high"]
          : ["balanced"]
        : loadLevel === "high"
          ? ["fast", "balanced"]
          : ["fast"];

  for (const tier of tiersToInclude) {
    const maxModelsInTier = Math.max(
      ...eligible.map((e) => e.def.modelsByQuality[tier].length),
      0,
    );

    for (let depth = 0; depth < maxModelsInTier; depth++) {
      for (const { def, cfg } of eligible) {
        const modelId = def.modelsByQuality[tier][depth];
        if (!modelId) continue;
        pushCandidate(def, cfg, modelId, tier);
        if (candidates.length >= maxSteps) {
          return candidates;
        }
      }
    }
  }

  return candidates.slice(0, maxSteps);
}
