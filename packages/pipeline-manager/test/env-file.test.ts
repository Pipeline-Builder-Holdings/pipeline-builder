// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `createEnvFile` writes freshly generated secrets (DB passwords, HMAC keys) into
 * a target's `.env`. It must be owner-only and must never clobber an existing one.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { createEnvFile, envFileMissing } from '../src/agent/env-file.js';

describe('createEnvFile', () => {
  let cwd: string;
  beforeEach(() => {
    cwd = mkdtempSync(path.join(os.tmpdir(), 'env-file-'));
    mkdirSync(path.join(cwd, 'deploy'));
    writeFileSync(path.join(cwd, 'deploy', '.env.example'), 'DB_PASSWORD=CHANGE_ME\nKEY=CHANGE_ME_generate\n');
  });
  afterEach(() => rmSync(cwd, { recursive: true, force: true }));

  it('creates the .env owner-only (0600), since it holds generated secrets', () => {
    expect(envFileMissing(cwd, 'deploy')).toBe(true);
    expect(createEnvFile(cwd, 'deploy')).toBe(2);
    const file = path.join(cwd, 'deploy', '.env');
    expect(statSync(file).mode.toString(8).slice(-3)).toBe('600');
    expect(readFileSync(file, 'utf8')).not.toContain('CHANGE_ME');
  });

  it('refuses to overwrite an existing .env', () => {
    writeFileSync(path.join(cwd, 'deploy', '.env'), 'KEEP=1\n');
    expect(() => createEnvFile(cwd, 'deploy')).toThrow(/EEXIST/);
    expect(readFileSync(path.join(cwd, 'deploy', '.env'), 'utf8')).toBe('KEEP=1\n');
  });
});
