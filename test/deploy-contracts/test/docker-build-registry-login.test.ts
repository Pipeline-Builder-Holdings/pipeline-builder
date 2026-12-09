// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * docker-build's registry login and push, run as the shell CodeBuild runs.
 *
 * QA 2026-12-09: a pipeline set `REGISTRY_TYPE: "DOCKER_HUB"`. The login matched
 * `dockerhub` exactly, so it fell through the `case` without logging in or
 * saying so, the step built and scanned the image, and only `docker push` failed,
 * three minutes in, with Docker Hub's bare "access denied". Two rules now:
 *
 *   - THE TYPE IS READ LOOSELY. Case, `_`, `-` and spaces are ignored, so
 *     `DOCKER_HUB` / `Docker-Hub` mean `dockerhub` and `NONE` means `none`. That
 *     applies to the login and to the push's build-only check alike.
 *   - A LOGIN THAT CANNOT HAPPEN FAILS THE STEP, before the build. That covers
 *     an unknown type, and a pushing type without its credentials. It used to be
 *     a WARNING followed by a push that could only fail.
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, chmodSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach } from '@jest/globals';
import { yamlDocs } from '../src/index.js';

interface Spec { installCommands: string[]; commands: string[] }
const [spec] = yamlDocs<Spec>('deploy/plugins/artifact/docker-build/plugin-spec.yaml');
const loginBlock = spec.installCommands.find((c) => c.includes('REGISTRY_TYPE') && c.includes('docker login'));
const pushBlock = spec.commands.find((c) => c.includes('docker push'));

let bin: string;
let calls: string;

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'docker-build-login-'));
  bin = join(dir, 'bin');
  calls = join(dir, 'calls.log');
  spawnSync('mkdir', ['-p', bin]);
  // Stub docker / aws: record argv (and swallow stdin), succeed.
  for (const tool of ['docker', 'aws']) {
    const path = join(bin, tool);
    writeFileSync(path, `#!/bin/sh\ncat >/dev/null 2>&1 </dev/null\necho "${tool} $*" >> "${calls}"\n`);
    chmodSync(path, 0o755);
  }
});

/** Run one buildspec block with only the given env (plus a stubbed PATH). */
function run(block: string | undefined, env: Record<string, string>, cwd?: string) {
  if (!block) throw new Error('block not found in plugin-spec.yaml');
  const r = spawnSync('bash', ['-c', block], {
    cwd,
    env: { PATH: `${bin}:/usr/bin:/bin`, ...env },
    encoding: 'utf8',
  });
  const log = existsSync(calls) ? readFileSync(calls, 'utf8') : '';
  return { status: r.status, out: `${r.stdout}${r.stderr}`, calls: log };
}

const HUB_CREDS = { DOCKER_USERNAME: 'u', DOCKER_PASSWORD: 'x'.repeat(24) };

describe('registry login', () => {
  it.each(['dockerhub', 'DOCKER_HUB', 'Docker-Hub', 'DockerHub'])('%s logs into Docker Hub', (type) => {
    const r = run(loginBlock, { REGISTRY_TYPE: type, ...HUB_CREDS });
    expect(r.status).toBe(0);
    expect(r.calls).toContain('docker login --username u --password-stdin');
  });

  it('an unknown type fails the step and names the valid ones', () => {
    const r = run(loginBlock, { REGISTRY_TYPE: 'quay', ...HUB_CREDS });
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(/REGISTRY_TYPE "quay".*ecr, dockerhub, custom, none/);
    expect(r.calls).not.toContain('docker login');
  });

  it('Docker Hub without credentials fails the step instead of warning', () => {
    const r = run(loginBlock, { REGISTRY_TYPE: 'DOCKER_HUB' });
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(/DOCKER_USERNAME.*DOCKER_PASSWORD/);
  });

  it('a custom registry without credentials fails the step', () => {
    const r = run(loginBlock, { REGISTRY_TYPE: 'custom', REGISTRY_URL: 'registry.example.com' });
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(/REGISTRY_URL.*REGISTRY_USERNAME.*REGISTRY_PASSWORD/);
  });

  it('ECR takes its registry from IMAGE_NAME when ECR_REGISTRY is unset', () => {
    const r = run(loginBlock, { REGISTRY_TYPE: 'ECR', IMAGE_NAME: '123456789012.dkr.ecr.us-east-1.amazonaws.com/app' });
    expect(r.status).toBe(0);
    expect(r.calls).toContain('docker login --username AWS --password-stdin 123456789012.dkr.ecr.us-east-1.amazonaws.com');
  });

  it('ECR with no registry anywhere fails the step', () => {
    const r = run(loginBlock, { REGISTRY_TYPE: 'ecr', IMAGE_NAME: 'app' });
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(/ECR_REGISTRY/);
  });

  it.each(['none', 'NONE'])('%s needs no login', (type) => {
    const r = run(loginBlock, { REGISTRY_TYPE: type });
    expect(r.status).toBe(0);
    expect(r.calls).not.toContain('docker login');
  });
});

describe('push', () => {
  const withImage = () => {
    const dir = mkdtempSync(join(tmpdir(), 'docker-build-push-'));
    spawnSync('mkdir', ['-p', join(dir, 'docker-output')]);
    writeFileSync(join(dir, 'docker-output', 'image-name.txt'), 'acme/app:latest\n');
    return dir;
  };

  it.each(['none', 'NONE', 'None'])('%s builds without pushing', (type) => {
    const r = run(pushBlock, { REGISTRY_TYPE: type }, withImage());
    expect(r.status).toBe(0);
    expect(r.calls).not.toContain('docker push');
  });

  it('DOCKER_HUB pushes', () => {
    const r = run(pushBlock, { REGISTRY_TYPE: 'DOCKER_HUB' }, withImage());
    expect(r.status).toBe(0);
    expect(r.calls).toContain('docker push acme/app:latest');
  });
});
