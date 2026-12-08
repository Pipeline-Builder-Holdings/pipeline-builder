// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The service config: env vars are read, defaulted when unset or garbage, and
 * clamped / rejected where a bad value would ship silently.
 */

import { jest, afterEach, describe, it, expect } from '@jest/globals';

const saved = { ...process.env };

afterEach(() => {
  process.env = { ...saved };
});

async function loadTunables(env: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  jest.resetModules();
  return (await import('../src/config/tunables.js')).tunables;
}

async function loadConfig(env: Record<string, string | undefined>) {
  process.env.IMAGE_REGISTRY_HOST = 'registry';
  process.env.REGISTRY_TOKEN_PRIVATE_KEY = 'key';
  process.env.REGISTRY_TOKEN_CERTIFICATE = 'cert';
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  jest.resetModules();
  (await import('@pipeline-builder/api-core')).resetEnvProblems();
  return (await import('../src/config/index.js')).config;
}

const NEW_VARS = [
  'REGISTRY_PUBLICATION_LOCK_TTL_MS',
  'REGISTRY_PARENT_PUBLIC_CACHE_TTL_MS',
  'REGISTRY_PARENT_PUBLIC_FAILURE_TTL_MS',
  'REGISTRY_PARENT_PUBLIC_CACHE_MAX_ENTRIES',
  'REGISTRY_STORAGE_SNAPSHOT_MERGE_ATTEMPTS',
];

describe('tunables', () => {
  it('defaults every value when unset', async () => {
    const t = await loadTunables(Object.fromEntries(NEW_VARS.map((k) => [k, undefined])));
    expect(t.publicationLockTtlMs).toBe(60_000);
    expect(t.parentPublicPlugins).toEqual({ cacheTtlMs: 60_000, failureTtlMs: 10_000, maxEntries: 1000 });
    expect(t.storageSnapshot.mergeAttempts).toBe(5);
  });

  it('reads each value from its env var', async () => {
    const t = await loadTunables({
      REGISTRY_PUBLICATION_LOCK_TTL_MS: '30000',
      REGISTRY_PARENT_PUBLIC_CACHE_TTL_MS: '5000',
      REGISTRY_PARENT_PUBLIC_FAILURE_TTL_MS: '2000',
      REGISTRY_PARENT_PUBLIC_CACHE_MAX_ENTRIES: '50',
      REGISTRY_STORAGE_SNAPSHOT_MERGE_ATTEMPTS: '9',
    });
    expect(t.publicationLockTtlMs).toBe(30_000);
    expect(t.parentPublicPlugins).toEqual({ cacheTtlMs: 5000, failureTtlMs: 2000, maxEntries: 50 });
    expect(t.storageSnapshot.mergeAttempts).toBe(9);
  });

  it('ignores garbage and clamps out-of-range values', async () => {
    const t = await loadTunables({
      REGISTRY_PUBLICATION_LOCK_TTL_MS: '10', // below the 1s floor
      REGISTRY_PARENT_PUBLIC_CACHE_TTL_MS: '1m', // not an integer → default
      REGISTRY_PARENT_PUBLIC_FAILURE_TTL_MS: '-5',
      REGISTRY_PARENT_PUBLIC_CACHE_MAX_ENTRIES: '0',
      REGISTRY_STORAGE_SNAPSHOT_MERGE_ATTEMPTS: '1000',
    });
    expect(t.publicationLockTtlMs).toBe(1000);
    expect(t.parentPublicPlugins).toEqual({ cacheTtlMs: 60_000, failureTtlMs: 1, maxEntries: 1 });
    expect(t.storageSnapshot.mergeAttempts).toBe(50);
  });
});

/** The tunables lifted out of hard-coded literals: env var → [path, default, a set value, what it reads back]. */
const LIFTED: Array<[string, (t: Awaited<ReturnType<typeof loadTunables>>) => unknown, number, string, number]> = [
  ['REGISTRY_CLIENT_CACHE_MAX_ENTRIES', (t) => t.registryHttp.clientCacheMaxEntries, 500, '50', 50],
  ['REGISTRY_CLIENT_CACHE_TTL_MS', (t) => t.registryHttp.clientCacheTtlMs, 60_000, '5000', 5000],
  ['REGISTRY_CATALOG_PAGE_SIZE', (t) => t.registryHttp.catalogPageSize, 100, '5000', 1000],
  ['REGISTRY_MAX_JSON_BLOB_BYTES', (t) => t.registryHttp.maxJsonBlobBytes, 1024 * 1024, '2048', 2048],
  ['REGISTRY_INTERNAL_JSON_LIMIT_BYTES', (t) => t.internalJsonLimitBytes, 16 * 1024, '32768', 32_768],
  ['REGISTRY_TOKEN_MAX_SCOPES', (t) => t.tokenMaxScopesPerRequest, 32, '1000', 256],
  ['REGISTRY_QUARANTINE_CREDENTIAL_MAX_TTL_SECONDS', (t) => t.quarantineCredentialMaxTtlSeconds, 3 * 3600, '7200', 7200],
  ['REGISTRY_STORAGE_CACHE_MAX_ENTRIES', (t) => t.storage.cacheMaxEntries, 1000, '10', 10],
  ['PUBLIC_VERIFY_CACHE_MAX_ENTRIES', (t) => t.publicVerifyCacheMaxEntries, 5000, '20', 20],
  ['REGISTRY_GC_AUDIT_DIGEST_CAP', (t) => t.gc.auditDigestCap, 100, '25', 25],
  ['REGISTRY_QUARANTINE_GC_STARTUP_DELAY_MS', (t) => t.quarantineGc.startupDelayMs, 300_000, '0', 0],
  ['REGISTRY_QUARANTINE_GC_LOCK_TTL_MS', (t) => t.quarantineGc.lockTtlMs, 120_000, '90000', 90_000],
  ['REGISTRY_STORAGE_SNAPSHOT_RECORD_TTL_SECONDS', (t) => t.storageSnapshot.recordTtlSeconds, 7 * 24 * 3600, '86400', 86_400],
];

describe('tunables lifted from literals', () => {
  it.each(LIFTED)('%s defaults, and reads (clamped) from the env', async (name, read, dflt, set, expected) => {
    expect(read(await loadTunables({ [name]: undefined }))).toBe(dflt);
    expect(read(await loadTunables({ [name]: set }))).toBe(expected);
  });
});

describe('plugin signing mode', () => {
  it('defaults to local', async () => {
    expect((await loadConfig({ PLUGIN_SIGNING_MODE: undefined })).pluginSigning.mode).toBe('local');
  });

  it('accepts kms with a key alias', async () => {
    const c = await loadConfig({ PLUGIN_SIGNING_MODE: 'kms', PLUGIN_SIGNING_KMS_KEY_ID: 'alias/plugin-signing' });
    expect(c.pluginSigning).toMatchObject({ mode: 'kms', kmsKeyId: 'alias/plugin-signing' });
  });

  it('matches the mode case-insensitively', async () => {
    const c = await loadConfig({ PLUGIN_SIGNING_MODE: 'KMS', PLUGIN_SIGNING_KMS_KEY_ID: 'alias/plugin-signing' });
    expect(c.pluginSigning.mode).toBe('kms');
  });

  // A typo ('aws-kms') used to fall back to `local` silently and sign with
  // whatever key file happened to be mounted; it now refuses the boot.
  it.each(['aws-kms', 'locla'])('refuses PLUGIN_SIGNING_MODE=%s at startup', async (mode) => {
    await loadConfig({ PLUGIN_SIGNING_MODE: mode });
    const core = await import('@pipeline-builder/api-core');
    expect(() => core.assertEnvValid()).toThrow(/PLUGIN_SIGNING_MODE="[^"]+" must be one of local, kms/);
  });

  it.each([
    ['unset', undefined],
    ['a key ARN', 'arn:aws:kms:us-east-1:123456789012:key/abc'],
  ])('refuses kms mode with the key id %s at startup', async (_label, id) => {
    await expect(loadConfig({ PLUGIN_SIGNING_MODE: 'kms', PLUGIN_SIGNING_KMS_KEY_ID: id })).rejects.toThrow(/PLUGIN_SIGNING_KMS_KEY_ID/);
  });
});

describe('boolean and list switches', () => {
  it('reads the registry transport and fail-open switches as booleans: plain HTTP on by default (the in-cluster registry, like every target), the rest off', async () => {
    const off = await loadConfig({ IMAGE_REGISTRY_HTTP: undefined, IMAGE_REGISTRY_INSECURE: undefined, QUOTA_STORAGE_FAIL_OPEN: undefined });
    expect(off.registry).toMatchObject({ http: true, insecure: false });
    const tls = await loadConfig({ IMAGE_REGISTRY_HTTP: 'false' });
    expect(tls.registry).toMatchObject({ http: false });
    expect(off.tunables.storageFailOpen).toBe(false);
    const on = await loadConfig({ IMAGE_REGISTRY_HTTP: 'true', IMAGE_REGISTRY_INSECURE: 'TRUE', QUOTA_STORAGE_FAIL_OPEN: 'true' });
    expect(on.registry).toMatchObject({ http: true, insecure: true });
    expect(on.tunables.storageFailOpen).toBe(true);
  });

  it('refuses the boot on a value that is not a boolean', async () => {
    const c = await loadConfig({ IMAGE_REGISTRY_INSECURE: 'sure', QUOTA_STORAGE_FAIL_OPEN: 'maybe' });
    expect(c.registry.insecure).toBe(false);
    expect(c.tunables.storageFailOpen).toBe(false);
    const core = await import('@pipeline-builder/api-core');
    expect(() => core.assertEnvValid()).toThrow(/IMAGE_REGISTRY_INSECURE="sure"[\s\S]*QUOTA_STORAGE_FAIL_OPEN="maybe"|QUOTA_STORAGE_FAIL_OPEN="maybe"[\s\S]*IMAGE_REGISTRY_INSECURE="sure"/);
  });

  it('reads REGISTRY_GC_PROTECTED_TAGS as a trimmed list', async () => {
    const t = await loadTunables({ REGISTRY_GC_PROTECTED_TAGS: ' stable, ,prod ' });
    expect(t.gc.protectedTags).toEqual(['stable', 'prod']);
    expect((await loadTunables({ REGISTRY_GC_PROTECTED_TAGS: undefined })).gc.protectedTags).toEqual([
      'latest', 'stable', 'main', 'master', 'release', 'prod', 'production', 'edge',
    ]);
  });
});

describe('readEveryRegistrySetting', () => {
  it('reads every getter, so a bad value of one read when its scheduler starts refuses the boot', async () => {
    for (const [k, v] of Object.entries({ REGISTRY_GC_ENABLED: 'perhaps', REGISTRY_GC_INTERVAL_HOURS: 'daily', REGISTRY_STORAGE_SNAPSHOT_INTERVAL_MS: '1000' })) process.env[k] = v;
    jest.resetModules();
    const { readEveryRegistrySetting } = await import('../src/config/tunables.js');
    const core = await import('@pipeline-builder/api-core');
    core.resetEnvProblems();
    readEveryRegistrySetting();
    expect([...core.envProblems().keys()]).toEqual(expect.arrayContaining(['REGISTRY_GC_ENABLED', 'REGISTRY_GC_INTERVAL_HOURS', 'REGISTRY_STORAGE_SNAPSHOT_INTERVAL_MS']));
    expect(() => core.assertEnvValid()).toThrow(/REGISTRY_GC_ENABLED="perhaps"/);
    core.resetEnvProblems();
  });
});
