// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

// child_process is mocked so importing the provision command (which pulls in prereq/agent
// modules) stays hermetic — resolveInitMode itself is pure.
import { describe, it, expect, jest } from '@jest/globals';

jest.mock('child_process', () => ({
  execSync: jest.fn(() => {
    throw new Error('mocked: command unavailable');
  }),
}));

import { resolveAdminEnv, resolveInitMode } from '../src/commands/provision-steps.js';

describe('resolveInitMode', () => {
  it('defaults to auto when nothing is passed', () => {
    expect(resolveInitMode({})).toBe('auto');
  });

  it('honors --init <mode> (case-insensitive)', () => {
    expect(resolveInitMode({ init: 'auto' })).toBe('auto');
    expect(resolveInitMode({ init: 'manual' })).toBe('manual');
    expect(resolveInitMode({ init: 'skip' })).toBe('skip');
    expect(resolveInitMode({ init: 'MANUAL' })).toBe('manual');
  });

  it('returns null for an invalid --init value (caller errors)', () => {
    expect(resolveInitMode({ init: 'bogus' })).toBeNull();
    expect(resolveInitMode({ init: '' })).toBeNull();
  });

  it('ignores a non-string --init (no boolean alias exists any more)', () => {
    // `--init` is a value flag; commander can never hand it `true`/`false`, and the
    // old boolean aliases (--no-init/--auto-init/--no-auto-init) are gone — anything
    // that isn't a string falls through to the default.
    expect(resolveInitMode({ init: false } as { init?: unknown })).toBe('auto');
    expect(resolveInitMode({ init: undefined })).toBe('auto');
  });
});

describe('resolveAdminEnv', () => {
  const pw = 'p'.repeat(16);
  const noStdin = async (): Promise<string> => {
    throw new Error('stdin must not be read');
  };

  it('warns when the password comes from --admin-password', async () => {
    const warnings: string[] = [];
    const env = await resolveAdminEnv({ adminEmail: 'a@b.c', adminPassword: pw }, {}, noStdin, (m) => warnings.push(m));
    expect(env).toEqual({ PLATFORM_IDENTIFIER: 'a@b.c', PLATFORM_PASSWORD: pw });
    expect(warnings.join(' ')).toMatch(/shell history/);
  });

  it('forwards PLATFORM_PASSWORD from the environment when no flag is given, without a warning', async () => {
    const warnings: string[] = [];
    const env = await resolveAdminEnv({}, { PLATFORM_PASSWORD: pw }, noStdin, (m) => warnings.push(m));
    expect(env).toEqual({ PLATFORM_PASSWORD: pw });
    expect(warnings).toEqual([]);
  });

  it('reads the first line of stdin for --admin-password-stdin', async () => {
    const env = await resolveAdminEnv({ adminPasswordStdin: true }, { PLATFORM_PASSWORD: 'other' }, async () => `${pw}\n`, () => undefined);
    expect(env.PLATFORM_PASSWORD).toBe(pw);
  });

  it('refuses both flags at once, and an empty stdin', async () => {
    await expect(resolveAdminEnv({ adminPassword: pw, adminPasswordStdin: true }, {}, noStdin, () => undefined)).rejects.toThrow(/not both/);
    await expect(resolveAdminEnv({ adminPasswordStdin: true }, {}, async () => '\n', () => undefined)).rejects.toThrow(/empty/);
  });
});
