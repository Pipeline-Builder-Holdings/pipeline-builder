// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Ask request bounds that size one aiCalls unit: the client-held history is
 * resent as model input on every turn, so its TOTAL is capped, not just each
 * message.
 */

import { describe, it, expect } from '@jest/globals';
import { AI_DRAFT_FEATURES, AI_DRAFT_OUTCOMES } from '@pipeline-builder/api-core';
import { AskBodySchema, AskDraftOutcomeSchema, AskFeedbackSchema, MAX_HISTORY_CHARS } from '../src/request-schema.js';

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

describe('AskBodySchema model selection', () => {
  it('carries no repository read choice: repoRead, connectionArn, runnerId and region are dropped, repoToken kept', () => {
    const arn = 'arn:aws:codeconnections:us-east-1:123456789012:connection/abc';
    const parsed = AskBodySchema.safeParse({ query: 'q', repoToken: 't', repoRead: 'connection', connectionArn: arn, runnerId: '6b0f874f-e396-4e21-a540-4f2529000000', region: 'us-east-1' });
    expect(parsed.success).toBe(true);
    expect(parsed.data).toEqual({ query: 'q', repoToken: 't' });
  });

  it('bounds provider, model and apiKey so an oversized value is a 400, not a provider call', () => {
    expect(AskBodySchema.safeParse({ query: 'q', provider: 'anthropic', model: 'claude-sonnet-5-5', apiKey: 'k'.repeat(200) }).success).toBe(true);
    expect(AskBodySchema.safeParse({ query: 'q', provider: 'p'.repeat(65) }).success).toBe(false);
    expect(AskBodySchema.safeParse({ query: 'q', model: 'm'.repeat(257) }).success).toBe(false);
    expect(AskBodySchema.safeParse({ query: 'q', apiKey: 'k'.repeat(1001) }).success).toBe(false);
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

describe('AskBodySchema providerRegion (BYOK Amazon Bedrock)', () => {
  const key = `ABSK${'Q'.repeat(32)}`;

  it('requires providerRegion with an Amazon Bedrock key, and accepts it', () => {
    expect(AskBodySchema.safeParse({ query: 'q', provider: 'amazon-bedrock', apiKey: key }).success).toBe(false);
    const ok = AskBodySchema.safeParse({ query: 'q', provider: 'amazon-bedrock', apiKey: key, providerRegion: 'eu-west-1' });
    expect(ok.success).toBe(true);
    expect(ok.data?.providerRegion).toBe('eu-west-1');
  });

  it('refuses providerRegion without an apiKey (the org\'s saved key keeps its saved region)', () => {
    expect(AskBodySchema.safeParse({ query: 'q', provider: 'amazon-bedrock', providerRegion: 'us-east-1' }).success).toBe(false);
  });

  it('refuses a blank apiKey rather than silently using the org\'s saved key', () => {
    expect(AskBodySchema.safeParse({ query: 'q', provider: 'openai', apiKey: '' }).success).toBe(false);
    expect(AskBodySchema.safeParse({ query: 'q', provider: 'openai', apiKey: '  ' }).success).toBe(false);
  });

  it('refuses providerRegion for any other provider, and a short-term Bedrock key', () => {
    expect(AskBodySchema.safeParse({ query: 'q', provider: 'anthropic', apiKey: 'k'.repeat(24), providerRegion: 'us-east-1' }).success).toBe(false);
    expect(AskBodySchema.safeParse({ query: 'q', provider: 'amazon-bedrock', apiKey: `bedrock-api-key-${'x'.repeat(24)}`, providerRegion: 'us-east-1' }).success).toBe(false);
  });

});
