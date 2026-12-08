// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The anonymous door's refusal counter (`ecosystem_submission_refused_total`):
 * labelled by the bucket that RAN OUT (closed set), and counting every
 * fail-closed outage — the replay store's as well as the cap store's.
 */

import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { stubModule } from '@pipeline-builder/api-core/testing';

const incCounter = jest.fn();
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', { incCounter }));

const guards = await import('../src/services/ecosystem/submission-guards.js');

const reasons = () => incCounter.mock.calls.filter((c) => c[0] === 'ecosystem_submission_refused_total').map((c) => (c[1] as { reason: string }).reason);

beforeEach(() => {
  incCounter.mockClear();
});

describe('daily-cap refusals', () => {
  it('name the bucket that ran out — the submitter email, the submit IP or the inspect IP', async () => {
    const counts = new Map<string, number>();
    const full = new Set<string>();
    guards.setDailyCapStoreForTests({ incr: async (key) => { const n = full.has(key) ? 99 : (counts.get(key) ?? 0) + 1; counts.set(key, n); return n; } });

    full.add('submit:ip:h');
    await expect(guards.consumeDailyCaps(['submit:email:e', 'submit:ip:h'], 3, 'submissions')).rejects.toMatchObject({ code: 'SUBMISSION_LIMIT' });
    full.clear();
    full.add('submit:email:e2');
    await expect(guards.consumeDailyCaps(['submit:email:e2', 'submit:ip:h2'], 3, 'submissions')).rejects.toMatchObject({ code: 'SUBMISSION_LIMIT' });
    full.add('inspect:ip:h3');
    await expect(guards.consumeDailyCaps(['inspect:ip:h3'], 3, 'inspections')).rejects.toMatchObject({ code: 'SUBMISSION_LIMIT' });

    expect(reasons()).toEqual(['submit_ip_cap', 'submit_email_cap', 'inspect_ip_cap']);
    guards.setDailyCapStoreForTests();
  });
});

describe('the proof-of-work replay store', () => {
  it('counts its outage like the cap store\'s (fail closed AND visible)', async () => {
    process.env.SUBMISSION_POW_SECRET = 'pow-secret-for-tests';
    process.env.SUBMISSION_POW_DIFFICULTY = '1';
    const { solveProofOfWork } = await import('@pipeline-builder/api-core');
    const c = guards.issueChallenge();
    guards.setPowReplayStoreForTests({ claim: async () => { throw new Error('redis down'); } });
    await expect(guards.consumeProofOfWork({ challenge: c.challenge, nonce: solveProofOfWork(c.challenge, c.difficulty) }))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(reasons()).toEqual(['replay_store_unavailable']);
    guards.setPowReplayStoreForTests();
  });
});
