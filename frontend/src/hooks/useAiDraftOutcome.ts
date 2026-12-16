// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useMemo, useRef } from 'react';
import api from '@/lib/api';
import { ApiError } from '@/lib/api/errors';
import type { AiDraftFeature, AiDraftOutcome } from '@pipeline-builder/api-core/ai-catalog';

/** JSON with sorted keys, so two equal drafts compare equal whatever their key order. */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
    : v));
}

/** How an accepted draft reports: `edited_accepted` when what was submitted differs from what was offered. */
function acceptedOutcome(snapshot: string, final: unknown): AiDraftOutcome {
  return final !== undefined && stableJson(final) !== snapshot ? 'edited_accepted' : 'accepted';
}

/** Retries of one outcome the server answered 503 (it could not record it yet). */
const OUTCOME_MAX_RETRIES = 3;
/** Wait when the 503 named no Retry-After, and the most any Retry-After may hold an outcome back. */
const OUTCOME_DEFAULT_WAIT_S = 5;
const OUTCOME_MAX_WAIT_S = 30;

/**
 * Fire-and-forget: an outcome that fails to record is never the user's problem.
 * A draft that came without a draft id is never reported — the server redeems
 * that id (once) and would refuse the outcome without it.
 *
 * A 503 is the ONE refusal that is sent again: ask-agent answers it when the
 * quota service could not record the outcome, and gives the draft id back
 * first, so the same outcome under the same id is accepted later and counted
 * once however many times it lands. The request client never retries a POST
 * (a mutation could apply twice), so it happens here: after `Retry-After`
 * seconds (5 without one, at most 30), up to {@link OUTCOME_MAX_RETRIES} times.
 * Every other refusal (409 reused, 400 unknown or expired, 403, 429) is final.
 */
function send(feature: AiDraftFeature, outcome: AiDraftOutcome, draftId: string | undefined, attempt = 0): void {
  if (!draftId) return;
  try {
    void Promise.resolve(api.recordAiDraftOutcome(feature, outcome, draftId)).catch((err: unknown) => {
      if (!(err instanceof ApiError) || err.statusCode !== 503 || attempt >= OUTCOME_MAX_RETRIES) return;
      const waitS = Math.min(OUTCOME_MAX_WAIT_S, err.retryAfter && err.retryAfter > 0 ? err.retryAfter : OUTCOME_DEFAULT_WAIT_S);
      setTimeout(() => send(feature, outcome, draftId, attempt + 1), waitS * 1000);
    });
  } catch {
    // A missing client in a test double is not worth surfacing either.
  }
}

/**
 * Tracks ONE AI-generated draft at a time and reports what became of it, for
 * the AI usage report's acceptance rate (`POST /api/ask-agent/draft-outcome`):
 *
 *  - `offered(feature, draft, draftId)` — a new draft arrived, with the
 *    single-use id its generator issued. A previous draft still pending was
 *    replaced unused, so it is reported `discarded`.
 *  - `accepted(final?)` — the draft was created / deployed. `final` is what was
 *    actually submitted: different from the draft as offered ⇒ `edited_accepted`.
 *  - unmount with a draft still pending (the dialog closed, the tab changed) ⇒
 *    `discarded`. The report waits a microtask and is dropped if the component
 *    mounted again meanwhile: React StrictMode's simulated unmount/re-mount in
 *    development must not spend the single-use id of a draft that is still on
 *    screen. Re-offering the draft already pending (same id, as a re-run mount
 *    effect does) keeps it rather than reporting it replaced.
 *
 * Each draft reports once, under its own draft id (the server refuses a reused,
 * forged or expired one). Only the feature, the outcome and that id leave the
 * browser — the draft itself is compared locally and never sent.
 */
export function useAiDraftOutcome() {
  const pending = useRef<{ feature: AiDraftFeature; snapshot: string; draftId?: string } | null>(null);

  const discarded = useCallback(() => {
    const p = pending.current;
    if (!p) return;
    pending.current = null;
    send(p.feature, 'discarded', p.draftId);
  }, []);

  const offered = useCallback((feature: AiDraftFeature, draft: unknown, draftId?: string) => {
    const prev = pending.current;
    // The same draft offered again (put back after a run that produced nothing,
    // or an undone refinement): it keeps the snapshot it was first offered with,
    // so edits made since still count as edits.
    if (prev && draftId && prev.draftId === draftId) return;
    if (prev) send(prev.feature, 'discarded', prev.draftId);
    pending.current = { feature, snapshot: stableJson(draft), ...(draftId ? { draftId } : {}) };
  }, []);

  const accepted = useCallback((final?: unknown) => {
    const p = pending.current;
    if (!p) return;
    pending.current = null;
    send(p.feature, acceptedOutcome(p.snapshot, final), p.draftId);
  }, []);

  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // Only a REAL unmount reports: StrictMode re-mounts synchronously, before
      // this microtask runs.
      queueMicrotask(() => { if (!mounted.current) discarded(); });
    };
  }, [discarded]);

  return useMemo(() => ({ offered, accepted, discarded }), [offered, accepted, discarded]);
}

/**
 * {@link useAiDraftOutcome} for a surface that holds SEVERAL drafts at once —
 * the Ask panel, where one turn can draft a pipeline and the plugin it needs,
 * and every card stays reviewable and appliable until it is applied, dismissed
 * or the conversation ends. Each draft is tracked under its own draft id, so a
 * newer draft never reports an older one discarded while it is still on screen:
 *
 *  - `offered(feature, draft, draftId)` — track a draft (one without an id is
 *    never reported, as above; offering a tracked id again keeps it as is);
 *  - `accepted(draftId, final?)` / `discarded(draftId)` — that draft's outcome,
 *    once;
 *  - `discardAll()` — the conversation was cleared: every draft still tracked
 *    is reported discarded;
 *  - a real unmount reports every draft still tracked as discarded (the same
 *    StrictMode re-mount guard as the single-draft hook).
 */
export function useAiDraftOutcomes() {
  const pending = useRef(new Map<string, { feature: AiDraftFeature; snapshot: string }>());

  const offered = useCallback((feature: AiDraftFeature, draft: unknown, draftId?: string) => {
    if (!draftId || pending.current.has(draftId)) return;
    pending.current.set(draftId, { feature, snapshot: stableJson(draft) });
  }, []);

  const accepted = useCallback((draftId: string | undefined, final?: unknown) => {
    const p = draftId ? pending.current.get(draftId) : undefined;
    if (!p || !draftId) return;
    pending.current.delete(draftId);
    send(p.feature, acceptedOutcome(p.snapshot, final), draftId);
  }, []);

  const discarded = useCallback((draftId: string | undefined) => {
    const p = draftId ? pending.current.get(draftId) : undefined;
    if (!p || !draftId) return;
    pending.current.delete(draftId);
    send(p.feature, 'discarded', draftId);
  }, []);

  const discardAll = useCallback(() => {
    const all = [...pending.current.entries()];
    pending.current.clear();
    for (const [draftId, p] of all) send(p.feature, 'discarded', draftId);
  }, []);

  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      queueMicrotask(() => { if (!mounted.current) discardAll(); });
    };
  }, [discardAll]);

  return useMemo(() => ({ offered, accepted, discarded, discardAll }), [offered, accepted, discarded, discardAll]);
}
