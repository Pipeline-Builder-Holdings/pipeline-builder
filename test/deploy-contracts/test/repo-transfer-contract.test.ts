// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The repository moved from a personal account to
 * github.com/pipeline-builder-holdings/pipeline-builder. GitHub redirects the
 * old repo URL only until someone recreates it, the old personal GitHub Pages
 * site no longer resolves at all, and npm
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

/** Links and docs use the lowercase org name. */
const NEW_SLUG = 'pipeline-builder-holdings/pipeline-builder';
/**
 * GitHub's own spelling of the repository. It stays only where a machine
 * compares it byte for byte with what GitHub issues: npm provenance (the
 * packages' repository.url), the cosign signing identity, the CLI's
 * provenance check (and its fixtures), and the note on the npm setting.
 */
const GITHUB_SLUG = ['Pipeline', 'Builder', 'Holdings'].join('-') + '/pipeline-builder';
const EXACT_CASE_ALLOWED = [
  `"url": "git+https://github.com/${GITHUB_SLUG}.git"`,
  `repository: 'git+https://github.com/${GITHUB_SLUG}.git'`,
  `REPO_SLUG="\${IMAGE_SIGNING_REPO:-${GITHUB_SLUG}}"`,
  `SELF_UPGRADE_PROVENANCE_REPO = 'https://github.com/${GITHUB_SLUG}'`,
  `SELF_UPGRADE_PROVENANCE_REPO).toBe('https://github.com/${GITHUB_SLUG}')`,
  `PROVENANCE_REPO = 'https://github.com/${GITHUB_SLUG}'`,
  `// repository ${GITHUB_SLUG} (the`,
];
const SIGNATURE_VERIFIER = 'deploy/bin/verify-image-signatures.sh';
/** The previous owner's login, split so this file never names it itself. */
const OLD_OWNER = ['mwash', 'burn', '160'].join('');

/** Every tracked line naming the old owner: [file, line, text]. */
function oldOwnerLines(): Array<[string, number, string]> {
  let out = '';
  try {
    out = execFileSync('git', ['grep', '-n', '-I', '-i', OLD_OWNER], {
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

describe('repo transfer to pipeline-builder-holdings', () => {
  it('names the old owner nowhere', () => {
    const drift = oldOwnerLines().map(([file, line, text]) => `${file}:${line}: ${text.trim().slice(0, 160)}`);
    expect(drift).toEqual([]);
  });

  it('uses the mixed-case org name only where GitHub\'s exact spelling is compared', () => {
    const org = GITHUB_SLUG.split('/')[0];
    let out = '';
    try {
      out = execFileSync('git', ['grep', '-n', '-I', '-F', org], { cwd: REPO_ROOT, encoding: 'utf-8' });
    } catch (e) {
      if ((e as { status?: number }).status !== 1) throw e;
    }
    const stray = out.split('\n').filter(Boolean)
      .filter((l) => !EXACT_CASE_ALLOWED.some((a) => l.includes(a)))
      .map((l) => l.slice(0, 200));
    expect(stray).toEqual([]);
  });

  it('verifies image signatures against this repository\'s release workflow only', () => {
    const verify = read(SIGNATURE_VERIFIER);
    expect(verify).toContain(`REPO_SLUG="\${IMAGE_SIGNING_REPO:-${GITHUB_SLUG}}"`);
    expect(verify).toContain('IDENTITY="https://github.com/${REPO_SLUG}/${WORKFLOW_REF}@${SIGNING_GIT_REF}"');
    expect(verify.match(/--certificate-identity /g)).toHaveLength(1);
  });

  it('points the CLI and published packages at the new repo', () => {
    expect(read('packages/pipeline-manager/src/agent/bootstrap.ts')).toContain(`https://github.com/${NEW_SLUG}.git`);
    expect(read('packages/pipeline-manager/src/commands/upgrade.ts')).toContain(`https://github.com/${NEW_SLUG}'`);
    expect(read('.projenrc.ts')).toContain(`repository: 'git+https://github.com/${GITHUB_SLUG}.git'`);
  });
});
