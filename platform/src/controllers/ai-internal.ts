// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `/internal/ai/*` — the org half of every AI call, for the services that make one
 * (pipeline, plugin and reporting read all three; ask-agent, which answers only with
 * the Platform model, and message read the switch only). INTERNAL: their signed
 * service tokens only (`requireInternalService`), and the mesh names the same callers
 * on the Istio targets.
 *
 *  - `GET /internal/ai/switch/:orgId` — the org's effective AI switch ALONE, so a
 *    caller that only honours it never learns which providers a tenant holds keys for.
 *
 *  - `GET /internal/ai/access/:orgId` — the org's AI switch and WHICH providers it holds
 *    its own key for. Names only; read on every AI request (cached briefly by the caller).
 *
 *  - `GET /internal/ai/keys/:orgId/:provider` — the DECRYPTED key, so the call can be
 *    billed to the org's own provider account instead of the platform's, plus the
 *    region a region-scoped key (Amazon Bedrock) is used in. The org BYOK keys were
 *    write-only until this route: encrypted on save, read by nothing.
 *
 * KEY HANDLING. The plaintext exists only in this response body: never logged (the
 * controller logs nothing about the value), never in an error, never cached here. Each
 * read is AUDITED (`org.ai-key.read`) with the calling service as actor and the provider
 * name (plus a Bedrock key's region) as the only details — so "who has been reading our
 * key" has an answer, without the trail itself holding key material. The caller caches for at most
 * `ORG_AI_KEY_TTL_MS` (default 60s), which bounds the audit volume to about one row per
 * provider per service replica per minute of use.
 *
 * TENANCY. The service token is minted FOR the org it asks about; a token scoped to a
 * different org is refused. That is not a boundary against a compromised caller (it can
 * mint any org), but it makes every read name its org consistently in the token, the
 * path and the audit row.
 */

import { ErrorCode, PLATFORM_INTERNAL, contractErrorMessage, parseContractParams, sendError, sendSuccess } from '@pipeline-builder/api-core';
import { audit } from '../helpers/audit.js';
import { withController } from '../helpers/controller-helper.js';
import { scopedOrg } from '../helpers/internal-scope.js';
import { incCounter } from '../observability/metrics.js';
import { organizationService } from '../services/index.js';
import { OrgAIKeyUnreadableError } from '../services/org-errors.js';

/**
 * Params are validated by the endpoints' contracts (api-core `PLATFORM_INTERNAL`):
 * org ids are ObjectIds plus the system org's well-known id, and a key read names
 * one of the catalog's BYOK providers — the same list the write side stores
 * (services/organization-ai-secrets.ts). The Platform model's provider
 * (`platform-bedrock`) is not in it: it never takes an org key.
 *
 * HIERARCHY. Both reads are lineage-aware (services/organization-ai-config.ts): a
 * team is off when an ancestor turned AI off, and uses the nearest ancestor's key
 * when it holds none of its own. A key read's audit row is filed against the HOLDER
 * (`affectedOrgId`, `details.sourceOrgId`), whose key it is.
 *
 * METRICS. `platform_org_ai_switch_reads_total{result}`, `platform_org_ai_access_reads_total{result}` and
 * `platform_org_ai_key_reads_total{provider,result}`, result `ok | not_found |
 * forbidden` (+ `unreadable` for a key that does not decrypt).
 */
const { orgAIAccess: ACCESS, orgAIKey: KEY, orgAISwitch: SWITCH } = PLATFORM_INTERNAL;

const SWITCH_METRIC = 'platform_org_ai_switch_reads_total';
const ACCESS_METRIC = 'platform_org_ai_access_reads_total';
const KEY_METRIC = 'platform_org_ai_key_reads_total';

/** GET /internal/ai/switch/:orgId → `{ aiEnabled }` (the effective switch, nothing else). */
export const getOrgAISwitch = withController('Org AI switch', async (req, res) => {
  const orgId = scopedOrg(SWITCH, req, res, () => incCounter(SWITCH_METRIC, { result: 'forbidden' }));
  if (!orgId) return;
  const access = await organizationService.getAIAccess(orgId);
  if (!access) {
    incCounter(SWITCH_METRIC, { result: 'not_found' });
    return sendError(res, 404, 'Organization not found');
  }
  incCounter(SWITCH_METRIC, { result: 'ok' });
  sendSuccess(res, 200, { aiEnabled: access.aiEnabled });
});

/** GET /internal/ai/access/:orgId → `{ aiEnabled, providers }`. */
export const getOrgAIAccess = withController('Org AI access', async (req, res) => {
  // The ACCESS params are the org alone, so a key read's provider is not judged
  // in the scope check: an unscoped token meets the 403 before a provider 400.
  const orgId = scopedOrg(ACCESS, req, res, () => incCounter(ACCESS_METRIC, { result: 'forbidden' }));
  if (!orgId) return;
  const access = await organizationService.getAIAccess(orgId);
  if (!access) {
    incCounter(ACCESS_METRIC, { result: 'not_found' });
    return sendError(res, 404, 'Organization not found');
  }
  incCounter(ACCESS_METRIC, { result: 'ok' });
  sendSuccess(res, 200, access);
});

/** GET /internal/ai/keys/:orgId/:provider → `{ provider, apiKey, region? }` (audited, never logged). */
export const getOrgAIKey = withController('Org AI key', async (req, res) => {
  // The provider label is the raw path value only once the contract accepted it.
  const rawProvider = typeof req.params?.provider === 'string' ? req.params.provider : 'unknown';
  const orgId = scopedOrg(ACCESS, req, res, () => incCounter(KEY_METRIC, { provider: providerLabel(rawProvider), result: 'forbidden' }));
  if (!orgId) return;
  const params = parseContractParams(KEY, req);
  if (!params.ok) return sendError(res, 400, contractErrorMessage(params));
  const { provider } = params.value;

  let stored: Awaited<ReturnType<typeof organizationService.readAIProviderKey>>;
  try {
    stored = await organizationService.readAIProviderKey(orgId, provider);
  } catch (err) {
    if (!(err instanceof OrgAIKeyUnreadableError)) throw err;
    incCounter(KEY_METRIC, { provider, result: 'unreadable' });
    audit(req, 'org.ai-key.read', {
      targetType: 'organization',
      targetId: orgId,
      affectedOrgId: err.sourceOrgId,
      outcome: 'failure',
      details: { provider, outcome: 'unreadable', sourceOrgId: err.sourceOrgId },
    });
    return sendError(
      res, 409,
      'The organization\'s saved key for this provider could not be decrypted; an administrator must re-save it in Settings',
      ErrorCode.ORG_AI_KEY_UNREADABLE,
    );
  }
  if (!stored) {
    incCounter(KEY_METRIC, { provider, result: 'not_found' });
    return sendError(res, 404, 'The organization has no key for this provider');
  }

  incCounter(KEY_METRIC, { provider, result: 'ok' });
  audit(req, 'org.ai-key.read', {
    targetType: 'organization',
    targetId: orgId,
    affectedOrgId: stored.sourceOrgId,
    details: { provider, ...(stored.region ? { region: stored.region } : {}), sourceOrgId: stored.sourceOrgId },
  });
  sendSuccess(res, 200, { provider, apiKey: stored.apiKey, ...(stored.region ? { region: stored.region } : {}) });
});

/** A bounded metric label for a provider path value the contract has not judged yet. */
function providerLabel(raw: string): string {
  return KEY.params!.safeParse({ orgId: '0'.repeat(24), provider: raw }).success ? raw : 'invalid';
}
