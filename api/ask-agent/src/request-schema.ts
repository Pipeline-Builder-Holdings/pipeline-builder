// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  AI_DRAFT_FEATURES, AI_DRAFT_ID_PATTERN, AI_DRAFT_OUTCOMES, AIProviderRegionShape, oneReadMode, refineAIProviderRegion, RepositoryReadShape,
} from '@pipeline-builder/api-core';
import { z } from 'zod';

/**
 * Total characters the client-held `history` may carry. It is resent as model
 * INPUT on every turn (and every agent step), so the per-message cap alone let
 * one `aiCalls` unit carry 20 × 8000 chars of context; a real conversation's
 * last turns fit comfortably here.
 */
export const MAX_HISTORY_CHARS = 32_000;

/**
 * Request body shared by the read-only how-to routes (`/ask-agent`, `/ask-agent/stream`) and the
 * tool-calling agent (`/ask-agent/agent/stream`). `history` is the client-held transcript
 * (there is no server-side conversation store); it is bounded to keep the prompt sane.
 */
export const AskBodySchema = z.object({
  // Sized to carry a full generation prompt (the create dialogs allow 5000 chars)
  // plus the short instruction the dialogs wrap it in when routed via the agent.
  query: z.string().trim().min(1, 'query is required').max(6000),
  // Bounded like every other free-form input: each value reaches provider
  // resolution (and `apiKey` an outbound request header), so an oversized one
  // is refused here rather than carried that far.
  provider: z.string().max(64).optional(),
  model: z.string().max(256).optional(),
  apiKey: z.string().max(1000).optional(),
  /**
   * The AWS region of a BYOK Amazon Bedrock key — required exactly when
   * `provider === 'amazon-bedrock'` carries an `apiKey` (the generators' own rule,
   * `refineAIProviderRegion`). Forwarded to the delegated generators with the key.
   */
  ...AIProviderRegionShape,
  /**
   * Private-repo access token for `propose_pipeline_from_repo`. Handed to that
   * tool out-of-band (like provider/model) — it is never placed in the model's
   * context, so the model can neither see nor echo it.
   */
  repoToken: z.string().min(1).max(500).optional(),
  /**
   * How `propose_pipeline_from_repo` reads a repository that can't be read
   * anonymously — the org's stored GitHub token (`stored_token`), a CodeConnections
   * connection (`connection` + `connectionArn`), or not at all (`skip`) — and the
   * runner / region that reads it. The same fields, and the same rule (a token or
   * a read mode, never both), as the generator it delegates to. Set by the create
   * dialog from the person's choice and handed to the tool out-of-band like
   * `repoToken`: the model never sees or chooses them.
   */
  ...RepositoryReadShape,
  history: z
    // min(1): a provider refuses an empty turn, and an empty one carries nothing.
    .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().min(1).max(8000) }))
    .max(20)
    .refine((h) => h.reduce((n, m) => n + m.content.length, 0) <= MAX_HISTORY_CHARS, `history may total at most ${MAX_HISTORY_CHARS} characters`)
    .optional(),
}).superRefine((body, ctx) => {
  oneReadMode(body, ctx);
  refineAIProviderRegion(body, ctx);
});

/**
 * A cited doc id: a path under `docs/` ending `.md`, optionally with a section
 * anchor. Upper case is allowed in the PATH because `plugins/README.md` is a doc
 * id; the anchor is a slug. Nothing else — no spaces, no prose — so the field
 * cannot carry a question or a search term.
 */
export const ASK_DOC_ID_PATTERN = /^[A-Za-z0-9/_.-]+\.md(#[a-z0-9-]+)?$/;

/**
 * `POST /ask-agent/feedback` — a reader rating an answer, or a help search that found
 * nothing.
 *
 * Carries NO free text, by construction rather than by convention: there is no
 * field a question or a search term could travel in. `sources` are doc ids the
 * answer cited (`authentication.md`), which name the thing to fix and are not
 * user input.
 */
export const AskFeedbackSchema = z.object({
  kind: z.enum(['answer', 'help-search-miss']),
  /** Required for `answer`; meaningless for a search miss. */
  rating: z.enum(['up', 'down']).optional(),
  /** Doc ids the rated answer cited. Bounded — an answer cites a handful. */
  sources: z.array(z.string().max(200).regex(ASK_DOC_ID_PATTERN, 'each source must be a doc id (e.g. authentication.md)')).max(20).optional(),
}).refine((v) => v.kind !== 'answer' || v.rating !== undefined, {
  message: 'rating is required when kind is "answer"',
  path: ['rating'],
});

/**
 * POST /ask-agent/draft-outcome — what the user did with one AI-generated draft.
 * Two closed catalogs — the ONE shared copy in api-core (`AI_DRAFT_FEATURES` /
 * `AI_DRAFT_OUTCOMES`), which the quota service validates the forwarded body
 * against again — plus the `draftId` the generator issued with that draft
 * (single use, bound to the org, the user and the feature). Unknown keys are
 * stripped, so a prompt or draft sent by mistake never leaves this service.
 */
export const AskDraftOutcomeSchema = z.object({
  feature: z.enum(AI_DRAFT_FEATURES),
  outcome: z.enum(AI_DRAFT_OUTCOMES),
  draftId: z.string().regex(AI_DRAFT_ID_PATTERN, 'draftId is not a draft id'),
});
