// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Re-running the bring-up against a LIVE cluster (eks startup.sh, ec2
 * startup.sh, a `setup.sh --from-phase` resume) must leave the running
 * platform working. Three things did not:
 *
 *  1. The secrets phase re-applied a bare, label-less namespace. Client-side
 *     apply prunes the labels the workloads phase had applied from
 *     k8s/namespace.yaml, including `istio.io/dataplane-mode: ambient`, so every
 *     pod left the mesh and STRICT mTLS rejected its traffic until a later phase
 *     put the label back — a ~9 min outage on a run that stopped early.
 *  2. eks regenerated the registry token keypair on every run. Both sides mount
 *     it by subPath (never refreshed in a running pod), so the next pod to start
 *     — an autoscaled image-registry — held a key the registry did not trust:
 *     every registry call 401'd and plugin signing returned 500.
 *  3. push-base-images.sh skipped any base whose TAG was already in the
 *     registry, so a rebuilt base (a Node security fix) was never published and
 *     every plugin built FROM it failed the vulnerability gate.
 *
 * These tests run the real shell functions against fake kubectl/docker.
 */

import { spawnSync } from 'child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { K8S_TARGETS, REPO_ROOT, read } from '../src/index.js';

const K8S_RESOURCES = join(REPO_ROOT, 'deploy/bin/k8s-resources.sh');
const FINGERPRINT = join(REPO_ROOT, 'deploy/bin/image-fingerprint.sh');

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pb-rerun-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Writes an executable fake command whose body is a bash script. */
function fake(name: string, body: string): string {
  const path = join(dir, name);
  writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

function bash(script: string, env: Record<string, string> = {}) {
  return spawnSync('bash', ['-c', script], {
    encoding: 'utf-8',
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, ...env },
  });
}

function openssl(args: string[]): string {
  const r = spawnSync('openssl', args, { encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`openssl ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

/** A self-signed RSA keypair like the deploy scripts generate. */
function keypair(name: string): { key: string; crt: string } {
  const key = join(dir, `${name}.key`);
  const crt = join(dir, `${name}.crt`);
  openssl(['genrsa', '-out', key, '2048']);
  openssl(['req', '-x509', '-new', '-key', key, '-days', '1', '-subj', '/CN=test', '-out', crt]);
  return { key: readFileSync(key, 'utf-8'), crt: readFileSync(crt, 'utf-8') };
}

const b64 = (s: string) => Buffer.from(s).toString('base64');

describe('pb_ensure_namespace — create-if-missing, never a re-apply', () => {
  /** A kubectl that logs its argv; `get namespace` succeeds iff NS_EXISTS=1. */
  function kubectl(createBody = 'exit 0') {
    return fake(
      'kubectl',
      `echo "$*" >> "${dir}/calls"
case "$1 $2" in
  "get namespace") [ "\${NS_EXISTS:-0}" = 1 ] ;;
  "create namespace") ${createBody} ;;
  *) echo "unexpected: $*" >&2; exit 9 ;;
esac`,
    );
  }
  const calls = () => (existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf-8').trim().split('\n') : []);
  const run = (env: Record<string, string>) =>
    bash(`. "${K8S_RESOURCES}"; PB_KUBECTL=kubectl; pb_ensure_namespace pipeline-builder`, env);

  it('leaves an existing namespace (and so its labels) untouched', () => {
    kubectl();
    const r = run({ NS_EXISTS: '1' });
    expect(r.status).toBe(0);
    expect(calls()).toEqual(['get namespace pipeline-builder']);
  });

  it('creates a missing namespace', () => {
    kubectl();
    const r = run({ NS_EXISTS: '0' });
    expect(r.status).toBe(0);
    expect(calls()).toEqual(['get namespace pipeline-builder', 'create namespace pipeline-builder']);
  });

  it('accepts losing a create race to another creator', () => {
    // First get: absent. Create: AlreadyExists (someone else won). Second get: present.
    fake(
      'kubectl',
      `echo "$*" >> "${dir}/calls"
case "$1 $2" in
  "get namespace") [ -f "${dir}/created" ] ;;
  "create namespace") touch "${dir}/created"; echo 'AlreadyExists' >&2; exit 1 ;;
esac`,
    );
    const r = run({});
    expect(r.status).toBe(0);
    expect(calls()).toEqual(['get namespace pipeline-builder', 'create namespace pipeline-builder', 'get namespace pipeline-builder']);
  });

  it('fails when the namespace can be neither found nor created', () => {
    kubectl('exit 1');
    expect(run({ NS_EXISTS: '0' }).status).not.toBe(0);
  });

  it.each(K8S_TARGETS.map((t) => [t]))('%s never re-applies a bare namespace', (target) => {
    const scripts = ['bin/setup.sh', 'bin/startup.sh'].filter((s) => existsSync(join(REPO_ROOT, target, s)));
    expect(scripts.length).toBeGreaterThan(0);
    for (const s of scripts) {
      const code = read(`${target}/${s}`)
        .split('\n')
        .filter((l) => !/^\s*#/.test(l))
        .join('\n');
      expect({ script: `${target}/${s}`, bare: /create namespace/.test(code) }).toEqual({
        script: `${target}/${s}`,
        bare: false,
      });
    }
  });
});

describe('pb_registry_keypair — the Secret is the source of truth (eks)', () => {
  const out = () => join(dir, 'out');

  /**
   * A kubectl serving registry-token-secret. GET_NAME_OUT/GET_NAME_RC script
   * `get secret … -o name`; PRIV_B64/PUB_B64 are the stored data.
   */
  function kubectl() {
    return fake(
      'kubectl',
      `case "$*" in
  *"-o name"*) echo "\${GET_NAME_OUT}"; exit "\${GET_NAME_RC}" ;;
  *"jwt-private"*) printf '%s' "\${PRIV_B64}" ;;
  *"jwt-public"*) printf '%s' "\${PUB_B64}" ;;
  *) echo "unexpected: $*" >&2; exit 9 ;;
esac`,
    );
  }
  const run = (env: Record<string, string>) =>
    bash(
      `mkdir -p "${out()}"; . "${K8S_RESOURCES}"; PB_KUBECTL=kubectl; PB_NAMESPACE=pipeline-builder; pb_registry_keypair "${out()}"`,
      env,
    );

  it('reuses the stored pair byte-for-byte on a re-run', () => {
    kubectl();
    const pair = keypair('stored');
    const r = run({ GET_NAME_OUT: 'secret/registry-token-secret', GET_NAME_RC: '0', PRIV_B64: b64(pair.key), PUB_B64: b64(pair.crt) });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('reused');
    expect(readFileSync(join(out(), 'jwt.key'), 'utf-8')).toBe(pair.key);
    expect(readFileSync(join(out(), 'jwt.crt'), 'utf-8')).toBe(pair.crt);
  });

  it('keeps an in-progress rotation bundle (new cert first, outgoing second)', () => {
    kubectl();
    const next = keypair('next');
    const old = keypair('old');
    const bundle = next.crt + old.crt;
    const r = run({ GET_NAME_OUT: 'secret/registry-token-secret', GET_NAME_RC: '0', PRIV_B64: b64(next.key), PUB_B64: b64(bundle) });
    expect(r.status).toBe(0);
    expect(readFileSync(join(out(), 'jwt.crt'), 'utf-8')).toBe(bundle);
  });

  it('generates a matching pair when there is no Secret yet', () => {
    kubectl();
    const r = run({ GET_NAME_OUT: 'Error from server (NotFound): secrets "registry-token-secret" not found', GET_NAME_RC: '1', PRIV_B64: '', PUB_B64: '' });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('generated');
    const keyPub = openssl(['pkey', '-in', join(out(), 'jwt.key'), '-pubout']);
    const crtPub = openssl(['x509', '-in', join(out(), 'jwt.crt'), '-noout', '-pubkey']);
    expect(keyPub).toBe(crtPub);
  });

  it('refuses to replace a Secret whose key does not match its first certificate', () => {
    kubectl();
    const a = keypair('a');
    const b = keypair('b');
    const r = run({ GET_NAME_OUT: 'secret/registry-token-secret', GET_NAME_RC: '0', PRIV_B64: b64(a.key), PUB_B64: b64(b.crt) });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('Not replacing it');
  });

  it('refuses to replace a Secret it cannot read back (empty data)', () => {
    kubectl();
    const r = run({ GET_NAME_OUT: 'secret/registry-token-secret', GET_NAME_RC: '0', PRIV_B64: '', PUB_B64: '' });
    expect(r.status).not.toBe(0);
  });

  it('does not mistake an API error for "no Secret" (which would regenerate)', () => {
    kubectl();
    const r = run({ GET_NAME_OUT: 'Unable to connect to the server: dial tcp: i/o timeout', GET_NAME_RC: '1', PRIV_B64: '', PUB_B64: '' });
    expect(r.status).not.toBe(0);
    expect(existsSync(join(out(), 'jwt.key'))).toBe(false);
  });

  it('eks setup.sh takes the keypair from pb_registry_keypair, never a fresh openssl pair', () => {
    const setup = read('deploy/aws/eks/bin/setup.sh');
    expect(setup).toContain('pb_registry_keypair "$CERT_DIR"');
    expect(setup).not.toMatch(/openssl genrsa/);
  });
});

describe('image fingerprint — local build vs registry copy (push-base-images.sh)', () => {
  const LAYERS = ['sha256:aaa', 'sha256:bbb'];
  const CONFIG = { Env: ['PATH=/opt/node/bin:/usr/bin', 'NODE_HOME=/opt/node'], Cmd: ['bash'], User: '1000:1000', WorkingDir: '', Labels: { b: '2', a: '1' } };

  /** `docker image inspect` output for a local image (Docker's own field set). */
  function dockerInspect(layers: string[], cfg: Record<string, unknown>) {
    const inspect = [{ Id: 'sha256:local-id-differs', RootFS: { Type: 'layers', Layers: layers }, Config: { Hostname: '', AttachStdin: false, Entrypoint: null, ...cfg } }];
    writeFileSync(join(dir, 'inspect.json'), JSON.stringify(inspect));
    fake('docker', `[ "$1 $2" = "image inspect" ] && cat "${dir}/inspect.json"`);
  }
  /** A registry config blob (`crane config`), as one line. */
  const registryConfig = (layers: string[], cfg: Record<string, unknown>) =>
    JSON.stringify({ architecture: 'amd64', os: 'linux', rootfs: { type: 'layers', diff_ids: layers }, config: cfg });

  function fingerprints(local: [string[], Record<string, unknown>], remote: string) {
    dockerInspect(...local);
    writeFileSync(join(dir, 'remote.json'), remote);
    const r = bash(`. "${FINGERPRINT}"; pb_local_image_fingerprint plugin-node-base:1.0; echo "--"; pb_registry_config_fingerprint < "${dir}/remote.json"`);
    expect(r.status).toBe(0);
    const [want, have] = r.stdout.split('--\n').map((x) => x.trim());
    return { want, have };
  }

  it('matches the same content even though Docker and the registry describe it differently', () => {
    // Entrypoint null locally vs absent remotely; label order differs.
    const { want, have } = fingerprints([LAYERS, CONFIG], registryConfig(LAYERS, { ...CONFIG, Labels: { a: '1', b: '2' } }));
    expect(want).not.toBe('');
    expect(want).toBe(have);
  });

  it('differs when a layer changed (a rebuilt base: new Node binary)', () => {
    const { want, have } = fingerprints([LAYERS, CONFIG], registryConfig(['sha256:aaa', 'sha256:old'], CONFIG));
    expect(have).not.toBe('');
    expect(want).not.toBe(have);
  });

  it('differs when only the runtime config changed (an ENV bump)', () => {
    const { want, have } = fingerprints([LAYERS, CONFIG], registryConfig(LAYERS, { ...CONFIG, Env: ['PATH=/usr/bin'] }));
    expect(have).not.toBe('');
    expect(want).not.toBe(have);
  });

  it('is empty (unknown → push) for an unreadable registry config', () => {
    const { want, have } = fingerprints([LAYERS, CONFIG], '');
    expect(want).not.toBe('');
    expect(have).toBe('');
  });

  it('push-base-images.sh skips only on equal, non-empty fingerprints', () => {
    const push = read('deploy/bin/push-base-images.sh');
    expect(push).toContain('. "$SCRIPT_DIR/image-fingerprint.sh"');
    expect(push).toContain('if [ -n "$_want" ] && [ "$_want" = "$_have" ]; then');
    expect(push).not.toContain('already in registry (skipping');
  });
});
