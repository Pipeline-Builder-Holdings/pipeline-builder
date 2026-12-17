// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Ask request bounds that size one aiCalls unit: the client-held history is
 * resent as model input on every turn, so its TOTAL is capped, not just each
 * message.
 */

import { describe, it, expect } from '@jest/globals';
import { AI_DRAFT_FEATURES, AI_DRAFT_OUTCOMES } from '@pipeline-builder/api-core';
import { AskAgentBodySchema as AskBodySchema, AskDraftOutcomeSchema, AskHowToBodySchema, AskFeedbackSchema, MAX_HISTORY_CHARS } from '../src/request-schema.js';

const msgs = (n: number, len: number) => Array.from({ length: n }, () => ({ role: 'user' as const, content: 'x'.repeat(len) }));

describe('AskBodySchema history', () => {
  it('accepts a history up to the total cap', () => {
    expect(AskBodySchema.safeParse({ query: 'q', history: msgs(4, MAX_HISTORY_CHARS / 4) }).success).toBe(true);
  });

  it('refuses a history whose messages each fit but whose total does not', () => {
    const r = AskBodySchema.safeParse({ query: 'q', history: msgs(5, 7_000) });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain(`${MAX_HISTORY_CHARS}`);
  });
});

describe('AskBodySchema history entries', () => {
  it('refuses an EMPTY history message (a provider refuses an empty turn)', () => {
    expect(AskBodySchema.safeParse({ query: 'q', history: [{ role: 'user', content: '' }] }).success).toBe(false);
    expect(AskBodySchema.safeParse({ query: 'q', history: [{ role: 'user', content: 'x' }] }).success).toBe(true);
  });
});

describe('AskBodySchema takes no model choice: Ask answers only with the Platform model', () => {
  it('accepts a question with its history and private-repo token', () => {
    const parsed = AskBodySchema.safeParse({ query: 'q', repoToken: 't', history: [{ role: 'user', content: 'x' }] });
    expect(parsed.success).toBe(true);
    expect(parsed.data).toEqual({ query: 'q', repoToken: 't', history: [{ role: 'user', content: 'x' }] });
  });

  it.each([
    ['provider', 'anthropic'],
    ['model', 'claude-sonnet-5-5'],
    ['apiKey', 'k'.repeat(24)],
    ['providerRegion', 'eu-west-1'],
  ])('refuses %s with an issue on that field, never quietly dropping it', (field, value) => {
    const r = AskBodySchema.safeParse({ query: 'q', [field]: value });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual([field]);
    expect(r.error?.issues[0]?.message).toBe('not accepted: the body takes only query, history, repoToken and context');
  });

  it('refuses any other unknown field the same way (repoRead, region)', () => {
    expect(AskBodySchema.safeParse({ query: 'q', repoRead: 'connection' }).success).toBe(false);
    expect(AskBodySchema.safeParse({ query: 'q', region: 'us-east-1' }).success).toBe(false);
  });
});

describe('an unknown field is refused on its own name, with the fields the body DOES take', () => {
  it('a typo is told the accepted fields, not about providers', () => {
    const r = AskBodySchema.safeParse({ query: 'q', histroy: [] });
    expect(r.error?.issues).toEqual([expect.objectContaining({ path: ['histroy'], message: 'not accepted: the body takes only query, history, repoToken and context' })]);
  });

  it('an unknown field INSIDE a history entry is refused, never stripped', () => {
    const r = AskBodySchema.safeParse({ query: 'q', history: [{ role: 'user', content: 'x', apiKey: 'k'.repeat(24) }] });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(['history', 0]);
  });
});

describe('AskBodySchema page context (where the question was asked from)', () => {
  const ID = '0b6f8e2a-4c1d-4e7a-9b3f-2d5c8a1e6f40';

  it.each(['pipeline', 'pipeline-run', 'plugin', 'template', 'installs', 'compliance', 'settings', 'billing'])('accepts page %s, with or without an entity id', (page) => {
    expect(AskBodySchema.safeParse({ query: 'q', context: { page } }).data?.context).toEqual({ page });
    expect(AskBodySchema.safeParse({ query: 'q', context: { page, entityId: ID } }).data?.context).toEqual({ page, entityId: ID });
  });

  it('refuses a page outside the catalog', () => {
    const r = AskBodySchema.safeParse({ query: 'q', context: { page: 'admin' } });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(['context', 'page']);
  });

  it('refuses an entity id that is not a UUID (it is never a path, a name or prose)', () => {
    for (const entityId of ['../admin', 'my pipeline', 'abc', `${ID}/x`]) {
      const r = AskBodySchema.safeParse({ query: 'q', context: { page: 'pipeline', entityId } });
      expect(r.success).toBe(false);
      expect(r.error?.issues[0]?.path).toEqual(['context', 'entityId']);
    }
  });

  it('refuses an unknown key INSIDE the context, never stripping it', () => {
    const r = AskBodySchema.safeParse({ query: 'q', context: { page: 'pipeline', orgId: 'other-org' } });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(['context']);
  });

  it('refuses a context with no page', () => {
    expect(AskBodySchema.safeParse({ query: 'q', context: { entityId: ID } }).success).toBe(false);
  });

  it('the how-to routes take no context: they answer from the docs alone', () => {
    const r = AskHowToBodySchema.safeParse({ query: 'q', context: { page: 'pipeline' } });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(['context']);
  });
});

describe('the how-to routes take no repoToken: they never read a repository', () => {
  it('refuses repoToken with an issue on that field', () => {
    const r = AskHowToBodySchema.safeParse({ query: 'q', repoToken: 't' });
    expect(r.success).toBe(false);
    expect(r.error?.issues).toEqual([expect.objectContaining({ path: ['repoToken'], message: 'not accepted: the body takes only query and history' })]);
  });

  it('takes a question and its history', () => {
    expect(AskHowToBodySchema.safeParse({ query: 'q', history: [{ role: 'assistant', content: 'a' }] }).success).toBe(true);
  });
});

describe('AskFeedbackSchema', () => {
  it('requires a rating for an answer, not for a search miss', () => {
    expect(AskFeedbackSchema.safeParse({ kind: 'answer' }).success).toBe(false);
    expect(AskFeedbackSchema.safeParse({ kind: 'answer', rating: 'up' }).success).toBe(true);
    expect(AskFeedbackSchema.safeParse({ kind: 'help-search-miss' }).success).toBe(true);
  });

  it('takes a thumbs-down reason from an allowlist only', () => {
    expect(AskFeedbackSchema.safeParse({ kind: 'answer-reason', reason: 'outdated', sources: ['billing.md'] }).success).toBe(true);
    expect(AskFeedbackSchema.safeParse({ kind: 'answer-reason', reason: 'unanswered' }).success).toBe(true);
    expect(AskFeedbackSchema.safeParse({ kind: 'answer-reason' }).success).toBe(false);
    expect(AskFeedbackSchema.safeParse({ kind: 'answer-reason', reason: 'it was rubbish' }).success).toBe(false);
  });

  it('accepts only doc ids as sources — never free text', () => {
    const ok = (sources: string[]) => AskFeedbackSchema.safeParse({ kind: 'answer', rating: 'down', sources }).success;
    // A README keeps its upper-case name: that IS its doc id (plugins/README.md).
    expect(ok(['authentication.md', 'plugins/README.md', 'runbooks/secret-rotation.md#steps'])).toBe(true);
    expect(ok(['how do I reset my password'])).toBe(false);
    expect(ok(['my password.md'])).toBe(false);
    expect(ok(['x.md#Has Spaces'])).toBe(false);
    expect(ok(['notes.txt'])).toBe(false);
  });
});

describe('AskDraftOutcomeSchema', () => {
  const draftId = 'A'.repeat(32);

  it('validates over the ONE shared api-core catalog (drift guard)', () => {
    expect(AskDraftOutcomeSchema.shape.feature.options).toEqual([...AI_DRAFT_FEATURES]);
    expect(AskDraftOutcomeSchema.shape.outcome.options).toEqual([...AI_DRAFT_OUTCOMES]);
  });

  it('requires a well-formed draftId', () => {
    expect(AskDraftOutcomeSchema.safeParse({ feature: 'agent', outcome: 'accepted', draftId }).success).toBe(true);
    expect(AskDraftOutcomeSchema.safeParse({ feature: 'agent', outcome: 'accepted' }).success).toBe(false);
    expect(AskDraftOutcomeSchema.safeParse({ feature: 'agent', outcome: 'accepted', draftId: 'short' }).success).toBe(false);
  });
});
