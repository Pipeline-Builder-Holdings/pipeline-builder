// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The operator CLI `scripts/reencrypt-secrets` (step 3 of a SECRET_ENCRYPTION_KEY
 * rotation): it takes no arguments and refuses any before touching anything,
 * runs the Mongo pass then the pipeline and plugin passes, and writes ONE audit
 * event for the run — awaited before it answers the exit code, because a
 * fire-and-forget write would die with the `process.exit` that follows.
 */

import { jest, describe, it, expect } from '@jest/globals';
import { SYSTEM_ACTOR_ID, SYSTEM_ORG_ID } from '@pipeline-builder/api-core';
import type { ReencryptSecretsCliIo } from '../src/scripts/reencrypt-secrets-cli.js';

const { parseReencryptSecretsArgs, runReencryptSecretsCli } = await import('../src/scripts/reencrypt-secrets-cli.js');

const mongo = { orgsScanned: 2, aiKeysReencrypted: 1, idpSecretsReencrypted: 1, totpSecretsReencrypted: 0, samlSpKeysReencrypted: 0, failures: [] };
const runnerOk = { ok: true as const, counts: { scanned: 1, reencrypted: 1, failures: [] } };
const pluginOk = { ok: true as const, counts: { scanned: 3, reencrypted: 3, failures: [] } };

function io(overrides: Partial<ReencryptSecretsCliIo> = {}) {
  const calls: string[] = [];
  const audited: Array<Record<string, unknown>> = [];
  const base: ReencryptSecretsCliIo = {
    connect: jest.fn(async () => { calls.push('connect'); return { mode: 'env' as const, perOrg: false }; }),
    reencryptMongo: jest.fn(async () => { calls.push('mongo'); return mongo; }) as never,
    reencryptRunnerKeys: jest.fn(async () => { calls.push('runner'); return runnerOk; }) as never,
    reencryptPluginSecrets: jest.fn(async () => { calls.push('plugin'); return pluginOk; }) as never,
    audit: jest.fn(async (e: Record<string, unknown>) => { audited.push(e); }) as never,
    disconnect: jest.fn(async () => { calls.push('disconnect'); }),
  };
  return { io: { ...base, ...overrides }, calls, audited };
}

describe('parseReencryptSecretsArgs', () => {
  it('accepts no arguments and refuses any other', () => {
    expect(() => parseReencryptSecretsArgs([])).not.toThrow();
    expect(() => parseReencryptSecretsArgs(['--org', 'abc'])).toThrow(/Unknown argument "--org"/);
    expect(() => parseReencryptSecretsArgs(['--dry-run'])).toThrow(/Unknown argument "--dry-run"/);
  });
});

describe('runReencryptSecretsCli', () => {
  it('a bad argument exits 1 before anything runs (no connect, no pass, no audit)', async () => {
    const t = io();
    await expect(runReencryptSecretsCli(['--dry-run'], t.io)).resolves.toBe(1);
    expect(t.calls).toEqual([]);
    expect(t.audited).toEqual([]);
  });

  it('a clean run covers Mongo, pipeline and plugin, audits once (awaited) and exits 0', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const t = io({ audit: jest.fn(async () => { await gate; }) as never });
    const run = runReencryptSecretsCli([], t.io);
    await new Promise((r) => setImmediate(r));
    // Not answered while the audit event is still being written.
    expect(t.calls).not.toContain('disconnect');
    release();
    await expect(run).resolves.toBe(0);
    expect(t.calls).toEqual(['connect', 'mongo', 'runner', 'plugin', 'disconnect']);
    expect(t.io.audit).toHaveBeenCalledTimes(1);
    expect(t.io.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'admin.secrets.reencrypt',
      actorId: SYSTEM_ACTOR_ID,
      orgId: SYSTEM_ORG_ID,
      targetType: 'platform',
      targetId: '*',
      outcome: 'success',
      idempotencyKey: expect.any(String),
      details: expect.objectContaining({
        mongo: expect.objectContaining({ orgsScanned: 2, failed: 0 }),
        runnerKeys: { scanned: 1, reencrypted: 1, failed: 0 },
        pluginSecrets: { scanned: 3, reencrypted: 3, failed: 0 },
      }),
    }));
  });

  it('a plugin value left unreadable fails the run (exit 1) and the audit outcome', async () => {
    const t = io({
      reencryptPluginSecrets: jest.fn(async () => ({ ok: false, error: 'left 1 value(s) unreadable', counts: { scanned: 1, reencrypted: 0, failures: [{ table: 'plugin_submissions', rowId: 'r', column: 'email_enc', error: 'decrypt failed' }] } })) as never,
    });
    await expect(runReencryptSecretsCli([], t.io)).resolves.toBe(1);
    expect(t.audited[0]).toMatchObject({ outcome: 'failure', details: { pluginSecrets: { scanned: 1, reencrypted: 0, failed: 1, error: 'left 1 value(s) unreadable' } } });
  });

  it('an aborted run (Mongo unreachable) is still audited as a failure and exits 1', async () => {
    const t = io({ connect: jest.fn(async () => { throw new Error('ECONNREFUSED'); }) as never });
    await expect(runReencryptSecretsCli([], t.io)).resolves.toBe(1);
    expect(t.audited).toHaveLength(1);
    expect(t.audited[0]).toMatchObject({ outcome: 'failure', details: { error: 'ECONNREFUSED' } });
    expect(t.calls).toEqual(['disconnect']);
  });

  it('a failed audit write fails the run (exit 1) even when every pass was clean', async () => {
    const t = io({ audit: jest.fn(async () => { throw new Error('redis down'); }) as never });
    await expect(runReencryptSecretsCli([], t.io)).resolves.toBe(1);
  });
});
