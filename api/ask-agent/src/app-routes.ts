// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { BEDROCK_PROXY_PREFIX } from '@pipeline-builder/ai-core';
import { requireAuth, type QuotaService } from '@pipeline-builder/api-core';
import { apiCallsQuota, createAuthenticatedWithOrgRoute, type CreateAppOptions } from '@pipeline-builder/api-server';
import type { Express } from 'express';

import { createAgentRoutes } from './routes/agent.js';
import { createAskRoutes } from './routes/ask.js';
import { createBedrockProxyRoutes, type BedrockProxyDeps } from './routes/bedrock-proxy.js';
import { createDraftOutcomeRoutes } from './routes/draft-outcome.js';
import { trackAskInflight } from './services/inflight.js';

/** Dependencies the route factories need. */
export interface AskRouteDeps {
  quotaService: QuotaService;
  /** The Bedrock proxy's credential and HTTP client (defaults: the real ones). */
  bedrockProxy?: BedrockProxyDeps;
}

/**
 * The app options `index.ts` (and every test of the real mount) builds with: the
 * global JSON parser skips the Bedrock proxy, which forwards the exact bytes.
 */
export const askAgentAppOptions: CreateAppOptions = { jsonBodyExclude: [BEDROCK_PROXY_PREFIX] };

/**
 * Mount every ask-agent route on `app`. Shared by `index.ts` (the running
 * service) and the route-coverage test, so the route table the test checks is
 * the one production serves.
 */
export function mountRoutes(app: Express, { quotaService, bedrockProxy }: AskRouteDeps): void {
  // -- POST /internal/bedrock/model/:modelId/converse[-stream] -----------------------
  // The Platform model on Amazon Bedrock for the services with no Bedrock grant
  // of their own: plugin on aws/ec2 and message on every target.
  // Service-to-service only: the gateway routes only /ask-agent here,
  // `requireAuth` verifies the token and the route admits plugin and message
  // alone (see routes/bedrock-proxy.ts).
  app.use(BEDROCK_PROXY_PREFIX, requireAuth, createBedrockProxyRoutes(bedrockProxy));

  // -- POST /ask-agent/draft-outcome ---------------------------------------------
  // Mounted FIRST, outside the `apiCallsQuota` meter/check and the per-org Ask
  // rate limit below: reporting what became of a draft is not an Ask, so it must
  // neither spend the org's apiCalls / Ask allowance nor be refused because they
  // ran out. Auth + orgId run only for this path; the router keeps its own gates
  // (requireAskAccess, ai_generation, the org's AI switch, the per-user cap) and
  // the single-use draft id check. Any other /ask-agent request falls through it untouched.
  app.use('/ask-agent/draft-outcome', ...createAuthenticatedWithOrgRoute());
  app.use('/ask-agent', createDraftOutcomeRoutes());

  // -- /ask-agent routes --------------------------------------------------------
  // Auth + orgId at the mount; each handler adds its own capability gate
  // (`requireAskAccess`) and `requireFeature('ai_generation')`. The per-org Ask
  // limit, which caps LLM spend per tenant, sits on the three QUESTION routes
  // only (services/ask-rate-limit.ts): the panel's probes and ratings call no
  // model and never draw from it.
  //
  // `apiCallsQuota` meters each 2xx and arms an apiCalls check that runs right
  // after requireAuth (docs/quotas.md): an Ask costs ONE apiCall on top of the
  // aiCalls reservation each handler makes for the LLM spend itself. Mounted
  // ONCE ahead of both routers so no route meters twice. `GET /availability`
  // is a QUOTA_EXEMPT_ROUTE (api-core): the panel reads it on every open, so it
  // is neither billed nor refused.
  // Ask questions in flight (`ask_inflight_requests{kind="ask"}`), the signal
  // ask-agent scales on: counted from arrival to close, refusals included.
  app.use('/ask-agent', trackAskInflight);
  app.use('/ask-agent', ...apiCallsQuota(quotaService));
  app.use(
    '/ask-agent',
    ...createAuthenticatedWithOrgRoute(),
    createAskRoutes(quotaService),
    createAgentRoutes(quotaService),
  );
}
