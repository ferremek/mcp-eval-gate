import type { ModelPricing, TokenUsage } from '../eval/types.js';

export const DEFAULT_MODEL_PRICING: Readonly<Record<string, ModelPricing>> = {
  'claude-sonnet-4-eu': {
    inputPerMillionUsd: 3.0,
    outputPerMillionUsd: 15.0,
    cacheReadPerMillionUsd: 0.3,
    cacheWritePerMillionUsd: 3.75,
  },
  'claude-sonnet-4-20250514': {
    inputPerMillionUsd: 3.0,
    outputPerMillionUsd: 15.0,
    cacheReadPerMillionUsd: 0.3,
    cacheWritePerMillionUsd: 3.75,
  },
  'claude-3-7-sonnet-latest': {
    inputPerMillionUsd: 3.0,
    outputPerMillionUsd: 15.0,
    cacheReadPerMillionUsd: 0.3,
    cacheWritePerMillionUsd: 3.75,
  },
  'claude-3-5-haiku-latest': {
    inputPerMillionUsd: 0.8,
    outputPerMillionUsd: 4.0,
    cacheReadPerMillionUsd: 0.08,
    cacheWritePerMillionUsd: 1.0,
  },
  'gpt-4.1': {
    inputPerMillionUsd: 2.0,
    outputPerMillionUsd: 8.0,
    cacheReadPerMillionUsd: 0.5,
  },
  'gpt-4.1-mini': {
    inputPerMillionUsd: 0.4,
    outputPerMillionUsd: 1.6,
    cacheReadPerMillionUsd: 0.1,
  },
  'gpt-4o': {
    inputPerMillionUsd: 2.5,
    outputPerMillionUsd: 10.0,
    cacheReadPerMillionUsd: 1.25,
  },
  'gpt-4o-mini': {
    inputPerMillionUsd: 0.15,
    outputPerMillionUsd: 0.6,
    cacheReadPerMillionUsd: 0.075,
  },
  'o4-mini': {
    inputPerMillionUsd: 1.1,
    outputPerMillionUsd: 4.4,
    cacheReadPerMillionUsd: 0.275,
  },
  'gemini-2.5-pro': {
    inputPerMillionUsd: 1.25,
    outputPerMillionUsd: 10.0,
    cacheReadPerMillionUsd: 0.31,
  },
  'small-open-model-v1': {
    inputPerMillionUsd: 0.18,
    outputPerMillionUsd: 0.54,
  },
  // API-equivalent fallback rates for local subscription CLIs when the CLI
  // does not report an explicit total_cost_usd or exact known model ID.
  claude: {
    inputPerMillionUsd: 3.0,
    outputPerMillionUsd: 15.0,
    cacheReadPerMillionUsd: 0.3,
    cacheWritePerMillionUsd: 3.75,
  },
  codex: {
    inputPerMillionUsd: 2.5,
    outputPerMillionUsd: 15.0,
    cacheReadPerMillionUsd: 0.25,
    cacheWritePerMillionUsd: 2.5,
  },
  agy: {
    inputPerMillionUsd: 1.25,
    outputPerMillionUsd: 10.0,
    cacheReadPerMillionUsd: 0.125,
    cacheWritePerMillionUsd: 1.25,
  },
};

const FALLBACK_PRICING: ModelPricing = {
  inputPerMillionUsd: 1.0,
  outputPerMillionUsd: 4.0,
  cacheReadPerMillionUsd: 0.1,
  cacheWritePerMillionUsd: 1.25,
};

export function resolveModelPricing(
  model: string,
  customPricing?: Readonly<Record<string, ModelPricing>>,
): ModelPricing {
  if (customPricing && customPricing[model]) {
    return customPricing[model];
  }
  if (DEFAULT_MODEL_PRICING[model]) {
    return DEFAULT_MODEL_PRICING[model];
  }
  const stripped = model.includes('/')
    ? model.split('/').slice(1).join('/')
    : model;
  if (customPricing && customPricing[stripped]) {
    return customPricing[stripped];
  }
  if (DEFAULT_MODEL_PRICING[stripped]) {
    return DEFAULT_MODEL_PRICING[stripped];
  }
  const colonIdx = model.indexOf(':');
  if (colonIdx !== -1) {
    const cliPrefix = model.slice(0, colonIdx);
    const innerModel = model.slice(colonIdx + 1);
    if (customPricing && customPricing[innerModel]) {
      return customPricing[innerModel];
    }
    if (DEFAULT_MODEL_PRICING[innerModel]) {
      return DEFAULT_MODEL_PRICING[innerModel];
    }
    if (customPricing && customPricing[cliPrefix]) {
      return customPricing[cliPrefix];
    }
    if (DEFAULT_MODEL_PRICING[cliPrefix]) {
      return DEFAULT_MODEL_PRICING[cliPrefix];
    }
  }
  return FALLBACK_PRICING;
}

export function calculateTokenCostUsd(
  usage: TokenUsage,
  pricing: ModelPricing,
): number {
  const inputCost = (usage.inputTokens / 1_000_000) * pricing.inputPerMillionUsd;
  const outputCost =
    (usage.outputTokens / 1_000_000) * pricing.outputPerMillionUsd;
  const cacheReadRate =
    pricing.cacheReadPerMillionUsd ?? pricing.inputPerMillionUsd * 0.1;
  const cacheWriteRate =
    pricing.cacheWritePerMillionUsd ?? pricing.inputPerMillionUsd * 1.25;
  const cacheReadCost =
    ((usage.cacheReadInputTokens ?? 0) / 1_000_000) * cacheReadRate;
  const cacheWriteCost =
    ((usage.cacheWriteInputTokens ?? 0) / 1_000_000) * cacheWriteRate;
  return inputCost + outputCost + cacheReadCost + cacheWriteCost;
}
