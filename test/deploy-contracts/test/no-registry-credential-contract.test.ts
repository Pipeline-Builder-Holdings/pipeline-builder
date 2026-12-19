// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * No personal access token, no npm token and no registry login anywhere.
 * npm packages publish through trusted publishing (OIDC); the one place a
 * workflow hands over a token is the ghcr.io `docker login` the image push
 * needs (GHCR has no tokenless push). Every deploy target pulls the public
 * ghcr.io images anonymously, so there is no GHRC_TOKEN secret, no
 * GHCR_TOKEN / GHCR_USER setting, no --ghcr-token flag, no GhcrToken stack
 * parameter and no image-pull secret.
 */

import { execFileSync } from 'child_process';
import { readdirSync } from 'fs';
import { join } from 'path';
import { describe, it, expect } from '@jest/globals';
import { parse } from 'yaml';
import { read, REPO_ROOT } from '../src/index.js';

const SELF = 'test/deploy-contracts/test/no-registry-credential-contract.test.ts';

describe('no registry credential', () => {
  it('names no registry token or user setting anywhere', () => {
    let out = '';
    try {
      out = execFileSync('git', ['grep', '-n', '-I', '-E',
        String.raw`GHRC_TOKEN|GHCR_TOKEN|GHCR_USER|ghcr-token|GhcrToken|ghcrToken|ghcr-secret|pb_create_ghcr_secret`],
      { cwd: REPO_ROOT, encoding: 'utf-8' });
    } catch (e) {
      if ((e as { status?: number }).status !== 1) throw e;
    }
    const hits = out.split('\n').filter(Boolean).filter((l) => !l.startsWith(`${SELF}:`)).map((l) => l.slice(0, 200));
    expect(hits).toEqual([]);
  });

  const workflows = readdirSync(join(REPO_ROOT, '.github/workflows')).filter((f) => /\.ya?ml$/.test(f));
  const TOKEN_REF = /secrets\.[A-Za-z_]+|github\.token|NPM_TOKEN|NODE_AUTH_TOKEN|GH_TOKEN|GITHUB_TOKEN/g;

  it('no workflow hands a token to anything but the ghcr.io docker login', () => {
    const refs = workflows.flatMap((f) => read(`.github/workflows/${f}`).split('\n')
      .filter((line) => new RegExp(TOKEN_REF.source).test(line)).map((line) => `${f}: ${line.trim()}`));
    expect(refs).toEqual(['release.yml: password: ${{ secrets.GITHUB_TOKEN }}']);
  });

  it('the token goes only to docker/login-action for ghcr.io', () => {
    const steps = workflows.flatMap((f) => Object.values((parse(read(`.github/workflows/${f}`)) as { jobs: Record<string, { steps?: Array<{ uses?: string; with?: Record<string, string> }> }> }).jobs)
      .flatMap((j) => j.steps ?? []));
    const logins = steps.filter((s) => (s.uses ?? '').startsWith('docker/login-action'));
    expect(logins.map((s) => [s.with?.registry, s.with?.password])).toEqual([['ghcr.io', '${{ secrets.GITHUB_TOKEN }}']]);
    expect(steps.filter((s) => (s.uses ?? '').startsWith('amannn/'))).toEqual([]);
  });
});
