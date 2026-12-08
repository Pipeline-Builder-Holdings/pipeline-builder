// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Operator tool — re-encrypt every stored secret under the current
 * `SECRET_ENCRYPTION_KEY`.
 *
 * Step 3 of the master-key rotation runbook (docs/runbooks/secret-rotation.md).
 * Run it while BOTH keys are configured (`SECRET_ENCRYPTION_KEY` = new,
 * `SECRET_ENCRYPTION_KEY_PREVIOUS` = outgoing): every read falls back to the
 * previous key when a row is still wrapped under it, every write uses the new
 * one. Once this reports `failures: 0`, the previous key can be removed from the
 * deployment.
 *
 * Run it INSIDE a platform container so it inherits the same env (key material,
 * Mongo URI, per-org KMS flag) the service runs with:
 *
 *   docker compose exec platform node scripts/reencrypt-secrets.js
 *   kubectl exec -n pipeline-builder deploy/platform -- node scripts/reencrypt-secrets.js
 *
 * After the Mongo pass it asks the pipeline service to re-wrap the runner
 * signing keys it holds in Postgres (`PIPELINE_INTERNAL.reencryptRunnerSigningKeys`),
 * then the plugin service to re-wrap the secrets it holds there
 * (`PLUGIN_INTERNAL.reencryptSecrets`: notification webhook secrets and
 * emails, submission emails). Both services' containers must carry the same
 * key pair.
 *
 * It takes no arguments and refuses any (exit 1 before anything runs). The run
 * is recorded as one `admin.secrets.reencrypt` audit event, written before the
 * process exits (to the audit chain, or platform's local audit spool when Mongo
 * is unreachable).
 *
 * Exits 0 only when every row was rewritten and the audit event written; exits
 * 1 (printing each failure) if any row could not be decrypted, or the
 * runner-key or plugin re-encrypt failed or left a value unreadable, since that
 * row needs its secret re-entered and the previous key must NOT be dropped yet.
 */

import { runReencryptSecretsCli } from './reencrypt-secrets-cli.js';

process.exit(await runReencryptSecretsCli(process.argv.slice(2)));
