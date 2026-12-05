// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * An anonymous package refused AFTER it was extracted must not leave its tree
 * in the extraction directory. `validateBuildArgs` ran inside the same try as
 * the extraction, and its refusal was rethrown without removing `extractDir` —
 * so every anonymous zip with a malformed `buildArgs` left a full extracted
 * copy on disk (the directory is bounded only by in-flight extractions, not by
 * what is left behind).
 */

import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach } from '@jest/globals';
import AdmZip from 'adm-zip';

const extractDir = realpathSync(mkdtempSync(join(tmpdir(), 'review-eco-extract-')));
process.env.DOCKER_BUILD_TEMP_ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'review-eco-build-')));

import { setupEcosystemHarness, wireEcosystemHarness } from './helpers/ecosystem-harness.js';

const h = setupEcosystemHarness();
const { solveProofOfWork } = await import('@pipeline-builder/api-core');
const submissionsSvc = await import('../src/services/ecosystem/submissions.js');
const guards = await import('../src/services/ecosystem/submission-guards.js');
await wireEcosystemHarness(h);

const ENV = {
  ANONYMOUS_SUBMISSIONS_ENABLED: 'true',
  SUBMISSION_POW_SECRET: 'pow-secret-for-tests',
  SUBMISSION_POW_DIFFICULTY: '4',
  SUBMISSION_EMAIL_HASH_SECRET: 'email-hash-secret-for-tests',
  SUBMISSION_EXTRACT_DIR: extractDir,
};

beforeEach(() => {
  h.db.reset();
  for (const entry of readdirSync(extractDir)) rmSync(join(extractDir, entry), { recursive: true, force: true });
  Object.assign(process.env, ENV);
  guards.setPowReplayStoreForTests({ claim: async () => true });
  guards.setDailyCapStoreForTests({ incr: async () => 1 });
});

function pow(): string {
  const c = guards.issueChallenge();
  return JSON.stringify({ challenge: c.challenge, nonce: solveProofOfWork(c.challenge, c.difficulty) });
}

function zipWith(spec: string): string {
  const zip = new AdmZip();
  zip.addFile('plugin-spec.yaml', Buffer.from(spec, 'utf-8'));
  zip.addFile('Dockerfile', Buffer.from('FROM alpine:3.20\nUSER 1000:1000\n', 'utf-8'));
  const path = join(mkdtempSync(join(tmpdir(), 'review-eco-zip-')), 'plugin.zip');
  zip.writeZip(path);
  return path;
}

const SPEC = (extra: string) => [
  'name: my-linter', 'version: 1.0.0', 'description: Lints things.', 'pluginType: CodeBuildStep', 'computeType: SMALL',
  'dockerfile: Dockerfile', 'commands:', '  - lint .', extra,
].join('\n');

describe('anonymous package extraction cleanup', () => {
  it('removes the extracted tree when buildArgs is refused after extraction', async () => {
    // 21 entries: a valid spec map, over validateBuildArgs' cap of 20.
    const zip = zipWith(SPEC(`buildArgs:\n${Array.from({ length: 21 }, (_, i) => `  A${i}: v`).join('\n')}`));
    await expect(submissionsSvc.inspectSubmission(zip, pow(), '203.0.113.9')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(readdirSync(extractDir)).toEqual([]);
  });

  it('removes the extracted tree when the package shape is refused', async () => {
    const zip = zipWith(SPEC('buildType: prebuilt'));
    await expect(submissionsSvc.inspectSubmission(zip, pow(), '203.0.113.9')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(readdirSync(extractDir)).toEqual([]);
  });
});
