// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Repository files are the one place a repository's own text enters every AI
 * prompt (Generate from a Git URL — public read and CodeConnections snapshot
 * alike). Secret VALUES committed in them must never reach a model provider;
 * secret REFERENCES (`${{ secrets.X }}`) must survive, because they tell the
 * drafted pipeline which secrets the build needs.
 */
import { describe, it, expect } from '@jest/globals';
import { summarizeFile } from '../src/services/git-analysis/repo-files.js';

const WORKFLOW = [
  'name: release',
  'on: push',
  'jobs:',
  '  publish:',
  '    runs-on: ubuntu-latest',
  '    env:',
  '      NPM_TOKEN: ${{ secrets.NPM_TOKEN }}',
  '      AWS_ACCESS_KEY_ID: AKIAIOSFODNN7EXAMPLE',
  '    steps:',
  '      - run: git clone https://ci:s3cr3tP4ss@github.com/acme/app.git',
  '      - run: npm publish',
].join('\n');

describe('summarizeFile masks secret values before a model sees them', () => {
  it('REGRESSION: masks committed secrets in a workflow, keeps references and the build steps', () => {
    const out = summarizeFile('.github/workflows/release.yml', WORKFLOW)!;
    expect(out).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(out).not.toContain('s3cr3tP4ss');
    expect(out).toContain('AWS_ACCESS_KEY_ID: [REDACTED]');
    expect(out).toContain('NPM_TOKEN: ${{ secrets.NPM_TOKEN }}');
    expect(out).toContain('- run: npm publish');
  });

  it('masks BEFORE truncating, so a secret straddling the cut cannot survive as a prefix', () => {
    // A BARE GitHub token starting 10 characters before the 6,000-character cut:
    // with no `token:` key beside it only the token's own shape can catch it, and
    // its surviving prefix (`ghp_123456`) would no longer have that shape.
    const token = 'ghp_1234567890abcdefghijklmnopqrstuvwxyzAB';
    const text = `${'x'.repeat(5989)}\n${token}\n${'y'.repeat(100)}`;
    const out = summarizeFile('Makefile', text)!;
    expect(out.endsWith('…[truncated]')).toBe(true);
    expect(out).not.toMatch(/ghp_[A-Za-z0-9]{4,}/);
  });

  it('masks a token inside package.json scripts, keeping the script shape', () => {
    const pkg = JSON.stringify({
      name: 'app',
      scripts: { build: 'tsc -p .', release: 'npm publish --//registry.npmjs.org/:_authToken=npm_abcdefghijklmnopqrstuvwxyz0123456789' },
      dependencies: { left: '1.0.0' },
    });
    const out = summarizeFile('package.json', pkg)!;
    expect(JSON.parse(out).scripts.build).toBe('tsc -p .');
    expect(out).not.toContain('npm_abcdefghijklmnopqrstuvwxyz0123456789');
    expect(out).not.toContain('dependencies');
  });

  it('REGRESSION: masks a quoted secret in a package.json script before JSON escaping hides it', () => {
    // Masking the stringified JSON saw `PGPASSWORD=\"hunter2\"` and masked only the backslash.
    const pkg = JSON.stringify({ scripts: { db: 'PGPASSWORD="hunter2-x" psql -h db' } });
    const out = summarizeFile('package.json', pkg)!;
    expect(out).not.toContain('hunter2');
    expect(JSON.parse(out).scripts.db).toBe('PGPASSWORD="[REDACTED]" psql -h db');
  });

  it('masks a private key cut off by the size cap, so none of its body reaches the model', () => {
    const body = Array.from({ length: 400 }, () => 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC').join('\n');
    const text = `${'x'.repeat(5000)}\n-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----\n`;
    const out = summarizeFile('deploy.yml', text)!;
    expect(out).not.toContain('MIIEvQ');
    expect(out.endsWith('…[truncated]')).toBe(true);
  });

  it('masks only a bounded slice of a large file, and still marks it truncated', () => {
    const text = `password: hunter2-x\n${'y'.repeat(100_000)}`;
    const out = summarizeFile('Makefile', text)!;
    expect(out.startsWith('password: [REDACTED]\n')).toBe(true);
    expect(out.length).toBeLessThanOrEqual(6_000 + '\n…[truncated]'.length);
  });

  it('leaves a file with nothing secret exactly as it was', () => {
    const pom = '<project><build><plugins><plugin><artifactId>maven-surefire-plugin</artifactId></plugin></plugins></build></project>';
    expect(summarizeFile('pom.xml', pom)).toBe(pom);
  });
});
