// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * provision never writes a docker/minikube `.env`: the target's setup.sh seeds a
 * missing one itself with the canonical secret generator (distinct passwords per
 * service, correctly sized crypto keys) and pins PUBLISH_PLATFORM to the host
 * arch. provision once pre-created it with its own generator, which shared one
 * password across Postgres superuser/app/replication/S3, wrote a
 * SECRET_ENCRYPTION_KEY the platform rejects (not 32 bytes), and made setup.sh
 * skip its seeding branch (so the arch pin never landed). This pins the hand-off.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from '@jest/globals';
import { TARGETS } from '../src/agent/targets.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..', '..');

describe('docker/minikube .env hand-off', () => {
  it('provision has no .env writer of its own', () => {
    const src = ['provision.ts', 'provision-steps.ts']
      .map((f) => readFileSync(path.join(here, '..', 'src', 'commands', f), 'utf8')).join('\n');
    expect(src).not.toMatch(/env-file|createEnvFile|ensureLocalEnvFile/);
  });

  it.each(['docker', 'minikube'] as const)('%s setup.sh seeds a missing .env with the canonical generator and the arch pin', (t) => {
    const sh = readFileSync(path.join(repo, TARGETS[t].dir, 'bin', 'setup.sh'), 'utf8');
    expect(sh).toMatch(/cp "\$DEPLOY_DIR\/\.env\.example" "\$DEPLOY_DIR\/\.env"/);
    expect(sh).toMatch(/pb_gen_env_secrets "\$DEPLOY_DIR\/\.env"/);
    expect(sh).toMatch(/PUBLISH_PLATFORM=linux\/arm64/);
  });

  it.each(['docker', 'minikube'] as const)('%s setup.sh pins the seeded .env to 0644 right after copying it', (t) => {
    const sh = readFileSync(path.join(repo, TARGETS[t].dir, 'bin', 'setup.sh'), 'utf8');
    // The copy inherits the example's 0644; it holds every generated secret.
    // Nothing after it resets the mode: pb_gen_env_secrets edits with `sed -i`
    // and pb_set_env_value writes back with `cat >`, both of which keep it.
    expect(sh).toMatch(/cp "\$DEPLOY_DIR\/\.env\.example" "\$DEPLOY_DIR\/\.env"\n\s*chmod 644 "\$DEPLOY_DIR\/\.env"\n/);
  });
});
