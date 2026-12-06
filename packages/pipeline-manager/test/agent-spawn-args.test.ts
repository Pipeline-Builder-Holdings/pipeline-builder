// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The agent's docker / curl calls run with ARGUMENT ARRAYS, never through a
 * shell: a working directory containing a quote, or a version string served by
 * a remote host, must not be able to change the command line.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, jest } from '@jest/globals';

const execSync = jest.fn(() => Buffer.from(''));
const execFileSync = jest.fn((..._a: unknown[]) => Buffer.from(''));
jest.unstable_mockModule('child_process', () => ({ execSync, execFileSync }));

// A scratch home, so the tools cache starts empty (a real ~/.pipeline-manager/tools may hold kubectl).
const home = mkdtempSync(path.join(os.tmpdir(), 'agent-spawn-home-'));
jest.unstable_mockModule('os', () => ({ ...os, default: { ...os, homedir: () => home }, homedir: () => home }));
afterAll(() => rmSync(home, { recursive: true, force: true }));

describe('agent spawned commands', () => {
  it('stackRunning passes a quote-bearing compose path as one argument, without a shell', async () => {
    const { stackRunning } = await import('../src/agent/ports.js');
    const { TARGETS } = await import('../src/agent/targets.js');
    execFileSync.mockReturnValueOnce(Buffer.from('abc123\n'));
    const cwd = "/tmp/it's; touch pwned";
    expect(stackRunning('docker', cwd, TARGETS.docker)).toBe(true);
    expect(execSync).not.toHaveBeenCalled();
    expect(execFileSync).toHaveBeenCalledWith('docker',
      ['compose', '-f', path.join(cwd, TARGETS.docker.dir, 'docker-compose.yml'), 'ps', '-q'], expect.anything());
  });

  it('fetchTool downloads kubectl with curl argument arrays (the remote version string never reaches a shell)', async () => {
    execSync.mockClear();
    execFileSync.mockReset();
    execFileSync.mockImplementation((...a: unknown[]) => {
      const args = a[1] as string[];
      return Buffer.from(args.includes('https://dl.k8s.io/release/stable.txt') ? "v1.0'; touch pwned; '\n" : '');
    });
    const { fetchTool } = await import('../src/agent/tools.js');
    fetchTool('kubectl');
    expect(execSync).not.toHaveBeenCalled();
    const download = execFileSync.mock.calls.find((c) => (c[1] as string[]).includes('--output'));
    expect(download?.[0]).toBe('curl');
    expect((download?.[1] as string[]).at(-1)).toContain("v1.0'; touch pwned; '");
  });
});
