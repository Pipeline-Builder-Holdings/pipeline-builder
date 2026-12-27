// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * init-platform.sh loads the sample templates by default; plugins and
 * compliance stay opt-in.
 *
 * `prompt_toggle VAR PROMPT [default]` (deploy/bin/common.sh) resolves a y/n
 * gate: an env value wins, else a TTY prompt, else the default ("n" when none is
 * given). The function runs for real here, with stdin closed (no TTY).
 */

import { spawnSync } from 'child_process';
import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, it, expect } from '@jest/globals';
import { REPO_ROOT } from '../src/index.js';

const COMMON = readFileSync(join(REPO_ROOT, 'deploy/bin/common.sh'), 'utf8');
const INIT = readFileSync(join(REPO_ROOT, 'deploy/bin/init-platform.sh'), 'utf8');
const FN = COMMON.match(/^prompt_toggle\(\) \{[\s\S]*?^\}/m)?.[0] ?? '';

/** Run `prompt_toggle V x <args>` with V preset (or unset) and print V. */
function toggle(args: string, preset?: string): string {
  const setup = preset === undefined ? 'unset V' : `V=${preset}`;
  const r = spawnSync('bash', ['-c', `${FN}\n${setup}\nprompt_toggle V x ${args} </dev/null\nprintf '%s' "$V"`], { encoding: 'utf8' });
  return r.stdout;
}

describe('prompt_toggle defaults', () => {
  it('is defined in common.sh', () => {
    expect(FN).not.toBe('');
  });

  it('takes the given default with no env value and no TTY', () => {
    expect(toggle('y')).toBe('y');
  });

  it('defaults to n when no default is given', () => {
    expect(toggle('')).toBe('n');
  });

  it('honours an env value over the default', () => {
    expect(toggle('y', 'n')).toBe('n');
  });
});

describe('init-platform.sh gates', () => {
  it('loads templates by default', () => {
    expect(INIT).toMatch(/prompt_toggle LOAD_TEMPLATES "[^"]*\[Y\/n\]" y\b/);
  });

  it('keeps compliance opt-in', () => {
    expect(INIT).toMatch(/prompt_toggle LOAD_COMPLIANCE "[^"]*\[y\/N\]"\s*$/m);
  });
});
