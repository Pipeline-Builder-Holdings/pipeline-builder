// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { Lock } from 'lucide-react';
import { Callout } from './Callout';
import { AI_PROVIDER_MODELS, AI_PROVIDER_NAMES, AMAZON_BEDROCK_PROVIDER_ID, PLATFORM_BEDROCK_PROVIDER_ID, isPlatformProviderId } from '@pipeline-builder/api-core/ai-catalog';
import { AI_DISABLED_MESSAGE } from '@/lib/ai-errors';
import { PLATFORM_MODEL_NAME } from '@/lib/ai-constants';

/** Which provider/model actually answered an AI request. */
export interface AIServedByInfo {
  provider: string;
  model: string;
}

/** Token usage of one AI request, as the generation routes and the Ask stream return it. */
export interface AIUsageInfo {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  totalTokens?: number;
}

const providerName = (id: string) => (isPlatformProviderId(id) ? PLATFORM_MODEL_NAME : AI_PROVIDER_NAMES[id] ?? id);
/** The catalog name of a model; the Platform model on Bedrock answers with a profile id (`eu.anthropic.…`). */
const modelName = (provider: string, model: string) => {
  const [catalog, id] = provider === PLATFORM_BEDROCK_PROVIDER_ID
    ? [AMAZON_BEDROCK_PROVIDER_ID, model.replace(/^(?:us|eu|apac)\./, '')]
    : [provider, model];
  return AI_PROVIDER_MODELS[catalog]?.find((m) => m.id === id)?.name ?? model;
};

const tokensOf = (u?: AIUsageInfo | null) => (u ? (u.totalTokens ?? u.inputTokens + u.outputTokens) : 0);

/**
 * The one-line "answered by" footer under an AI result: the model and provider
 * that ACTUALLY served it, and what it cost in tokens. Renders nothing when the response carried no `servedBy` (the Ask
 * agent drafting path).
 *
 * The Ask agent turn also reports `toolUsage` (tokens its in-process tool
 * generations spent, added to the shown total) and `aiCalls` (the `aiCalls`
 * quota units the turn drew — 0 when waived: your own key, the org's key, or an
 * impersonated session).
 */
export function AIServedBy({ servedBy, usage, toolUsage, aiCalls, className = '' }: {
  servedBy?: AIServedByInfo | null;
  usage?: AIUsageInfo | null;
  toolUsage?: AIUsageInfo | null;
  aiCalls?: number;
  className?: string;
}) {
  if (!servedBy) return null;
  const total = tokensOf(usage) + tokensOf(toolUsage);
  const cached = (usage?.cachedInputTokens ?? 0) + (toolUsage?.cachedInputTokens ?? 0);
  return (
    <p className={`text-2xs text-fg-muted ${className}`} data-testid="ai-served-by">
      Answered by {modelName(servedBy.provider, servedBy.model)} ({providerName(servedBy.provider)})
      {total > 0 && (
        <> · {total.toLocaleString()} tokens{cached ? ` (${cached.toLocaleString()} cached)` : ''}</>
      )}
      {typeof aiCalls === 'number' && (
        <> · {aiCalls === 0 ? 'no AI calls charged' : `${aiCalls.toLocaleString()} AI call${aiCalls === 1 ? '' : 's'}`}</>
      )}
    </p>
  );
}

/**
 * Shown IN PLACE of an AI control while the organization's AI switch is off, so
 * the answer arrives before the click instead of as an `AI_DISABLED` refusal.
 */
export function AIDisabledNotice({ className = '' }: { className?: string }) {
  return (
    <Callout variant="warning" icon={Lock} title="AI is turned off" className={className}>
      <span data-testid="ai-disabled-notice">{AI_DISABLED_MESSAGE}</span>
    </Callout>
  );
}
