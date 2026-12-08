// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The operator CLI `scripts/reencrypt-runner-keys`: argument parsing, and the
 * run's audit event. The CLI is not the service — nothing binds the process's
 * audit client — so the event must reach the durable audit spool (the running
 * service drains it) and be written before the process exits.
 */

import { jest, describe, it, expect } from '@jest/globals';
import { recordAudit, type RemoteAuditEvent } from '@pipeline-builder/api-core';
import type { RunnerDeps } from '../src/runners/deps.js';

const { parseReencryptArgs, runReencryptCli } = await import('../src/scripts/reencrypt-runner-keys-cli.js');

const ORG = 'abcdef0123456789abcdef01';
const result = { scanned: 2, reencrypted: 2, failures: [] };
const event: RemoteAuditEvent = { action: 'pipeline.runner.key.reencrypt', actorId: 'system', orgId: 'system', targetType: 'organization', targetId: '*', details: { scanned: 2 } };

/** The production deps' audit (`recordAudit`), as the CLI process has it: no service bound. */
const prodLikeDeps = () => ({ audit: (e: RemoteAuditEvent) => recordAudit(e) }) as unknown as RunnerDeps;

describe('parseReencryptArgs', () => {
  it('reads --org in both spellings, lowercased', () => {
    expect(parseReencryptArgs([])).toEqual({});
    expect(parseReencryptArgs(['--org', ORG.toUpperCase()])).toEqual({ orgId: ORG });
    expect(parseReencryptArgs([`--org=${ORG}`])).toEqual({ orgId: ORG });
  });

  it('refuses a bad org id', () => {
    expect(() => parseReencryptArgs(['--org'])).toThrow(/24-character hex/);
    expect(() => parseReencryptArgs(['--org', 'acme'])).toThrow(/24-character hex/);
  });

  it('refuses an argument it does not know, rather than widening the run to every org', () => {
    expect(() => parseReencryptArgs(['--orgs', ORG])).toThrow(/Unknown argument "--orgs"/);
    expect(() => parseReencryptArgs(['-org', ORG])).toThrow(/Unknown argument "-org"/);
    expect(() => parseReencryptArgs(['--org', ORG, '--org', ORG])).toThrow(/once/);
  });
});

describe('runReencryptCli', () => {
  it('a completed run exits 0 and its audit event goes to the durable spool, awaited before exit', async () => {
    const enqueued: unknown[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const close = jest.fn(async () => {});
    const spool = { enqueue: async (entry: unknown) => { await gate; enqueued.push(entry); }, close };
    const run = runReencryptCli([], {
      init: async () => true,
      deps: prodLikeDeps,
      reencrypt: async (deps) => { deps.audit(event); return result; },
      auditSpool: () => spool,
    });
    // Not answered while the event is still being written.
    await new Promise((r) => setImmediate(r));
    expect(close).not.toHaveBeenCalled();
    release();
    await expect(run).resolves.toBe(0);
    expect(enqueued).toEqual([{ serviceName: 'pipeline', event: expect.objectContaining({ ...event, occurredAt: expect.any(String), idempotencyKey: expect.any(String) }) }]);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('with no audit spool configured the run still completes (the event is logged, not thrown)', async () => {
    await expect(runReencryptCli([], {
      init: async () => true,
      deps: prodLikeDeps,
      reencrypt: async (deps) => { deps.audit(event); return result; },
      auditSpool: () => null,
    })).resolves.toBe(0);
  });

  it('exits 1 on a failed row, on a bad argument (nothing runs) and when encryption is not configured', async () => {
    const reencrypt = jest.fn(async () => ({ ...result, failures: [{ orgId: ORG, kid: 'k1', error: 'unreadable' }] }));
    const io = { init: async () => true, deps: prodLikeDeps, reencrypt, auditSpool: () => null };
    await expect(runReencryptCli([], io)).resolves.toBe(1);
    reencrypt.mockClear();
    await expect(runReencryptCli(['--orgs', ORG], io)).resolves.toBe(1);
    expect(reencrypt).not.toHaveBeenCalled();
    await expect(runReencryptCli([], { ...io, init: async () => false })).resolves.toBe(1);
    expect(reencrypt).not.toHaveBeenCalled();
  });
});
