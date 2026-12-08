// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Operator tool — re-encrypt the runner signing keys
 * (`pipeline_runner_signing_keys.private_key_enc`) under the current secret
 * encryption, after a `SECRET_ENCRYPTION_KEY` / KMS master rotation (run while
 * both keys are configured) or a per-org KMS config change (`--org <orgId>`).
 * The same job platform's rotation flow calls over
 * `POST /pipelines/internal/runner-signing-keys/reencrypt`.
 *
 * Run it INSIDE a pipeline container so it inherits the service's env:
 *
 *   docker compose exec pipeline node scripts/reencrypt-runner-keys.js [--org <orgId>]
 *   kubectl exec -n pipeline-builder deploy/pipeline -- node scripts/reencrypt-runner-keys.js
 *
 * (The image copies `lib/` to `/app`, so `lib/scripts/…` in the repo is
 * `scripts/…` in the container.) `--org` re-wraps one org's keys; reads try the
 * org's current provider, then the shared one (the org's previous per-org KMS
 * config is not known here — use platform's rotation flow for a CMK change).
 * Any other argument is refused. Safe to re-run: each run re-wraps every
 * non-retired key under the current provider. Exits 0 when no key failed; 1
 * (listing each failure by org and kid) otherwise, or on a bad argument.
 *
 * The run's audit event goes to the pipeline service's durable audit spool
 * (Redis), which the running replicas deliver to platform.
 */

import { runReencryptCli } from './reencrypt-runner-keys-cli.js';

process.exit(await runReencryptCli(process.argv.slice(2)));
