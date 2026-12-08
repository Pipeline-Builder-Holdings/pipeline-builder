// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The operator scripts' argument parser (`scripts/cli-args.ts`). Each script
 * hand-rolled `argv[++i]`, which took the NEXT token as a value whatever it was:
 * `rate-limit-unlock --ip --dry-run` read `--dry-run` as the address and then
 * DELETED keys instead of listing them.
 */

import { describe, it, expect } from '@jest/globals';

const { parseCliArgs } = await import('../src/scripts/cli-args.js');

const SPEC = { values: ['--ip', '--identifier'], flags: ['--dry-run'] } as const;

describe('parseCliArgs', () => {
  it('reads values and boolean flags', () => {
    const parsed = parseCliArgs(['--ip', '203.0.113.7', '--dry-run'], SPEC);
    expect(parsed.invalid).toBeUndefined();
    expect(parsed.values['--ip']).toBe('203.0.113.7');
    expect(parsed.flags.has('--dry-run')).toBe(true);
  });

  it('refuses a flag in a value position rather than swallowing it', () => {
    const parsed = parseCliArgs(['--ip', '--dry-run'], SPEC);
    expect(parsed.invalid).toMatch(/--ip needs a value/);
    expect(parsed.flags.has('--dry-run')).toBe(false);
  });

  it('refuses a value flag at the end of the line', () => {
    expect(parseCliArgs(['--identifier'], SPEC).invalid).toMatch(/--identifier needs a value/);
  });

  it('refuses an unknown argument', () => {
    expect(parseCliArgs(['--ipp', 'x'], SPEC).invalid).toMatch(/Unknown argument: --ipp/);
  });
});
