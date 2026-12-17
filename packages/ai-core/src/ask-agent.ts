// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

// The "Ask" agent's read-only "Explain" brain: retrieval-augmented how-to answers.
//
// `streamHowTo` retrieves the most relevant documentation chunks from
// a GroundingIndex and asks the model to answer using ONLY that context, citing the
// sections it used. This is the read-only core — no write tools, nothing
// mutated. The HTTP service wires a model (via the provider registry) + a docs index
// to it and streams the result over SSE.

import { streamText } from 'ai';
import type { LanguageModel, LanguageModelUsage, TextStreamPart, ToolSet } from 'ai';

import { cachedSystemPrompt } from './ai-call.js';

import type { GroundingIndex, GroundingHit } from './grounding.js';

/**
 * A source the answer was grounded in, for attribution / deep-linking. The
 * contract the Ask panel renders (one row per `doc`):
 *  - `id` — the chunk id, e.g. `authentication.md#setting-up-sso`;
 *  - `doc` — the file, relative to `docs/` (`authentication.md`, `plugins/README.md`);
 *  - `url` — the page plus the section anchor: `docs/authentication#setting-up-sso`;
 *    a README links its folder (`docs/plugins/#catalog`, `docs/#anchor`); an intro
 *    chunk (no heading) links the page with no anchor.
 */
export interface AskSource {
  id: string;
  doc: string;
  title?: string;
  url: string;
}

/** One client-held conversation turn. */
export interface AskTurn {
  role: 'user' | 'assistant';
  content: string;
}

/** How many chunks a how-to answer retrieves. */
export const ASK_TOP_K = 8;

export interface HowToOptions {
  model: LanguageModel;
  /** The user's question. */
  query: string;
  /** Documentation index to ground against. */
  index: GroundingIndex;
  /** How many chunks to retrieve (default {@link ASK_TOP_K}). */
  topK?: number;
  /** Optional prior turns for multi-turn context (client-held). */
  history?: AskTurn[];
  /** Doc files never grounded on (operator-only docs, for a caller who is not an operator). */
  excludeDocs?: ReadonlySet<string>;
  /**
   * A plan already made by {@link planHowTo} (the routes plan before the call, to
   * report its sources). Given ⇒ `query`/`index`/`history`/`excludeDocs` are not read again.
   */
  plan?: HowToPlan;
  /** Aborts the provider call when the client disconnects (avoids wasted spend). */
  abortSignal?: AbortSignal;
  /** Caps the answer's length (and so its token cost). Unset ⇒ the provider default. */
  maxOutputTokens?: number;
  /** Sampling temperature — pass `aiCallSettings(...)`, which omits it for models that refuse one. */
  temperature?: number;
  /** SDK same-provider retries (pass `aiCallSettings(...)`). */
  maxRetries?: number;
}

/**
 * Version of the how-to prompt below. Bump it on ANY wording change: it is recorded
 * on every `ask.query` audit row, so a change in answer quality can be traced to the
 * prompt that produced it.
 */
export const ASK_HOWTO_PROMPT_VERSION = 'ask-howto@2';

const SYSTEM_PROMPT = [
  'You are the Pipeline Builder "Ask" assistant. You help users understand and use the',
  'platform. Answer the question using ONLY the documentation context provided below.',
  '',
  'Rules:',
  '- If the answer is not in the context, say you do not have documentation covering it and',
  '  suggest the closest relevant area — do NOT invent commands, env vars, or endpoints.',
  '- Be concise and concrete. Prefer steps and exact names from the context.',
  '- When you use a section, cite it by its title so the user can find it.',
  '- This is a read-only assistant: never claim to have changed anything.',
].join('\n');

/** Assemble the retrieved chunks into a labelled context block for the model. */
export function buildGroundingContext(hits: GroundingHit[]): string {
  if (hits.length === 0) return '(no matching documentation found)';
  return hits
    .map((h, i) => {
      const label = h.doc.title ? `${h.doc.title} [${h.doc.id}]` : h.doc.id;
      return `### Source ${i + 1}: ${label}\n${h.doc.text}`;
    })
    .join('\n\n');
}

/**
 * The per-call SDK settings the caller supplied (unset ones are left to the SDK).
 * `allowSystemInMessages`: the grounding context is a second SYSTEM message after
 * the cacheable static prompt (see {@link buildMessages}), and the SDK refuses
 * system-role entries in `messages` (InvalidPromptError) unless told otherwise.
 */
function callSettings(opts: HowToOptions) {
  return {
    allowSystemInMessages: true,
    abortSignal: opts.abortSignal,
    maxOutputTokens: opts.maxOutputTokens,
    ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
    ...(opts.maxRetries !== undefined ? { maxRetries: opts.maxRetries } : {}),
  };
}

/** The page anchor of a hit: its own, else the fragment of its id (an intro chunk has none). */
function anchorOf(hit: GroundingHit): string | undefined {
  if (hit.doc.doc !== undefined) return hit.doc.anchor;
  const hash = hit.doc.id.indexOf('#');
  return hash >= 0 ? hit.doc.id.slice(hash + 1) : undefined;
}

/** Retrieved chunks as {@link AskSource}s — the citation contract, shared by the how-to routes and the agent's `answer_how_to`. */
export function askSources(hits: GroundingHit[]): AskSource[] {
  return hits.map((h) => {
    const doc = h.doc.doc ?? h.doc.id.split('#')[0];
    const page = h.doc.url ?? `docs/${doc.replace(/\.md$/, '')}`;
    const anchor = anchorOf(h);
    return { id: h.doc.id, doc, title: h.doc.title, url: anchor ? `${page}#${anchor}` : page };
  });
}

/**
 * The client-held history in a shape every provider accepts: leading assistant
 * turns dropped (Bedrock refuses a conversation that does not open with the
 * user), adjacent same-role turns merged (strict alternation), and a TRAILING user
 * turn dropped — a question that got no answer (it failed, or was stopped before
 * any text) carries nothing to build on, and the new query is the user turn that
 * follows. Anything that is not an assistant turn is pinned to `user`, never
 * system authority.
 */
export function normalizeHistory(history: ReadonlyArray<{ role: string; content: unknown }> | undefined): AskTurn[] {
  const out: AskTurn[] = [];
  for (const m of history ?? []) {
    const role: AskTurn['role'] = m.role === 'assistant' ? 'assistant' : 'user';
    const content = String(m.content ?? '');
    if (!content.trim()) continue;
    if (out.length === 0 && role === 'assistant') continue;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content = `${last.content}\n\n${content}`;
    else out.push({ role, content });
  }
  while (out.length > 0 && out[out.length - 1].role === 'user') out.pop();
  return out;
}

/** A planned how-to prompt: the messages to send and the sources they cite. */
export interface HowToPlan {
  messages: ReturnType<typeof buildMessages>;
  sources: AskSource[];
}

/**
 * Retrieve a how-to prompt. Retrieval searches the query PLUS the last user turn
 * of the (normalized) history, so a follow-up ("and how do I test it?") keeps
 * its topic.
 */
export function planHowTo(opts: Pick<HowToOptions, 'query' | 'index' | 'history' | 'topK' | 'excludeDocs'>): HowToPlan {
  const history = normalizeHistory(opts.history);
  const lastUser = [...history].reverse().find((m) => m.role === 'user')?.content;
  const hits = opts.index.search(lastUser ? `${opts.query}\n${lastUser}` : opts.query, opts.topK ?? ASK_TOP_K, { excludeDocs: opts.excludeDocs });
  const context = buildGroundingContext(hits);
  return { messages: buildMessages(history, opts.query, context), sources: askSources(hits) };
}

/**
 * Build the messages array: the STATIC system prompt first (marked cacheable — it is
 * the prefix every turn shares), then the per-query documentation context as its own
 * system message, then the (normalized) history and the question.
 */
function buildMessages(history: AskTurn[], query: string, context: string) {
  return [
    cachedSystemPrompt(SYSTEM_PROMPT),
    { role: 'system' as const, content: `## Documentation context\n\n${context}` },
    // History is CLIENT-held, and the call allows system-role messages (for the
    // context above), so normalizeHistory pins its roles: anything but an
    // assistant turn goes in as user content, never with system authority.
    ...history.map((m) => ({ role: m.role, content: m.content })),
    { role: 'user' as const, content: query },
  ];
}

/** What a how-to stream yields. */
export type AskStreamEvent =
  /** The provider has started responding — a paid call has been made. */
  | { type: 'provider-responded' }
  /** A chunk of answer text. */
  | { type: 'text'; text: string }
  /**
   * The call finished: its total token usage, for accounting and the audit row,
   * and WHY it finished (`'length'` = cut at the output cap: not a whole answer).
   */
  | { type: 'usage'; usage?: LanguageModelUsage; finishReason?: string };

/**
 * Stream a grounded answer. The retrieved `sources` come back immediately (so the
 * UI can show them while tokens arrive), beside the live `events`.
 *
 * Built on the SDK's full stream rather than `textStream`, which silently drops
 * error parts (a failed provider call would look like an empty "answer") and
 * gives no signal that the provider was reached. Here a provider error THROWS
 * from the iterator, and `provider-responded` marks the moment a call was paid
 * for — so callers can refund exactly when the provider was never reached.
 */
export function streamHowTo(opts: HowToOptions): { sources: AskSource[]; events: AsyncIterable<AskStreamEvent> } {
  const { messages, sources } = opts.plan ?? planHowTo(opts);
  const result = streamText({ model: opts.model, messages, ...callSettings(opts) });
  return { sources, events: toAskEvents(result.fullStream, opts.abortSignal) };
}

/**
 * The SDK reports an aborted call as a closing `abort` part, not an error. A
 * TIMEOUT abort (`aiCallSignal`'s `TimeoutError`) is rethrown so the caller answers
 * 504 rather than returning a truncated answer as a success; a client abort just
 * ends the stream — nobody is left to answer.
 */
async function* toAskEvents(
  parts: AsyncIterable<TextStreamPart<ToolSet>>,
  abortSignal?: AbortSignal,
): AsyncIterable<AskStreamEvent> {
  for await (const part of parts) {
    switch (part.type) {
      case 'start-step':
        yield { type: 'provider-responded' };
        break;
      case 'text-delta':
        if (part.text) yield { type: 'text', text: part.text };
        break;
      case 'finish':
        if (part.totalUsage || part.finishReason) {
          yield {
            type: 'usage',
            ...(part.totalUsage ? { usage: part.totalUsage } : {}),
            ...(part.finishReason ? { finishReason: part.finishReason } : {}),
          };
        }
        break;
      case 'error':
        throw part.error instanceof Error ? part.error : new Error(String(part.error));
      case 'abort': {
        const reason: unknown = abortSignal?.reason;
        if ((reason as { name?: unknown } | undefined)?.name === 'TimeoutError') throw reason;
        return;
      }
      default:
        break;
    }
  }
}
