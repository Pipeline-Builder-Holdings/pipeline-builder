// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { ASK_PAGE_CONTEXTS } from '../../types/ai-catalog.js';
import { registry } from '../registry.js';

const tags = ['Ask'];
const auth = [{ bearerAuth: [] }];

/**
 * OpenAPI definitions for the "Ask" assistant service (api/ask-agent), mounted at
 * `/ask-agent`. Every route but `/feedback` is gated by the `ai_generation`
 * feature. The question routes are READ / PROPOSE only — the agent never
 * mutates; `propose_*` tool results are drafts the user confirms in the UI.
 */
export function registerAskAgentRoutes(): void {
  registry.registerPath({
    method: 'get',
    path: '/ask-agent/availability',
    summary: 'Whether the assistant can answer right now',
    description: 'A configuration-only prediction the Ask panel reads before offering the question box. `{ available: true, closesAt? }` (`closesAt`: the earlier close of Ask\'s own window and the Platform model\'s), or `{ available: false, reason, message, resumesAt? }` (`resumesAt`: the first time both windows are open) with `reason` one of `disabled-by-deployment` (ASK_AGENT_ENABLED=false), `disabled` (the organization switched AI off), `ask-scheduled-off` (outside ASK_AGENT_SCHEDULE_*), `platform-model-disabled` (no Platform model) or `scheduled-off` (the Platform model outside its window). Ask answers only with the Platform model, so in every unavailable case the panel offers help topics only.',
    tags,
    security: auth,
    responses: { 200: { description: 'The prediction' }, 403: { description: 'ai_generation feature required' }, 429: { description: 'Too many availability checks' } },
  });

  registry.registerPath({
    method: 'post',
    path: '/ask-agent',
    summary: 'Grounded how-to answer (non-streaming)',
    description: 'Answer a platform how-to question grounded in the docs corpus, on the Platform model. Reserves the model\'s aiCalls weight. Body: `{ query, history? }` (no `repoToken`: a how-to answer reads no repository, and no `context`). Answered only with the Platform model: any other field (`provider`, `model`, `apiKey`, `providerRegion`, …) is a 400 `VALIDATION_ERROR` naming it. While Ask or the Platform model is unavailable the turn is a 503 — `ASK_DISABLED` (Ask off on this deployment, or no Platform model) or `ASK_SCHEDULED_OFF` with `details.resumesAt` — and nothing is reserved.',
    tags,
    security: auth,
    responses: {
      200: { description: 'Answer with grounded sources' },
      400: { description: 'Invalid body, including any model choice (provider, model, apiKey, providerRegion)' },
      403: { description: 'ai_generation feature required' },
      429: { description: 'aiCalls quota exceeded or rate limited' },
      503: { description: 'ASK_DISABLED or ASK_SCHEDULED_OFF: help topics only' },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/ask-agent/stream',
    summary: 'Grounded how-to answer (SSE stream)',
    description: 'Same as POST /ask-agent (same body and refusals) but streams the grounded sources then answer tokens as Server-Sent Events.',
    tags,
    security: auth,
    responses: {
      200: { description: 'text/event-stream of sources + answer tokens' },
      400: { description: 'Invalid body, including any model choice (provider, model, apiKey, providerRegion)' },
      403: { description: 'ai_generation feature required' },
      429: { description: 'aiCalls quota exceeded or rate limited' },
      503: { description: 'ASK_DISABLED or ASK_SCHEDULED_OFF: help topics only' },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/ask-agent/agent/stream',
    summary: 'Tool-calling Ask agent (SSE stream)',
    description: `Runs the tool-calling assistant loop on the Platform model and streams reasoning tokens, tool-call events, and reviewable \`propose_*\` drafts (pipeline/plugin/template) as SSE. Read-only: proposals are confirmed separately in the UI. Body: \`{ query, history?, repoToken?, context? }\` — \`repoToken\` is handed to the from-repository tools out of band, never to the model; \`context\` is \`{ page, entityId? }\`, the console page the question was asked from (\`page\` one of ${ASK_PAGE_CONTEXTS.join(', ')}; \`entityId\` a UUID), told to the model as one line and never trusted for access — every tool read rides the caller's own token. An unknown field, here or inside \`context\`, is a 400 \`VALIDATION_ERROR\` naming it. Each turn also tells the model the caller's role, plan, features, permissions and the instance's optional services (from the verified token), and offers only the tools the caller can use. Same refusals as POST /ask-agent; delegated drafts are generated on the Platform model too.`,
    tags,
    security: auth,
    responses: {
      200: { description: 'text/event-stream of tokens, tool-calls, and proposal drafts' },
      400: { description: 'Invalid body, including any model choice (provider, model, apiKey, providerRegion) or a malformed `context`' },
      403: { description: 'ai_generation feature required' },
      429: { description: 'aiCalls quota exceeded or rate limited' },
      503: { description: 'ASK_DISABLED or ASK_SCHEDULED_OFF: help topics only' },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/ask-agent/feedback',
    summary: 'Rate an answer, or report a help search that found nothing',
    description: 'Body: `{ kind, rating?, reason?, sources? }`, with no free-text field: `kind` is `answer` | `answer-reason` | `help-search-miss`, `rating` (`up` | `down`) is required for `answer`, `reason` (a fixed list) for `answer-reason`, and `sources` are the doc ids the rated answer cited. Calls no model and reserves no aiCalls; NOT gated on `ai_generation`, because help serves everyone. Capped per user.',
    tags,
    security: auth,
    responses: {
      200: { description: '`{ recorded: true }`' },
      400: { description: 'Invalid body' },
      429: { description: 'Too many feedback reports, or apiCalls quota exceeded' },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/ask-agent/draft-outcome',
    summary: 'Record what became of an AI-generated draft',
    description: 'Body: `{ feature, outcome, draftId }`: `feature` one of `agent` | `pipeline-generate` | `plugin-generate`, `outcome` one of `accepted` | `edited_accepted` | `discarded`, and the single-use `draftId` the generator issued with the draft (bound to the org, the user and the feature, about an hour). Counted per org and feature in the AI usage report, never attributed to a person, and not billed (no apiCalls, no Ask rate limit). 409 `CONFLICT` for an id already used, 400 for an unknown, expired or foreign one. 503 `SERVICE_UNAVAILABLE` (`Retry-After: 5`) when the id cannot be verified, or the count could not be recorded: the id is given back, so the same outcome can be sent again and is counted once.',
    tags,
    security: auth,
    responses: {
      200: { description: '`{ recorded: true }`' },
      400: { description: 'Invalid body, or an unknown, expired or foreign draft id' },
      403: { description: 'ai_generation feature required, or the organization switched AI off' },
      409: { description: 'This draft\'s outcome was already recorded' },
      429: { description: 'Too many draft outcomes' },
      503: { description: 'The outcome could not be verified or recorded right now; send it again' },
    },
  });
}
