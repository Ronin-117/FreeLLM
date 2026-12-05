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
  modelsByQuality: Record<QualityTier, string[]>;
}

export const PROVIDER_CATALOG: ProviderDefinition[] = [
  {
    id: "gemini",
    name: "Google Gemini",
    tagline: "Google AI Studio · 1M context window",
    requiresCard: false,
    freeTierSummary: "No credit card · 5–15 RPM & generous daily quota on Flash/Pro",
    consoleUrl: "https://aistudio.google.com/apikey",
    protocol: "gemini",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    requiresKey: true,
    modelsByQuality: {
      high: ["gemini-2.5-pro"],
      balanced: ["gemini-2.5-flash", "gemini-2.5-pro"],
      fast: ["gemini-2.5-flash-lite", "gemini-2.5-flash"],
    },
  },
  {
    id: "groq",
    name: "GroqCloud",
    tagline: "Ultra-fast LPU inference",
    requiresCard: false,
    freeTierSummary: "No credit card · ~30 RPM · 1,000 RPD on open-weight models",
    consoleUrl: "https://console.groq.com/keys",
    protocol: "openai",
    defaultBaseUrl: "https://api.groq.com/openai/v1",
    requiresKey: true,
    modelsByQuality: {
      high: ["openai/gpt-oss-120b", "llama-3.3-70b-versatile"],
      balanced: ["qwen/qwen3-32b", "llama-3.3-70b-versatile"],
      fast: ["llama-3.1-8b-instant", "openai/gpt-oss-20b"],
    },
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    tagline: "Multi-model :free aggregator",
    requiresCard: false,
    freeTierSummary: "No credit card · 20 RPM / 50 RPD on :free endpoints",
    consoleUrl: "https://openrouter.ai/keys",
    protocol: "openai",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    requiresKey: true,
    modelsByQuality: {
      high: ["deepseek/deepseek-r1:free", "qwen/qwen3-235b-a22b:free"],
      balanced: ["meta-llama/llama-4-maverick:free", "google/gemma-3-27b-it:free"],
      fast: ["meta-llama/llama-4-scout:free", "mistralai/mistral-small-3.1-24b-instruct:free"],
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
    modelsByQuality: {
      high: ["deepseek-ai/deepseek-r1", "meta/llama-3.3-70b-instruct"],
      balanced: ["qwen/qwen2.5-72b-instruct", "meta/llama-3.1-70b-instruct"],
      fast: ["meta/llama-3.1-8b-instruct", "mistralai/mistral-7b-instruct-v0.3"],
    },
  },
  {
    id: "cohere",
    name: "Cohere",
    tagline: "Command series evaluation tier",
    requiresCard: false,
    freeTierSummary: "No credit card · 20 RPM / 1,000 calls per month",
    consoleUrl: "https://dashboard.cohere.com/api-keys",
    protocol: "openai",
    defaultBaseUrl: "https://api.cohere.ai/compatibility/v1",
    requiresKey: true,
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
    freeTierSummary: "No credit card · phone verification · low baseline RPM",
    consoleUrl: "https://console.mistral.ai/api-keys",
    protocol: "openai",
    defaultBaseUrl: "https://api.mistral.ai/v1",
    requiresKey: true,
    modelsByQuality: {
      high: ["mistral-large-latest"],
      balanced: ["mistral-medium-latest", "mistral-small-latest"],
      fast: ["mistral-small-latest", "open-mistral-nemo"],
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
    modelsByQuality: {
      high: ["llama3.3:70b", "qwen2.5:32b"],
      balanced: ["llama3.2", "qwen2.5:14b"],
      fast: ["llama3.2:3b", "phi4-mini"],
    },
  },
];

export const PROVIDER_MAP = new Map<ProviderId, ProviderDefinition>(
  PROVIDER_CATALOG.map((p) => [p.id, p]),
);

export function getProviderDefinition(id: string): ProviderDefinition | undefined {
  return PROVIDER_MAP.get(id as ProviderId);
}
