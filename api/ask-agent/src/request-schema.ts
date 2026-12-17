// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { AI_DRAFT_FEATURES, AI_DRAFT_ID_PATTERN, AI_DRAFT_OUTCOMES, ASK_FEEDBACK_REASONS, ASK_PAGE_CONTEXTS } from '@pipeline-builder/api-core';
import type { AskPageContextBody } from '@pipeline-builder/api-core';
import { z } from 'zod';

/**
 * Total characters the client-held `history` may carry. It is resent as model
 * INPUT on every turn (and every agent step), so the per-message cap alone let
 * one `aiCalls` unit carry 20 × 8000 chars of context; a real conversation's
 * last turns fit comfortably here.
 */
export const MAX_HISTORY_CHARS = 32_000;

/**
 * The question bodies. `history` is the client-held transcript (there is no
 * server-side conversation store); it is bounded to keep the prompt sane.
 *
 * Ask answers ONLY with the Platform model, so a body carries no model choice:
 * no provider, model, key or key region. Every field a body does not list is
 * refused on its own name (a 400 `VALIDATION_ERROR` naming it and the fields it
 * does take), never quietly dropped — at the top level and inside a history
 * entry alike — so a client that still sends a key learns it was not used.
 */
const QUESTION_SHAPE = {
  // Sized to carry a full generation prompt (5000 chars) plus a short instruction.
  query: z.string().trim().min(1, 'query is required').max(6000),
  history: z
    // min(1): a provider refuses an empty turn, and an empty one carries nothing.
    // strict: an unknown key in an entry is refused, not stripped (zod reports it on the entry).
    .array(z.strictObject({ role: z.enum(['user', 'assistant']), content: z.string().min(1).max(8000) }))
    .max(20)
    .refine((h) => h.reduce((n, m) => n + m.content.length, 0) <= MAX_HISTORY_CHARS, `history may total at most ${MAX_HISTORY_CHARS} characters`)
    .optional(),
};

/**
 * A body of exactly `shape`'s fields. The refusal sits ON the unknown field
 * (`histroy: not accepted …`), which zod's own strict-object issue does not: it
 * is reported at the body's root.
 */
function questionBody<S extends z.ZodRawShape>(shape: S, accepted: string) {
  const fields: ReadonlySet<string> = new Set(Object.keys(shape));
  const message = `not accepted: the body takes only ${accepted}`;
  return z.looseObject(shape).superRefine((body, ctx) => {
    for (const key of Object.keys(body)) {
      if (!fields.has(key)) ctx.addIssue({ code: 'custom', path: [key], message });
    }
  });
}

/**
 * `POST /ask-agent` and `/ask-agent/stream`: read-only how-to answers over the
 * docs. They read no repository, so they take no `repoToken`.
 */
export const AskHowToBodySchema = questionBody(QUESTION_SHAPE, 'query and history');

/** `POST /ask-agent/agent/stream`: the tool-calling agent. */
export const AskAgentBodySchema = questionBody({
  ...QUESTION_SHAPE,
  /**
   * Private-repo access token for `propose_pipeline_from_repo` and
   * `propose_plugin_from_repo`. Handed to those tools out-of-band — it is never
   * placed in the model's context, so the model can neither see nor echo it.
   */
  repoToken: z.string().min(1).max(500).optional(),
  /**
   * The console page the question was asked from, so "this pipeline" means
   * something. Told to the model as one DATA line and NEVER trusted for access:
   * every tool read still rides the caller's own token, so a foreign id just
   * reads as not found. Strict like the rest of the body: an unknown key in it
   * is refused, not stripped.
   */
  context: z.strictObject({
    page: z.enum(ASK_PAGE_CONTEXTS),
    entityId: z.uuid().optional(),
  }).optional(),
}, 'query, history, repoToken and context');

/** The page an agent question was asked from: api-core's one definition, which the panel sends. */
export type { AskPageContextBody };

/**
 * The schema's `context` IS api-core's {@link AskPageContextBody}, both ways: a
 * field added to one and not the other fails the build here.
 */
type SchemaPageContext = NonNullable<z.infer<typeof AskAgentBodySchema>['context']>;
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
export const PAGE_CONTEXT_MATCHES_API_CORE: Same<SchemaPageContext, AskPageContextBody> = true;

/**
 * A cited doc id: a path under `docs/` ending `.md`, optionally with a section
 * anchor. Upper case is allowed in the PATH because `plugins/README.md` is a doc
 * id; the anchor is a slug. Nothing else — no spaces, no prose — so the field
 * cannot carry a question or a search term.
 */
const ASK_DOC_ID_PATTERN = /^[A-Za-z0-9/_.-]+\.md(#[a-z0-9-]+)?$/;

/**
 * What `POST /ask-agent/feedback` records. `answer-reason`: the optional reason
 * given after a thumbs-down, sent as its own record so the vote itself is
 * counted once.
 */
const ASK_FEEDBACK_KINDS = ['answer', 'answer-reason', 'help-search-miss'] as const;
export type AskFeedbackKind = (typeof ASK_FEEDBACK_KINDS)[number];

/** A reader's verdict on an answer. */
const ASK_FEEDBACK_RATINGS = ['up', 'down'] as const;
export type AskFeedbackRating = (typeof ASK_FEEDBACK_RATINGS)[number];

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
  kind: z.enum(ASK_FEEDBACK_KINDS),
  /** Required for `answer`; meaningless for a search miss. */
  rating: z.enum(ASK_FEEDBACK_RATINGS).optional(),
  /** Required for `answer-reason`: an allowlist (api-core ASK_FEEDBACK_REASONS), never free text. */
  reason: z.enum(ASK_FEEDBACK_REASONS).optional(),
  /** Doc ids the rated answer cited. Bounded — an answer cites a handful. */
  sources: z.array(z.string().max(200).regex(ASK_DOC_ID_PATTERN, 'each source must be a doc id (e.g. authentication.md)')).max(20).optional(),
}).refine((v) => v.kind !== 'answer' || v.rating !== undefined, {
  message: 'rating is required when kind is "answer"',
  path: ['rating'],
}).refine((v) => v.kind !== 'answer-reason' || v.reason !== undefined, {
  message: 'reason is required when kind is "answer-reason"',
  path: ['reason'],
});

export type AskFeedback = z.infer<typeof AskFeedbackSchema>;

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
