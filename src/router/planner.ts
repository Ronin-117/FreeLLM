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
  score?: number;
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
 * Computes an adaptive composite routing score combining:
 * 1. Free-tier generosity & reliability prior (`def.priorityWeight`)
 * 2. Model preference rank inside the provider's quality tier
 * 3. Live EWMA success rate (strongly penalizes recently failing models)
 * 4. Live EWMA latency (weighted heavier in `fast`/`balanced` tiers)
 * 5. Active circuit state (open/half-open penalties) + exploration bonus for untested healthy providers
 */
function scoreCandidate(params: {
  def: ProviderDefinition;
  modelId: string;
  modelIndex: number;
  tierIndex: number;
  requestedTier: QualityTier;
  breaker?: ProviderCircuitBreaker;
}): number {
  const { def, modelId, modelIndex, tierIndex, requestedTier, breaker } = params;

  // Base prior from catalog (30..100), minus intra-provider model order and secondary-tier offset
  let score = def.priorityWeight - modelIndex * 8 - tierIndex * 18;

  if (!breaker) {
    return score;
  }

  const stats = breaker.getCandidateStats(def.id, modelId);

  if (stats.providerStatus === "open" || stats.modelStatus === "open") {
    score -= 600;
  } else if (stats.providerStatus === "half-open" || stats.modelStatus === "half-open") {
    score -= 45;
  }

  if (stats.sampleCount > 0) {
    // Reliability adjustment: 1.0 -> +24, 0.85 -> 0, 0.5 -> -56, 0.0 -> -136
    score += (stats.ewmaSuccess - 0.85) * 160;

    if (stats.consecutiveFailures > 0) {
      score -= Math.min(stats.consecutiveFailures * 35, 140);
    }

    if (stats.ewmaLatencyMs > 0) {
      // Latency penalty scaled by quality tier (fast cares most about latency; high lets deep models think)
      const latencyDivisor =
        requestedTier === "fast" ? 120 : requestedTier === "balanced" ? 260 : 500;
      const maxPenalty = requestedTier === "fast" ? 70 : requestedTier === "balanced" ? 45 : 28;
      score -= Math.min(stats.ewmaLatencyMs / latencyDivisor, maxPenalty);

      // Speed bonus for proven sub-1.5s responses
      if (stats.ewmaLatencyMs <= 1500 && stats.ewmaSuccess >= 0.9) {
        score += requestedTier === "fast" ? 18 : 10;
      }
    }
  } else if (stats.providerStatus === "closed" && stats.modelStatus === "closed") {
    // Small exploration bonus so newly configured healthy providers get tried
    score += 4;
  }

  return Math.round(score * 100) / 100;
}

/**
 * Builds an adaptive, health-scored fallback chain tailored to Load & Quality policy:
 *
 * - Quality = "high":
 *     STRICTLY uses high-capability free-tier models (`modelsByQuality.high`). Never downgrades.
 * - Quality = "balanced":
 *     Uses `modelsByQuality.balanced` (and `high` as overflow when load is "high").
 * - Quality = "fast":
 *     Prioritizes ultra-low-latency models (`modelsByQuality.fast`), with `balanced` overflow on "high" load.
 *
 * Candidates are dynamically ranked by health/latency/free-quota score, with cross-provider
 * diversity enforced first (best candidate per distinct provider before secondary models).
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

  const eligible: Array<{ def: ProviderDefinition; cfg: ProviderConfigRecord }> = [];
  for (const def of PROVIDER_CATALOG) {
    const cfg = configMap.get(def.id);
    if (!cfg || !isProviderConfigured(def, cfg)) continue;
    if (!includeOpenCircuits && breaker && !breaker.canAttempt(def.id)) continue;
    eligible.push({ def, cfg });
  }

  const pinnedCandidates: RouteCandidate[] = [];
  const scoredPool: Array<{ candidate: RouteCandidate; score: number }> = [];
  const seen = new Set<string>();

  const makeCandidate = (
    def: ProviderDefinition,
    cfg: ProviderConfigRecord,
    modelId: string,
    tier: QualityTier,
    score?: number,
  ): RouteCandidate => ({
    providerId: def.id,
    providerName: def.name,
    modelId,
    apiKey: cfg.apiKey ?? "",
    baseUrl: def.id === "ollama" ? cfg.baseUrl || def.defaultBaseUrl : def.defaultBaseUrl,
    protocol: def.protocol,
    tier,
    score,
  });

  // Optional explicit "provider:model" override if client requested one
  if (requestedModel?.includes(":") && !requestedModel.endsWith(":free")) {
    const colonIdx = requestedModel.indexOf(":");
    const pid = requestedModel.slice(0, colonIdx);
    const mid = requestedModel.slice(colonIdx + 1);
    const match = eligible.find((e) => e.def.id === pid);
    if (match && mid) {
      if (includeOpenCircuits || !breaker || breaker.canAttempt(match.def.id, mid)) {
        seen.add(`${match.def.id}:${mid}`);
        pinnedCandidates.push(makeCandidate(match.def, match.cfg, mid, qualityTier, 999));
      }
    }
  }

  const tiersToInclude: QualityTier[] =
    qualityTier === "high"
      ? ["high"]
      : qualityTier === "balanced"
        ? loadLevel === "high"
          ? ["balanced", "high"]
          : ["balanced"]
        : loadLevel === "high"
          ? ["fast", "balanced"]
          : ["fast"];

  for (let tierIndex = 0; tierIndex < tiersToInclude.length; tierIndex++) {
    const tier = tiersToInclude[tierIndex];
    if (!tier) continue;

    for (const { def, cfg } of eligible) {
      const models = def.modelsByQuality[tier];
      for (let modelIndex = 0; modelIndex < models.length; modelIndex++) {
        const modelId = models[modelIndex];
        if (!modelId) continue;

        const key = `${def.id}:${modelId}`;
        if (seen.has(key)) continue;

        if (!includeOpenCircuits && breaker && !breaker.canAttempt(def.id, modelId)) {
          continue;
        }

        seen.add(key);
        const s = scoreCandidate({
          def,
          modelId,
          modelIndex,
          tierIndex,
          requestedTier: qualityTier,
          breaker,
        });
        scoredPool.push({
          candidate: makeCandidate(def, cfg, modelId, tier, s),
          score: s,
        });
      }
    }
  }

  // Sort entire pool by adaptive score descending
  scoredPool.sort((a, b) => b.score - a.score);

  // Two-phase cross-provider diversity selection:
  // Phase 1: Pick the highest-scoring candidate from each distinct provider first
  // Phase 2: Append remaining secondary models in descending score order
  const primaryPerProvider: RouteCandidate[] = [];
  const secondaryModels: RouteCandidate[] = [];
  const coveredProviders = new Set<ProviderId>(pinnedCandidates.map((c) => c.providerId));

  for (const item of scoredPool) {
    if (!coveredProviders.has(item.candidate.providerId)) {
      coveredProviders.add(item.candidate.providerId);
      primaryPerProvider.push(item.candidate);
    } else {
      secondaryModels.push(item.candidate);
    }
  }

  return [...pinnedCandidates, ...primaryPerProvider, ...secondaryModels].slice(0, maxSteps);
}
