export type QualityTier = "high" | "balanced" | "fast";
export type LoadLevel = "low" | "medium" | "high";

export type ProviderId =
  | "gemini"
  | "groq"
  | "openrouter"
  | "nvidia"
  | "cohere"
  | "mistral"
  | "ollama";

export interface ProviderDefinition {
  id: ProviderId;
  name: string;
  tagline: string;
  requiresCard: boolean;
  freeTierSummary: string;
  consoleUrl: string;
  protocol: "gemini" | "openai";
  defaultBaseUrl: string;
  requiresKey: boolean;
  /** Baseline priority prior (0-100) balancing free-tier quota generosity, speed, and reliability */
  priorityWeight: number;
  modelsByQuality: Record<QualityTier, string[]>;
}

export const PROVIDER_CATALOG: ProviderDefinition[] = [
  {
    id: "groq",
    name: "GroqCloud",
    tagline: "Ultra-fast LPU inference",
    requiresCard: false,
    freeTierSummary: "No credit card · ~30 RPM · 1,000+ RPD on open-weight models",
    consoleUrl: "https://console.groq.com/keys",
    protocol: "openai",
    defaultBaseUrl: "https://api.groq.com/openai/v1",
    requiresKey: true,
    priorityWeight: 100,
    modelsByQuality: {
      high: ["llama-3.3-70b-versatile", "openai/gpt-oss-120b"],
      balanced: ["llama-3.3-70b-versatile", "qwen/qwen3-32b"],
      fast: ["llama-3.1-8b-instant", "openai/gpt-oss-20b"],
    },
  },
  {
    id: "gemini",
    name: "Google Gemini",
    tagline: "Google AI Studio · 1M context window",
    requiresCard: false,
    freeTierSummary: "No credit card · generous free RPM/RPD on Gemini 2.5 Flash & Flash-Lite",
    consoleUrl: "https://aistudio.google.com/apikey",
    protocol: "gemini",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    requiresKey: true,
    priorityWeight: 95,
    modelsByQuality: {
      high: ["gemini-2.5-flash"],
      balanced: ["gemini-2.5-flash", "gemini-2.5-flash-lite"],
      fast: ["gemini-2.5-flash-lite", "gemini-2.5-flash"],
    },
  },
  {
    id: "nvidia",
    name: "NVIDIA NIM",
    tagline: "Accelerated enterprise open models",
    requiresCard: false,
    freeTierSummary: "No credit card · ~40 RPM free prototyping credits",
    consoleUrl: "https://build.nvidia.com",
    protocol: "openai",
    defaultBaseUrl: "https://integrate.api.nvidia.com/v1",
    requiresKey: true,
    priorityWeight: 85,
    modelsByQuality: {
      high: ["meta/llama-3.3-70b-instruct", "qwen/qwen2.5-72b-instruct"],
      balanced: ["qwen/qwen2.5-72b-instruct", "meta/llama-3.1-70b-instruct"],
      fast: ["meta/llama-3.1-8b-instruct", "mistralai/mistral-7b-instruct-v0.3"],
    },
  },
  {
    id: "ollama",
    name: "Ollama (Self-Hosted)",
    tagline: "Local or private network endpoint",
    requiresCard: false,
    freeTierSummary: "Unlimited local inference · requires reachable Ollama URL",
    consoleUrl: "https://ollama.com",
    protocol: "openai",
    defaultBaseUrl: "http://localhost:11434/v1",
    requiresKey: false,
    priorityWeight: 82,
    modelsByQuality: {
      high: ["llama3.3:70b", "qwen2.5:32b"],
      balanced: ["llama3.2", "qwen2.5:14b"],
      fast: ["llama3.2:3b", "phi4-mini"],
    },
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    tagline: "Auto-routed :free aggregator",
    requiresCard: false,
    freeTierSummary: "No credit card · 20 RPM / 50 RPD via live openrouter/free pool",
    consoleUrl: "https://openrouter.ai/keys",
    protocol: "openai",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    requiresKey: true,
    priorityWeight: 72,
    modelsByQuality: {
      high: ["openrouter/free", "qwen/qwen3-235b-a22b:free"],
      balanced: ["openrouter/free", "google/gemma-3-27b-it:free"],
      fast: ["openrouter/free", "meta-llama/llama-3.3-70b-instruct:free"],
    },
  },
  {
    id: "cohere",
    name: "Cohere",
    tagline: "Command series evaluation tier",
    requiresCard: false,
    freeTierSummary: "No credit card · 20 RPM / 1,000 calls per month (overflow tier)",
    consoleUrl: "https://dashboard.cohere.com/api-keys",
    protocol: "openai",
    defaultBaseUrl: "https://api.cohere.ai/compatibility/v1",
    requiresKey: true,
    priorityWeight: 55,
    modelsByQuality: {
      high: ["command-a-03-2025", "command-r-plus-08-2024"],
      balanced: ["command-r-08-2024"],
      fast: ["command-r7b-12-2024"],
    },
  },
  {
    id: "mistral",
    name: "Mistral AI",
    tagline: "La Plateforme experiment tier",
    requiresCard: false,
    freeTierSummary: "Experiment tier (phone verification; accounts requiring billing auto-sideline on 402)",
    consoleUrl: "https://console.mistral.ai/api-keys",
    protocol: "openai",
    defaultBaseUrl: "https://api.mistral.ai/v1",
    requiresKey: true,
    priorityWeight: 30,
    modelsByQuality: {
      high: ["mistral-large-latest"],
      balanced: ["mistral-medium-latest", "mistral-small-latest"],
      fast: ["mistral-small-latest", "open-mistral-nemo"],
    },
  },
];

export const PROVIDER_MAP = new Map<ProviderId, ProviderDefinition>(
  PROVIDER_CATALOG.map((p) => [p.id, p]),
);

export function getProviderDefinition(id: string): ProviderDefinition | undefined {
  return PROVIDER_MAP.get(id as ProviderId);
}
