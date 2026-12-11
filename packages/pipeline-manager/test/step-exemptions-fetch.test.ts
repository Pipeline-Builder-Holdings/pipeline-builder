// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Synth's read of a pipeline's active scan-step exemptions. It FAILS CLOSED:
 * any error or odd answer means no exemptions, so every security step blocks —
 * the synth is never stopped by it and never more permissive because of it.
 */

import { describe, it, expect, jest } from '@jest/globals';

const { fetchActiveStepExemptions } = await import('../src/utils/pipeline-config.js');

const future = new Date(Date.now() + 86_400_000).toISOString();
const past = new Date(Date.now() - 60_000).toISOString();
const ex = (stepKey: string, expiresAt = future) => ({
  id: 'e', stepKey, plugin: 'npm-audit', pluginName: 'npm-audit', pluginVersion: '1.0.0', pluginDigest: null, expiresAt, requestedBy: 'a', approvedBy: 'b', approval: 'two_person',
});

function client(get: (url: string) => Promise<unknown>) {
  return { get: jest.fn(get), post: jest.fn(), getConfig: () => ({ api: { pipelineUrl: 'https://pb/api/pipelines' } }) } as any;
}

describe('fetchActiveStepExemptions', () => {
  it('reads ?active=true for the pipeline and keeps well-formed, unexpired entries', async () => {
    const noIdentity = { ...ex('Security/legacy'), pluginName: undefined };
    const c = client(async () => ({ success: true, data: { exemptions: [ex('Security/npm-audit'), ex('Security/old', past), noIdentity, { stepKey: 1 }, null] } }));
    await expect(fetchActiveStepExemptions(c, 'p 1')).resolves.toEqual([ex('Security/npm-audit')]);
    expect(c.get).toHaveBeenCalledWith('https://pb/api/pipelines/p%201/step-exemptions?active=true');
  });

  it.each([
    ['the platform is unreachable', async () => { throw new Error('ECONNREFUSED'); }],
    ['an older platform answers 404', async () => { throw Object.assign(new Error('404'), { status: 404 }); }],
    ['a malformed body', async () => ({ data: { exemptions: 'nope' } })],
    ['no body', async () => undefined],
  ])('returns none when %s', async (_label, get) => {
    await expect(fetchActiveStepExemptions(client(get as never), 'p1')).resolves.toEqual([]);
  });
});
