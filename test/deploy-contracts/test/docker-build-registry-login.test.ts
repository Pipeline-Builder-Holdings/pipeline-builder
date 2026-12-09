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
const buildBlock = spec.commands.find((c) => c.includes('docker build'));
const pushBlock = spec.commands.find((c) => c.includes('docker push'));

let bin: string;
let calls: string;

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'docker-build-login-'));
  bin = join(dir, 'bin');
  calls = join(dir, 'calls.log');
  spawnSync('mkdir', ['-p', bin]);
  // Stub docker / aws: record argv, succeed. `aws secretsmanager` answers
  // $STUB_SECRET (the registry-push secret's SecretString).
  for (const tool of ['docker', 'aws']) {
    const path = join(bin, tool);
    writeFileSync(path, `#!/bin/sh\necho "${tool} $*" >> "${calls}"\ncase "$*" in *secretsmanager*) printf '%s' "$STUB_SECRET" ;; esac\n`);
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

const PLATFORM_ENV = {
  PB_IMAGE_REGISTRY: 'registry.example.com',
  PB_IMAGE_NAMESPACE: 'system',
  PB_REGISTRY_SECRET_NAME: 'pipeline-builder/000000000000000000000001/registry-push',
};
const PUSH_SECRET = JSON.stringify({ username: '000000000000000000000001', password: 'x'.repeat(24) });

describe('the platform image registry (the default)', () => {
  it('is the default REGISTRY_TYPE', () => {
    expect((yamlDocs<{ env: Record<string, string> }>('deploy/plugins/artifact/docker-build/plugin-spec.yaml')[0]).env.REGISTRY_TYPE).toBe('platform');
  });

  it('logs in with the org\'s registry-push secret', () => {
    const r = run(loginBlock, { REGISTRY_TYPE: 'platform', ...PLATFORM_ENV, STUB_SECRET: PUSH_SECRET });
    expect(r.status).toBe(0);
    expect(r.calls).toContain(`aws secretsmanager get-secret-value --secret-id ${PLATFORM_ENV.PB_REGISTRY_SECRET_NAME}`);
    expect(r.calls).toContain('docker login --username 000000000000000000000001 --password-stdin registry.example.com');
  });

  it('fails the step outside a platform-synthesized pipeline (no registry env)', () => {
    const r = run(loginBlock, { REGISTRY_TYPE: 'platform', STUB_SECRET: PUSH_SECRET });
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(/PB_IMAGE_REGISTRY/);
  });

  it('fails the step, naming the fix, when the registry-push secret is not stored', () => {
    const r = run(loginBlock, { REGISTRY_TYPE: 'Platform', ...PLATFORM_ENV, STUB_SECRET: '{}' });
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(/store-token --scope registry:push/);
    expect(r.calls).not.toContain('docker login');
  });

  const built = (env: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), 'docker-build-build-'));
    spawnSync('mkdir', ['-p', join(dir, 'docker-output')]);
    const r = run(buildBlock, { DOCKERFILE_PATH: 'Dockerfile', DOCKER_CONTEXT: '.', IMAGE_TAG: 'latest', ...env }, dir);
    const name = existsSync(join(dir, 'docker-output', 'image-name.txt')) ? readFileSync(join(dir, 'docker-output', 'image-name.txt'), 'utf8').trim() : '';
    return { ...r, name };
  };

  it('names the image <registry>/<namespace>/apps/<IMAGE_NAME>', () => {
    const r = built({ REGISTRY_TYPE: 'platform', ...PLATFORM_ENV, IMAGE_NAME: 'abhishek3100/python-helloworld' });
    expect(r.status).toBe(0);
    expect(r.name).toBe('registry.example.com/system/apps/abhishek3100/python-helloworld:latest');
  });

  it('refuses an IMAGE_NAME that names its own registry', () => {
    const r = built({ REGISTRY_TYPE: 'platform', ...PLATFORM_ENV, IMAGE_NAME: 'docker.io/acme/app' });
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(/repository path/);
    expect(r.calls).not.toContain('docker build');
  });

  it('leaves other registries\' IMAGE_NAME as given', () => {
    const r = built({ REGISTRY_TYPE: 'dockerhub', IMAGE_NAME: 'acme/app' });
    expect(r.name).toBe('acme/app:latest');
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
