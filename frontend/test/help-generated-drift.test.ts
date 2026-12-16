// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The generated help is exactly what the generator would write today.
 *
 * help-corpus.test.ts compares each topic's SOURCE-SHA256 stamp with its doc,
 * which catches a docs edit that skipped `npm run generate:help`. It cannot
 * catch a change to the GENERATOR (a manifest title, the parser, the What's
 * new extraction) that was never regenerated, nor a leftover file the manifest
 * no longer produces. `--check` renders everything in memory and compares it
 * with the files on disk, writing nothing.
 */
import { describe, it, expect } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

describe('generated help drift', () => {
  it('generate-help --check reports nothing to regenerate', () => {
    const script = join(__dirname, '..', 'scripts', 'generate-help.mjs');
    const run = spawnSync(process.execPath, [script, '--check'], { encoding: 'utf8' });
    expect({ status: run.status, output: `${run.stdout}${run.stderr}`.trim() })
      .toEqual({ status: 0, output: expect.stringContaining('up to date') });
  });
});
