import type { ModelPricing, TokenUsage } from '../eval/types.js';

export const DEFAULT_MODEL_PRICING: Readonly<Record<string, ModelPricing>> = {
  'claude-sonnet-4-eu': {
    inputPerMillionUsd: 3.0,
    outputPerMillionUsd: 15.0,
  },
  'claude-sonnet-4-20250514': {
    inputPerMillionUsd: 3.0,
    outputPerMillionUsd: 15.0,
  },
  'claude-3-7-sonnet-latest': {
    inputPerMillionUsd: 3.0,
    outputPerMillionUsd: 15.0,
  },
  'claude-3-5-haiku-latest': {
    inputPerMillionUsd: 0.8,
    outputPerMillionUsd: 4.0,
  },
  'gpt-4.1': {
    inputPerMillionUsd: 2.0,
    outputPerMillionUsd: 8.0,
  },
  'gpt-4.1-mini': {
    inputPerMillionUsd: 0.4,
    outputPerMillionUsd: 1.6,
  },
  'gpt-4o': {
    inputPerMillionUsd: 2.5,
    outputPerMillionUsd: 10.0,
  },
  'gpt-4o-mini': {
    inputPerMillionUsd: 0.15,
    outputPerMillionUsd: 0.6,
  },
  'small-open-model-v1': {
    inputPerMillionUsd: 0.18,
    outputPerMillionUsd: 0.54,
  },
  // Local subscription CLIs incur $0 incremental per-token API spend;
  // Cost / Accepted Result still captures human review cost on failed/steered cases.
  claude: {
    inputPerMillionUsd: 0,
    outputPerMillionUsd: 0,
  },
  codex: {
    inputPerMillionUsd: 0,
    outputPerMillionUsd: 0,
  },
  agy: {
    inputPerMillionUsd: 0,
    outputPerMillionUsd: 0,
  },
};

const FALLBACK_PRICING: ModelPricing = {
  inputPerMillionUsd: 1.0,
  outputPerMillionUsd: 4.0,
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
  const stripped = model.includes('/') ? model.split('/').slice(1).join('/') : model;
  if (customPricing && customPricing[stripped]) {
    return customPricing[stripped];
  }
  if (DEFAULT_MODEL_PRICING[stripped]) {
    return DEFAULT_MODEL_PRICING[stripped];
  }
  const cliPrefix = model.includes(':') ? model.split(':')[0] : undefined;
  if (cliPrefix && DEFAULT_MODEL_PRICING[cliPrefix]) {
    return DEFAULT_MODEL_PRICING[cliPrefix];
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
  return inputCost + outputCost;
}
