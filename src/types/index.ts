/**
 * src/types/index.ts
 *
 * Barrel export — re-exports everything from the types module.
 *
 * Without this, every import looks like:
 *   import type { ProviderAdapter } from "@/types/provider";
 *   import type { NormalizedRequest } from "@/types/openai";
 *   import type { RoutingStrategy } from "@/types/routing";
 *
 * With this barrel, it becomes:
 *   import type { ProviderAdapter, NormalizedRequest, RoutingStrategy } from "@/types";
 *
 * MNC practice: Barrel exports for clean public APIs.
 * The types/ folder is a module with a public surface. External
 * code imports from "@/types", not from individual files. This means
 * you can reorganise the internals (split a file, merge two files)
 * without changing any import statement outside this folder.
 *
 * One caution: don't create barrel exports for everything —
 * only for modules that genuinely have a stable public surface.
 * Barrels inside src/providers/gemini/ would be overkill.
 */

export type {
  // Provider types
  ProviderAdapter,
  ProviderInfo,
  ModelInfo,
  HealthCheckResult,
  ProviderErrorCode,
} from "./provider";

export { ProviderError } from "./provider";

export type {
  // OpenAI schema types
  NormalizedRequest,
  NormalizedResponse,
  StreamChunk,
  StreamChoice,
  StreamDelta,
  ChatMessage,
  ChatRole,
  CompletionChoice,
  TokenUsage,
  OpenAIErrorResponse,
  ModelsListResponse,
  ModelObject,
} from "./openai";

export type {
  // Routing types
  RoutingStrategy,
  RoutingDecision,
  HealthyCredential,
  RoutingErrorCode,
} from "./routing";

export { RoutingError } from "./routing";

export type {
  // Credential + pool types
  AccountCredential,
  CredentialKeys,
  CircuitState,
  CredentialPool,
  CredentialStats,
  PoolManager,
  RequestResult,
} from "./credentials";

export type {
  // Config types
  GatewayConfig,
  ProviderConfig,
  ProviderSettings,
  ModelAlias,
  RoutingConfig,
  ModelRoutingOverride,
  RoutingStrategyName,
} from "./config";
