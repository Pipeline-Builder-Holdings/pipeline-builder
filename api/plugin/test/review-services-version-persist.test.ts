// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * services/version-persist.ts: the `plugin.scan.skipped` audit of a version
 * persisted UNSCANNED names an actor even when the build ran without a user
 * (an empty `userId` is the system, as everywhere else in the service).
 */

import { jest, describe, it, expect } from '@jest/globals';
import { stubModule, type AnyFn } from '@pipeline-builder/api-core/testing';

const { SYSTEM_ACTOR_ID } = await import('@pipeline-builder/api-core');
const mockAudit = jest.fn();
jest.unstable_mockModule('@pipeline-builder/api-core', () => stubModule('@pipeline-builder/api-core', { SYSTEM_ACTOR_ID, recordAudit: mockAudit }));
jest.unstable_mockModule('../src/helpers/plugin-name-lock.js', () => ({ assertPluginNameUnlocked: jest.fn(async () => undefined) }));
jest.unstable_mockModule('../src/services/plugin-service.js', () => ({
  pluginService: { deployVersion: jest.fn<AnyFn>(async (row: any) => ({ id: 'p-1', name: row.name, version: row.version })) },
}));
jest.unstable_mockModule('../src/services/plugin-sources.js', () => ({ keepVersionSource: jest.fn(async () => null) }));
jest.unstable_mockModule('../src/services/kept-setup-images.js', () => ({ supersedeKeptSetupImages: jest.fn(async () => undefined) }));
jest.unstable_mockModule('../src/helpers/plugin-helpers.js', () => ({ toPluginInsert: (r: unknown) => r }));

const { persistVersion } = await import('../src/services/version-persist.js');

describe('persistVersion — unscanned audit', () => {
  it('records the system actor when the build has no user', async () => {
    await persistVersion({
      orgId: 'org-1',
      userId: '',
      access: { isSystemAdmin: false, canPublish: false },
      pluginRecord: { name: 'lint', version: '1.0.0', buildType: 'prebuilt' } as any,
      image: { imageDigest: `sha256:${'a'.repeat(64)}`, imageSource: 'build' as any },
      facts: null,
      summary: null,
      skippedScan: true,
      emit: jest.fn(),
    });
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'plugin.scan.skipped', actorId: SYSTEM_ACTOR_ID }));
  });
});
