// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The repository moved from github.com/mwashburn160/pipeline-builder to
 * github.com/Pipeline-Builder-Holdings/pipeline-builder. GitHub redirects the
 * old repo URL only until someone recreates it, the old GitHub Pages site
 * (mwashburn160.github.io/pipeline-builder) no longer resolves at all, and npm
 * provenance rejects a publish whose package.json `repository.url` names a
 * different repo than the one the workflow runs in.
 *
 * The release images moved too, to ghcr.io/pipeline-builder-holdings, and CI
 * commits as support@pipeline-builder.io. Nothing tracked names the old owner
 * any more: not an image reference, a registry login user, a link to the
 * retired Pages site, nor a signing identity (the signature verifier accepts
 * only this repository's release workflow).
 */

import { execFileSync } from 'child_process';
import { describe, it, expect } from '@jest/globals';
import { read, REPO_ROOT } from '../src/index.js';

const NEW_SLUG = 'Pipeline-Builder-Holdings/pipeline-builder';
const SELF = 'test/deploy-contracts/test/repo-transfer-contract.test.ts';
const SIGNATURE_VERIFIER = 'deploy/bin/verify-image-signatures.sh';

/** Every tracked line naming the old owner: [file, line, text]. */
function oldOwnerLines(): Array<[string, number, string]> {
  let out = '';
  try {
    out = execFileSync('git', ['grep', '-n', '-I', '-i', 'mwashburn160'], {
      cwd: REPO_ROOT, encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024,
    });
  } catch (e) {
    if ((e as { status?: number }).status === 1) return []; // no matches
    throw e;
  }
  return out.split('\n').filter(Boolean).map((l) => {
    const m = /^([^:]+):(\d+):(.*)$/.exec(l)!;
    return [m[1], Number(m[2]), m[3]];
  });
}

describe('repo transfer to Pipeline-Builder-Holdings', () => {
  it('names the old owner nowhere', () => {
    const drift = oldOwnerLines()
      .filter(([file]) => file !== SELF)
      .map(([file, line, text]) => `${file}:${line}: ${text.trim().slice(0, 160)}`);
    expect(drift).toEqual([]);
  });

  it('verifies image signatures against this repository\'s release workflow only', () => {
    const verify = read(SIGNATURE_VERIFIER);
    expect(verify).toContain(`REPO_SLUG="\${IMAGE_SIGNING_REPO:-${NEW_SLUG}}"`);
    expect(verify).toContain('IDENTITY="https://github.com/${REPO_SLUG}/${WORKFLOW_REF}@${SIGNING_GIT_REF}"');
    expect(verify.match(/--certificate-identity /g)).toHaveLength(1);
  });

  it('points the CLI and published packages at the new repo', () => {
    expect(read('packages/pipeline-manager/src/agent/bootstrap.ts')).toContain(`https://github.com/${NEW_SLUG}.git`);
    expect(read('packages/pipeline-manager/src/commands/upgrade.ts')).toContain(`https://github.com/${NEW_SLUG}'`);
    expect(read('.projenrc.ts')).toContain(`repository: 'git+https://github.com/${NEW_SLUG}.git'`);
  });
});
