// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `POST /organization/ai-config/test` — does this BYOK key work?
 *
 * Body `{ provider, apiKey?, region?, model? }`. Tests the given key, or — with no
 * `apiKey` — the key the org would use for that provider (its own, else the
 * nearest ancestor's, as the AI services resolve it), with ONE minimal provider
 * call bounded at {@link AI_KEY_PROBE_TIMEOUT_MS} (services/ai-key-probe.ts).
 * `model` defaults to the provider's catalog default; `region` (Amazon Bedrock)
 * to the saved region.
 *
 *  - 200 `{ ok: true, provider, model }`;
 *  - 422 `AI_KEY_INVALID` — the provider refused the key, or it cannot use the model;
 *  - 502 `AI_PROVIDER_UNAVAILABLE` — unreachable, throttling or failing;
 *  - 400 for a malformed body (the Platform model is not a BYOK provider and is not
 *    testable here), 404 when no saved key exists, 409 `ORG_AI_KEY_UNREADABLE`.
 *
 * Gated like saving the AI config (`org_settings:write`), WITHOUT step-up: a test
 * stores and reveals nothing. Rate-limited per org (10/min, `aiKeyTest`). Audited
 * `ai.key.test` with provider, region, model, source and result — never key material.
 */

import { AI_KEY_PROVIDER_IDS, AI_PROVIDER_CATALOG, AMAZON_BEDROCK_PROVIDER_ID, BEDROCK_BYOK_REGIONS, ErrorCode, bedrockProfileFor, sendError, sendSuccess } from '@pipeline-builder/api-core';
import { audit } from '../helpers/audit.js';
import { ensureAuthenticated, withController } from '../helpers/controller-helper.js';
import { incCounter } from '../observability/metrics.js';
import { probeAIKey } from '../services/ai-key-probe.js';
import { organizationService } from '../services/index.js';
import { ORG_AI_BEDROCK_KEY_INVALID, ORG_AI_BEDROCK_KEY_SHORT_TERM, ORG_AI_KEY_INVALID, ORG_AI_KEY_TOO_LONG, OrgAIKeyUnreadableError } from '../services/org-errors.js';
import { assertAIProviderKey } from '../services/organization-ai-secrets.js';

const FIELDS: ReadonlySet<string> = new Set(['provider', 'apiKey', 'region', 'model']);
const METRIC = 'platform_org_ai_key_tests_total';

interface TestBody { provider: string; apiKey?: string; region?: string; model: string }

/** The validated body, or the reason it is refused (400). */
function parseBody(body: unknown): TestBody | string {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return 'Request body must be an object';
  const b = body as Record<string, unknown>;
  const unknown = Object.keys(b).find((k) => !FIELDS.has(k));
  if (unknown) return `unknown field ${unknown}`;
  const { provider, apiKey, region, model } = b;
  if (typeof provider !== 'string' || !AI_KEY_PROVIDER_IDS.includes(provider)) {
    return `provider must be one of ${AI_KEY_PROVIDER_IDS.join(', ')} (the Platform model is not tested here)`;
  }
  for (const [name, v] of Object.entries({ apiKey, region, model })) {
    if (v !== undefined && typeof v !== 'string') return `${name} must be a string`;
  }
  const models = AI_PROVIDER_CATALOG[provider]!.models;
  const chosen = (model as string | undefined) ?? models[0]!.id;
  if (!models.some((m) => m.id === chosen)) return `model must be one of ${models.map((m) => m.id).join(', ')}`;
  if (region !== undefined && (provider !== AMAZON_BEDROCK_PROVIDER_ID || !BEDROCK_BYOK_REGIONS.includes(region as string))) {
    return provider === AMAZON_BEDROCK_PROVIDER_ID
      ? `region must be one of ${BEDROCK_BYOK_REGIONS.join(', ')}`
      : 'region applies to Amazon Bedrock only';
  }
  return {
    provider,
    model: chosen,
    ...(apiKey !== undefined ? { apiKey: apiKey as string } : {}),
    ...(region !== undefined ? { region: region as string } : {}),
  };
}

/** Why a typed key is malformed (the save path's own rule), or undefined. */
function keyProblem(provider: string, apiKey: string): string | undefined {
  try {
    assertAIProviderKey(provider, apiKey);
    return undefined;
  } catch (err) {
    switch ((err as Error).message) {
      case ORG_AI_KEY_TOO_LONG: return 'AI provider key exceeds the maximum allowed length';
      case ORG_AI_BEDROCK_KEY_SHORT_TERM:
      case ORG_AI_BEDROCK_KEY_INVALID: return 'An Amazon Bedrock key must be a long-term Bedrock API key (it starts with ABSK)';
      case ORG_AI_KEY_INVALID: return 'The key contains whitespace or a control character, or is too short';
      default: throw err;
    }
  }
}

export const testOrgAIKey = withController('Test AI key', async (req, res) => {
  if (!ensureAuthenticated(req, res)) return;
  const orgId = req.user!.organizationId;
  if (!orgId) return sendError(res, 404, 'No organization associated with this user');

  const parsed = parseBody(req.body);
  if (typeof parsed === 'string') return sendError(res, 400, parsed, ErrorCode.VALIDATION_ERROR);
  const { provider, model } = parsed;

  let apiKey: string;
  let region = parsed.region;
  let source: 'given' | 'saved';
  if (parsed.apiKey !== undefined) {
    const problem = keyProblem(provider, parsed.apiKey);
    if (problem) return sendError(res, 400, problem, ErrorCode.VALIDATION_ERROR);
    apiKey = parsed.apiKey;
    source = 'given';
  } else {
    let saved: Awaited<ReturnType<typeof organizationService.readAIProviderKey>>;
    try {
      saved = await organizationService.readAIProviderKey(String(orgId), provider);
    } catch (err) {
      if (!(err instanceof OrgAIKeyUnreadableError)) throw err;
      return sendError(res, 409, 'The saved key for this provider could not be decrypted; re-save it', ErrorCode.ORG_AI_KEY_UNREADABLE);
    }
    if (!saved) return sendError(res, 404, 'The organization has no saved key for this provider', ErrorCode.NOT_FOUND);
    apiKey = saved.apiKey;
    region ??= saved.region;
    source = 'saved';
  }
  if (provider === AMAZON_BEDROCK_PROVIDER_ID) {
    if (!region) return sendError(res, 400, `An Amazon Bedrock key needs a region: one of ${BEDROCK_BYOK_REGIONS.join(', ')}`, ErrorCode.VALIDATION_ERROR);
    if (!bedrockProfileFor(model, region)) return sendError(res, 400, `${model} is not offered in ${region}`, ErrorCode.VALIDATION_ERROR);
  }

  const result = await probeAIKey({ provider, apiKey, model, ...(provider === AMAZON_BEDROCK_PROVIDER_ID ? { region } : {}) });
  const outcome = result.ok ? 'ok' : result.kind;
  incCounter(METRIC, { provider, result: outcome });
  audit(req, 'ai.key.test', {
    targetType: 'organization',
    targetId: String(orgId),
    outcome: result.ok ? 'success' : 'failure',
    details: { provider, ...(region && provider === AMAZON_BEDROCK_PROVIDER_ID ? { region } : {}), model, source, result: outcome },
  });

  if (result.ok) return sendSuccess(res, 200, { ok: true, provider, model: result.model });
  if (result.kind === 'invalid') return sendError(res, 422, result.message, ErrorCode.AI_KEY_INVALID);
  return sendError(res, 502, result.message, ErrorCode.AI_PROVIDER_UNAVAILABLE);
});
