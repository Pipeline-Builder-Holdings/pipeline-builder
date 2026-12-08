// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** The body of `scripts/reencrypt-secrets` (see that entry point's doc). */

import { randomUUID } from 'node:crypto';
import { createLogger, errorMessage, SYSTEM_ACTOR_ID, SYSTEM_ORG_ID } from '@pipeline-builder/api-core';
import type { AuditCreateInput } from '../services/audit-service.js';
import type { PluginSecretReencryptResult } from '../services/plugin-secret-reencrypt.js';
import type { RunnerKeyReencryptResult } from '../services/runner-key-reencrypt.js';
import type { ReencryptAllSummary } from '../services/secret-reencrypt.js';

const logger = createLogger('reencrypt-secrets');

/**
 * The script takes no arguments; any is refused, so a flag an operator expects
 * to narrow or dry-run the pass (`--org`, `--dry-run`) never silently runs the
 * full rewrite instead.
 */
export function parseReencryptSecretsArgs(argv: readonly string[]): void {
  if (argv.length > 0) throw new Error(`Unknown argument "${argv[0]}" (usage: no arguments)`);
}

/** What the run calls out to (the real ones by default; fakes in tests). */
export interface ReencryptSecretsCliIo {
  /** Connect to Mongo and install the service's encryption provider. */
  connect: () => Promise<{ mode: 'env' | 'kms'; perOrg: boolean }>;
  reencryptMongo: () => Promise<ReencryptAllSummary>;
  reencryptRunnerKeys: () => Promise<RunnerKeyReencryptResult>;
  reencryptPluginSecrets: () => Promise<PluginSecretReencryptResult>;
  /** Write the run's audit event durably (chain, else the local spool); awaited. */
  audit: (event: AuditCreateInput) => Promise<void>;
  disconnect: () => Promise<void>;
}

// Imported on use, so loading this module (tests) pulls in no service wiring.
const realIo: ReencryptSecretsCliIo = {
  connect: async () => {
    const [{ default: mongoose }, { config }, { bootstrapPerOrgKmsProvider }] = await Promise.all([
      import('mongoose'), import('../config/index.js'), import('../services/per-org-kms-bootstrap.js'),
    ]);
    await mongoose.connect(config.mongodb.uri, { serverSelectionTimeoutMS: config.mongodb.serverSelectionTimeoutMs });
    // Same provider the service installs — per-org KMS orgs must be re-wrapped
    // under their own CMK, not the shared master.
    return bootstrapPerOrgKmsProvider();
  },
  reencryptMongo: async () => (await import('../services/secret-reencrypt.js')).reencryptAllStoredSecrets(),
  reencryptRunnerKeys: async () => (await import('../services/runner-key-reencrypt.js')).reencryptRunnerSigningKeys(),
  reencryptPluginSecrets: async () => (await import('../services/plugin-secret-reencrypt.js')).reencryptPluginSecrets(),
  audit: async (event) => (await import('../helpers/audit.js')).recordAuditEventDurably(event),
  disconnect: async () => { await (await import('mongoose')).default.disconnect(); },
};

/** A remote pass's audit summary: counts and the error, never a value. */
function remoteDetails(r: RunnerKeyReencryptResult | PluginSecretReencryptResult | undefined): Record<string, unknown> | undefined {
  if (!r) return undefined;
  const counts = r.counts;
  return {
    scanned: counts?.scanned ?? null,
    reencrypted: counts?.reencrypted ?? null,
    failed: counts?.failures.length ?? null,
    ...(r.ok ? {} : { error: r.error }),
  };
}

/**
 * Run the re-encryption; answers the process exit code. Never throws.
 *
 * The run's `admin.secrets.reencrypt` event is written once, whatever happened
 * after the arguments were accepted (an aborted run included), and AWAITED
 * before answering: appended to the chain, or written to platform's local audit
 * spool (which the running replicas drain) when Mongo is unreachable. A run
 * whose audit could not be written at all exits 1.
 */
export async function runReencryptSecretsCli(argv: readonly string[], io: ReencryptSecretsCliIo = realIo): Promise<number> {
  try {
    parseReencryptSecretsArgs(argv);
  } catch (err) {
    logger.error('Secret re-encryption not started', { error: errorMessage(err) });
    return 1;
  }

  let mongo: ReencryptAllSummary | undefined;
  let runnerKeys: RunnerKeyReencryptResult | undefined;
  let pluginSecrets: PluginSecretReencryptResult | undefined;
  let aborted: string | undefined;
  try {
    const { mode, perOrg } = await io.connect();
    logger.info('Starting re-encryption', {
      baseMode: mode,
      perOrgKms: perOrg,
      // Either rotation shape counts as "a previous key is configured": a
      // KMS-wrapped outgoing master, or the plaintext one left behind by an
      // env -> KMS migration.
      previousKeyConfigured: !!(process.env.SECRET_ENCRYPTION_KMS_CIPHERTEXT_PREVIOUS || process.env.SECRET_ENCRYPTION_KEY_PREVIOUS),
    });

    mongo = await io.reencryptMongo();
    logger.info('Re-encryption summary', {
      orgsScanned: mongo.orgsScanned,
      aiKeysReencrypted: mongo.aiKeysReencrypted,
      idpSecretsReencrypted: mongo.idpSecretsReencrypted,
      totpSecretsReencrypted: mongo.totpSecretsReencrypted,
      samlSpKeysReencrypted: mongo.samlSpKeysReencrypted,
      failures: mongo.failures.length,
    });
    for (const failure of mongo.failures) {
      logger.error('Unreadable secret — re-enter this value before dropping the previous key', failure);
    }

    runnerKeys = await io.reencryptRunnerKeys();
    if (runnerKeys.ok) {
      logger.info('Runner signing key re-encryption summary', { scanned: runnerKeys.counts.scanned, reencrypted: runnerKeys.counts.reencrypted });
    } else {
      logger.error('Runner signing key re-encryption failed — rerun before dropping the previous key', {
        error: runnerKeys.error,
        failures: runnerKeys.counts?.failures.length ?? null,
      });
      for (const failure of runnerKeys.counts?.failures ?? []) logger.error('Unreadable runner signing key', failure);
    }

    pluginSecrets = await io.reencryptPluginSecrets();
    if (pluginSecrets.ok) {
      logger.info('Plugin secret re-encryption summary', { scanned: pluginSecrets.counts.scanned, reencrypted: pluginSecrets.counts.reencrypted });
    } else {
      logger.error('Plugin secret re-encryption failed — rerun before dropping the previous key', {
        error: pluginSecrets.error,
        failures: pluginSecrets.counts?.failures.length ?? null,
      });
      for (const failure of pluginSecrets.counts?.failures ?? []) logger.error('Unreadable plugin secret', failure);
    }
  } catch (err) {
    aborted = errorMessage(err);
    logger.error('Re-encryption aborted', { error: aborted });
  }

  const ok = !aborted && !!mongo && mongo.failures.length === 0 && !!runnerKeys?.ok && !!pluginSecrets?.ok;
  let audited = true;
  try {
    await io.audit({
      action: 'admin.secrets.reencrypt',
      actorId: SYSTEM_ACTOR_ID,
      orgId: SYSTEM_ORG_ID,
      targetType: 'platform',
      targetId: '*',
      outcome: ok ? 'success' : 'failure',
      idempotencyKey: randomUUID(),
      details: {
        ...(aborted ? { error: aborted } : {}),
        ...(mongo ? {
          mongo: {
            orgsScanned: mongo.orgsScanned,
            aiKeysReencrypted: mongo.aiKeysReencrypted,
            idpSecretsReencrypted: mongo.idpSecretsReencrypted,
            totpSecretsReencrypted: mongo.totpSecretsReencrypted,
            samlSpKeysReencrypted: mongo.samlSpKeysReencrypted,
            failed: mongo.failures.length,
          },
        } : {}),
        ...(runnerKeys ? { runnerKeys: remoteDetails(runnerKeys) } : {}),
        ...(pluginSecrets ? { pluginSecrets: remoteDetails(pluginSecrets) } : {}),
      },
    });
  } catch (err) {
    audited = false;
    logger.error('The re-encryption audit event could not be written (chain or spool)', { error: errorMessage(err) });
  } finally {
    await io.disconnect().catch(() => undefined);
  }
  return ok && audited ? 0 : 1;
}
