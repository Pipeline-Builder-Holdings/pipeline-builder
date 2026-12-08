// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** The body of `scripts/reencrypt-runner-keys` (see that entry point's doc). */

import { randomUUID } from 'node:crypto';
import { auditSpoolKey, createEnvRedisAuditSpool, createLogger, errorMessage, type AuditSpool, type RemoteAuditEvent } from '@pipeline-builder/api-core';
import { runnerDeps, type RunnerDeps } from '../runners/deps.js';
import { initRunnerKeyEncryption } from '../runners/key-crypto.js';
import { reencryptRunnerKeys, type ReencryptInput, type ReencryptResult } from '../runners/key-reencrypt.js';

const logger = createLogger('reencrypt-runner-keys');

/** The service the run's audit event is attributed to (and whose replicas drain the spool). */
const AUDIT_SERVICE = 'pipeline';

/**
 * `--org <id>` / `--org=<id>` (once), validated as a 24-hex org id. Any other
 * argument is refused: a mistyped `--org` must not silently widen the run to
 * every org.
 */
export function parseReencryptArgs(argv: readonly string[]): ReencryptInput {
  let orgId: string | undefined;
  let seen = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    let raw: string | undefined;
    if (arg === '--org') raw = argv[++i];
    else if (arg.startsWith('--org=')) raw = arg.slice('--org='.length);
    else throw new Error(`Unknown argument "${arg}" (usage: [--org <orgId>])`);
    if (seen) throw new Error('--org may be given once');
    seen = true;
    if (!raw || !/^[0-9a-f]{24}$/i.test(raw)) throw new Error('--org needs a 24-character hex organization id');
    orgId = raw.toLowerCase();
  }
  return orgId ? { orgId } : {};
}

/** The durable audit spool the CLI writes to. */
export type CliAuditSpool = Pick<AuditSpool, 'enqueue'> & { close(): Promise<void> };

/** What the run calls out to (the real ones by default; fakes in tests). */
export interface ReencryptCliIo {
  init: () => Promise<boolean>;
  deps: () => RunnerDeps;
  reencrypt: (deps: RunnerDeps, input: ReencryptInput) => Promise<ReencryptResult>;
  /** The env-Redis audit spool, or null when none is configured. */
  auditSpool: () => CliAuditSpool | null;
}

const realIo: ReencryptCliIo = {
  init: () => initRunnerKeyEncryption(),
  deps: runnerDeps,
  reencrypt: (deps, input) => reencryptRunnerKeys(deps, input),
  auditSpool: () => createEnvRedisAuditSpool({ key: auditSpoolKey(AUDIT_SERVICE) }),
};

/**
 * Run the re-encryption; answers the process exit code. Never throws.
 *
 * This process is not the service: no audit client is bound (`recordAudit`
 * would throw), and a fire-and-forget delivery would die with the
 * `process.exit` that follows. So the run's audit event is written to the
 * service's DURABLE audit spool — awaited before answering — which the running
 * pipeline replicas drain to platform. With no spool configured it is logged.
 */
export async function runReencryptCli(argv: readonly string[], io: ReencryptCliIo = realIo): Promise<number> {
  let args: ReencryptInput;
  try {
    args = parseReencryptArgs(argv);
  } catch (err) {
    logger.error('Runner signing-key re-encryption not started', { error: errorMessage(err) });
    return 1;
  }
  let spool: CliAuditSpool | null = null;
  const pending: Array<Promise<void>> = [];
  try {
    if (!(await io.init())) return 1;
    spool = io.auditSpool();
    const sink = spool;
    const audit = (event: RemoteAuditEvent): void => {
      if (!sink) {
        logger.error('No audit spool configured (Redis): the re-encryption audit event is logged only', { event });
        return;
      }
      pending.push(sink.enqueue({
        serviceName: AUDIT_SERVICE,
        event: { ...event, occurredAt: event.occurredAt ?? new Date().toISOString(), idempotencyKey: event.idempotencyKey ?? randomUUID() },
      }));
    };
    const result = await io.reencrypt({ ...io.deps(), audit }, args);
    logger.info('Runner signing-key re-encryption summary', { scanned: result.scanned, reencrypted: result.reencrypted, failures: result.failures.length });
    for (const f of result.failures) logger.error('Runner signing key not re-encrypted — keep the previous key configured', f);
    return result.failures.length === 0 ? 0 : 1;
  } catch (err) {
    logger.error('Runner signing-key re-encryption aborted', { error: errorMessage(err) });
    return 1;
  } finally {
    await Promise.allSettled(pending);
    await spool?.close();
  }
}
