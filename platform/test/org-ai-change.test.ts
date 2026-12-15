// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `publishOrgAIConfigChange`: bumps the AI-config version of the org AND each team
 * under it (teams inherit the switch and keys), and never throws.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { apiCoreMock } from './helpers/mock-api-core.js';

const mockPublish = jest.fn<(...a: unknown[]) => Promise<boolean>>();
let redis: unknown = { eval: jest.fn() };
const mockScope = jest.fn<(orgId: string) => Promise<string[]>>();

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  publishOrgAIChange: (...a: unknown[]) => mockPublish(...a),
}));
jest.unstable_mockModule('../src/utils/redis-client.js', () => ({ getRedisClient: async () => redis }));
jest.unstable_mockModule('../src/helpers/org-hierarchy.js', () => ({ expandOrgScope: (id: string) => mockScope(id) }));

const { publishOrgAIConfigChange } = await import('../src/helpers/org-ai-change.js');

beforeEach(() => {
  jest.clearAllMocks();
  redis = { eval: jest.fn() };
  mockPublish.mockResolvedValue(true);
  mockScope.mockResolvedValue(['root', 'team-a', 'team-b']);
});

describe('publishOrgAIConfigChange', () => {
  it('publishes the org and every team under it, once each', async () => {
    expect(await publishOrgAIConfigChange('root')).toBe(true);
    expect(mockPublish).toHaveBeenCalledWith(redis, ['root', 'team-a', 'team-b']);
  });

  it('is a no-op without Redis, and swallows a failure', async () => {
    redis = undefined;
    expect(await publishOrgAIConfigChange('root')).toBe(false);
    expect(mockPublish).not.toHaveBeenCalled();
    redis = { eval: jest.fn() };
    mockScope.mockRejectedValue(new Error('mongo down'));
    expect(await publishOrgAIConfigChange('root')).toBe(false);
  });
});
