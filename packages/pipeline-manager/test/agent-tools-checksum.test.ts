// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `fetchTool` installs a binary provision then EXECUTES (yq, minikube,
 * kubectl): it must match the SHA-256 its publisher lists beside it, or it is
 * never installed. curl is faked; the tools cache is a scratch home.
 */

import { createHash } from 'node:crypto';
import { accessSync, constants, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, jest } from '@jest/globals';

/** What the fake "network" serves: URL → body. */
let served: Record<string, string> = {};
const execFileSync = jest.fn((cmd: unknown, args: unknown) => {
  const a = args as string[];
  if (cmd !== 'curl') throw new Error(`unexpected ${String(cmd)}`);
  const url = a.at(-1)!;
  const body = served[url];
  if (body === undefined) throw new Error(`curl: (22) 404 ${url}`);
  const out = a.indexOf('--output');
  if (out >= 0) {
    writeFileSync(a[out + 1]!, body);
    return Buffer.from('');
  }
  return Buffer.from(body);
});
jest.unstable_mockModule('child_process', () => ({ execFileSync, execSync: jest.fn() }));

const home = mkdtempSync(path.join(os.tmpdir(), 'agent-tools-home-'));
jest.unstable_mockModule('os', () => ({ ...os, default: { ...os, homedir: () => home }, homedir: () => home }));
afterAll(() => rmSync(home, { recursive: true, force: true }));

const { fetchTool, TOOLS_DIR } = await import('../src/agent/tools.js');

const osId = process.platform === 'darwin' ? 'darwin' : 'linux';
const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const BINARY = 'pretend-binary-bytes';

beforeEach(() => {
  served = {};
  rmSync(TOOLS_DIR, { recursive: true, force: true });
});

/** The cache holds exactly `names` (no partial or unverified download left behind). */
const cached = () => (existsSync(TOOLS_DIR) ? readdirSync(TOOLS_DIR).sort() : []);

describe('fetchTool checksum verification', () => {
  const kubectl = (checksum: string) => {
    served['https://dl.k8s.io/release/stable.txt'] = 'v1.37.3\n';
    served[`https://dl.k8s.io/release/v1.37.3/bin/${osId}/${arch}/kubectl`] = BINARY;
    served[`https://dl.k8s.io/release/v1.37.3/bin/${osId}/${arch}/kubectl.sha256`] = `${checksum}\n`;
  };

  it('installs kubectl when it matches the published SHA-256, executable', () => {
    kubectl(sha(BINARY));
    expect(fetchTool('kubectl')).toBe(true);
    expect(cached()).toEqual(['kubectl']);
    expect(() => accessSync(path.join(TOOLS_DIR, 'kubectl'), constants.X_OK)).not.toThrow();
  });

  it('refuses kubectl whose bytes do not match the published SHA-256, leaving nothing behind', () => {
    kubectl(sha('something else'));
    expect(fetchTool('kubectl')).toBe(false);
    expect(cached()).toEqual([]);
  });

  it('refuses a download whose checksum cannot be fetched', () => {
    kubectl(sha(BINARY));
    delete served[`https://dl.k8s.io/release/v1.37.3/bin/${osId}/${arch}/kubectl.sha256`];
    expect(fetchTool('kubectl')).toBe(false);
    expect(cached()).toEqual([]);
  });

  it('checks minikube against its .sha256', () => {
    const base = `https://storage.googleapis.com/minikube/releases/latest/minikube-${osId}-${arch}`;
    served[base] = BINARY;
    served[`${base}.sha256`] = sha('tampered');
    expect(fetchTool('minikube')).toBe(false);
    served[`${base}.sha256`] = sha(BINARY);
    expect(fetchTool('minikube')).toBe(true);
    expect(cached()).toEqual(['minikube']);
  });

  it('checks yq against the SHA-256 column of its release checksums', () => {
    const base = 'https://github.com/mikefarah/yq/releases/latest/download';
    served[`${base}/yq_${osId}_${arch}`] = BINARY;
    served[`${base}/checksums_hashes_order`] = 'CRC32\nMD5\nSHA-256\nSHA-512\n';
    const line = (name: string, hex: string) => `${name}  0000abcd  ${'1'.repeat(32)}  ${hex}  ${'2'.repeat(128)}`;
    served[`${base}/checksums`] = [line('yq_other_os', sha(BINARY)), line(`yq_${osId}_${arch}`, sha('tampered'))].join('\n');
    expect(fetchTool('yq')).toBe(false);
    expect(cached()).toEqual([]);
    served[`${base}/checksums`] = [line('yq_other_os', sha('x')), line(`yq_${osId}_${arch}`, sha(BINARY))].join('\n');
    expect(fetchTool('yq')).toBe(true);
    expect(cached()).toEqual(['yq']);
  });
});
