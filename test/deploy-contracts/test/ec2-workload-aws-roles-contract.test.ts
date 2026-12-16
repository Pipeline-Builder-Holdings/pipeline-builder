// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * aws/ec2: ask-agent and pipeline call AWS as their OWN narrow roles, never as
 * the instance role, and neither pod can reach the instance metadata service.
 *
 * WHY. IMDS hands out the WHOLE instance role: kms:Sign on the key that mints
 * every user's session, secretsmanager reads of the admin password, SES, SSM.
 * A pod that reaches IMDS to sign its Bedrock calls hands any foothold in it a
 * superadmin session. eks has no such exposure (Pod Identity gives each pod its
 * own role). On ec2 the same shape is built by hand:
 *
 *   - template.yaml: AskAgentAwsRole (Bedrock) and PipelineAwsRole (Bedrock and
 *     the secret-encryption kms:Decrypt), each trusting ONLY the instance role;
 *     the instance role itself keeps no Bedrock grant.
 *   - deploy/aws/ec2/bin/workload-credentials.sh, on the HOST (which holds the
 *     instance role), assumes each role for one hour and writes the result to a
 *     `<svc>-aws-credentials` Secret: an AWS config file whose profile reads
 *     the credentials with `credential_process`, and the credentials JSON.
 *     startup.sh runs it before the apply; a systemd timer refreshes it every
 *     30 minutes. STS is called in .env's AWS_REGION, up to three times a run.
 *   - the two pods mount that Secret, set AWS_CONFIG_FILE to it and turn the
 *     SDK's IMDS lookup off; their NetworkPolicies do not open
 *     169.254.169.254.
 *
 * The script is EXECUTED here with stub `aws` and `kubectl` on PATH: no real
 * AWS or cluster call is made.
 */
import { spawnSync } from 'child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, it, expect } from '@jest/globals';
import { parseDocument, parseAllDocuments, type Tags } from 'yaml';
import { K8S_TARGETS, REPO_ROOT, read, yamlDocs } from '../src/index.js';

type Doc = Record<string, any>;

const SCRIPT = join(REPO_ROOT, 'deploy/aws/ec2/bin/workload-credentials.sh');
const K8S_RES = join(REPO_ROOT, 'deploy/bin/k8s-resources.sh');
const WORKLOADS = [
  { app: 'ask-agent', key: 'ASK_AGENT_AWS_ROLE_ARN', role: 'AskAgentAwsRole' },
  { app: 'pipeline', key: 'PIPELINE_AWS_ROLE_ARN', role: 'PipelineAwsRole' },
] as const;

const tmpDirs: string[] = [];
afterEach(() => { while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true }); });
const tmp = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); tmpDirs.push(d); return d; };

// ---- The template: two narrow roles; the instance role keeps no Bedrock grant

const CFN_TAGS: Tags = ['Ref', 'Sub', 'If', 'Equals', 'And', 'Or', 'Not', 'Condition', 'GetAtt', 'Select', 'Split', 'Join', 'FindInMap', 'Base64', 'GetAZs', 'ImportValue', 'Cidr']
  .flatMap((n) => [
    { tag: `!${n}`, resolve: (v: unknown) => ({ [n]: v }) },
    { tag: `!${n}`, collection: 'seq' as const, resolve: (v: any) => ({ [n]: v.toJSON() }) },
    { tag: `!${n}`, collection: 'map' as const, resolve: (v: any) => ({ [n]: v.toJSON() }) },
  ]) as Tags;

describe('ec2 template: ask-agent and pipeline get their own roles', () => {
  const tpl = parseDocument(read('deploy/aws/ec2/template.yaml'), { customTags: CFN_TAGS }).toJSON() as Doc;
  const resources = tpl.Resources as Record<string, Doc>;
  const policies = Object.entries(resources).filter(([, r]) => r.Type === 'AWS::IAM::Policy');
  const rolesOf = (p: Doc) => (p.Properties.Roles as Doc[]).map((r) => r.Ref);

  it.each(WORKLOADS)('$role exists, is assumable ONLY by the instance role, for at most an hour', ({ role }) => {
    const r = resources[role]!;
    expect(r).toBeDefined();
    expect(r.Type).toBe('AWS::IAM::Role');
    expect(r.Properties.MaxSessionDuration).toBe(3600);
    expect(r.Properties.ManagedPolicyArns).toBeUndefined();
    expect(r.Properties.Policies).toBeUndefined();
    expect(r.Properties.AssumeRolePolicyDocument.Statement).toEqual([
      { Effect: 'Allow', Principal: { AWS: { GetAtt: 'InstanceRole.Arn' } }, Action: 'sts:AssumeRole' },
    ]);
  });

  it('the Bedrock grant goes to the two workload roles, and never to the instance role', () => {
    const bedrock = policies.filter(([, p]) => JSON.stringify(p.Properties.PolicyDocument).includes('bedrock:'));
    expect(bedrock.map(([id]) => id)).toEqual(['WorkloadBedrockPolicy']);
    const [, policy] = bedrock[0]!;
    expect(policy.Condition).toBe('PlatformModelOn');
    expect(rolesOf(policy).sort()).toEqual(['AskAgentAwsRole', 'PipelineAwsRole']);
  });

  it('the secret-encryption kms:Decrypt reaches pipeline\'s role (pipeline unwraps the runner signing keys)', () => {
    const [, kms] = policies.find(([id]) => id === 'InstanceRoleSecretEncryptionKmsPolicy')!;
    expect(rolesOf(kms)).toContain('PipelineAwsRole');
    expect(rolesOf(kms)).not.toContain('AskAgentAwsRole');
  });

  it('ask-agent\'s role holds nothing but Bedrock', () => {
    const grants = policies.filter(([, p]) => rolesOf(p).includes('AskAgentAwsRole')).map(([id]) => id);
    expect(grants).toEqual(['WorkloadBedrockPolicy']);
  });

  it('the instance role may assume exactly those two roles, nothing wider', () => {
    const assume = policies.filter(([, p]) => JSON.stringify(p.Properties.PolicyDocument).includes('sts:AssumeRole'));
    expect(assume).toHaveLength(1);
    const [, p] = assume[0]!;
    expect(rolesOf(p)).toEqual(['InstanceRole']);
    expect(p.Condition).toBeUndefined();
    expect(p.Properties.PolicyDocument.Statement).toEqual([
      expect.objectContaining({ Effect: 'Allow', Action: 'sts:AssumeRole', Resource: [{ GetAtt: 'AskAgentAwsRole.Arn' }, { GetAtt: 'PipelineAwsRole.Arn' }] }),
    ]);
  });

  it('UserData hands both role ARNs to bootstrap.sh, which persists them to .env', () => {
    const text = read('deploy/aws/ec2/template.yaml');
    const boot = read('deploy/aws/ec2/bin/bootstrap.sh');
    for (const { key, role } of WORKLOADS) {
      expect(text).toContain(`export ${key}="\${${role}.Arn}"`);
      expect(boot).toContain(`_pb_set_env_value "$DEPLOY_DIR/.env" ${key} "\${${key}:?`);
    }
  });
});

// ---- The host script: assume each role, write each Secret ------------------

const STUB_AWS = `#!/usr/bin/env bash
printf '%s\\037' aws "$@" >> "$STUB_LOG"; printf '\\n' >> "$STUB_LOG"
[ -f "$STUB_DIR/aws.err" ] && { cat "$STUB_DIR/aws.err" >&2; exit 254; }
# aws.fail-once: the first call fails (a transient STS error), later ones answer.
[ -f "$STUB_DIR/aws.fail-once" ] && { rm "$STUB_DIR/aws.fail-once"; echo 'An error occurred (Throttling)' >&2; exit 254; }
prev=""; for a in "$@"; do [ "$prev" = --role-arn ] && arn="$a"; prev="$a"; done
cat "$STUB_DIR/\${arn##*/}"
`;
// The retry back-off: recorded, never slept.
const STUB_SLEEP = `#!/usr/bin/env bash
printf '%s\\037' sleep "$@" >> "$STUB_LOG"; printf '\\n' >> "$STUB_LOG"
`;
const STUB_KUBECTL = `#!/usr/bin/env bash
printf '%s\\037' kubectl "$@" >> "$STUB_LOG"; printf '\\n' >> "$STUB_LOG"
cat >> "$STUB_DIR/applied.yaml"
`;

// Credential-shaped values are BUILT here, never written as literals.
const creds = (tag: string) => ({
  AccessKeyId: `ASIA${tag.toUpperCase().padEnd(16, 'X')}`,
  SecretAccessKey: `${tag}${'s'.repeat(40 - tag.length)}`,
  SessionToken: `${tag}${'t'.repeat(120)}`,
  Expiration: '2026-12-16T13:00:00+00:00',
});
const ARN = (name: string) => `arn:aws:iam::123456789012:role/${name}`;
const ROLE_ENV = `AWS_REGION=eu-west-2\nASK_AGENT_AWS_ROLE_ARN=${ARN('pb-ask-agent')}\nPIPELINE_AWS_ROLE_ARN=${ARN('pb-pipeline')}\n`;

interface Run { status: number | null; stderr: string; calls: string[][]; applied: Doc[] }

function runScript(env: string, opts: { awsFails?: boolean; awsFailsOnce?: boolean } = {}): Run {
  const dir = tmp('workload-creds-');
  const bin = join(dir, 'bin'); const stubs = join(dir, 'stubs');
  mkdirSync(bin); mkdirSync(stubs);
  writeFileSync(join(bin, 'aws'), STUB_AWS); chmodSync(join(bin, 'aws'), 0o755);
  writeFileSync(join(bin, 'kubectl'), STUB_KUBECTL); chmodSync(join(bin, 'kubectl'), 0o755);
  writeFileSync(join(bin, 'sleep'), STUB_SLEEP); chmodSync(join(bin, 'sleep'), 0o755);
  for (const name of ['pb-ask-agent', 'pb-pipeline']) {
    const c = creds(name === 'pb-ask-agent' ? 'ask' : 'pipe');
    writeFileSync(join(stubs, name), `${c.AccessKeyId}\t${c.SecretAccessKey}\t${c.SessionToken}\t${c.Expiration}\n`);
  }
  if (opts.awsFailsOnce) writeFileSync(join(stubs, 'aws.fail-once'), '');
  if (opts.awsFails) writeFileSync(join(stubs, 'aws.err'), 'An error occurred (AccessDenied) when calling the AssumeRole operation');
  writeFileSync(join(dir, '.env'), env);
  const log = join(dir, 'calls'); writeFileSync(log, '');
  const r = spawnSync('bash', [SCRIPT, join(dir, '.env')], {
    encoding: 'utf-8',
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, STUB_LOG: log, STUB_DIR: stubs },
  });
  const calls = readFileSync(log, 'utf-8').split('\n').filter(Boolean).map((l) => l.split('\x1f').slice(0, -1));
  let applied: Doc[] = [];
  try { applied = parseAllDocuments(readFileSync(join(stubs, 'applied.yaml'), 'utf-8')).map((d) => d.toJSON()).filter(Boolean); } catch { /* nothing applied */ }
  return { status: r.status, stderr: r.stderr, calls, applied };
}

const b64 = (s: string) => Buffer.from(s, 'base64').toString('utf-8');
const argOf = (c: string[], flag: string) => c[c.indexOf(flag) + 1];

describe('workload-credentials.sh: one-hour credentials per workload role, in a Secret', () => {
  it('assumes each role for an hour and writes <svc>-aws-credentials with a credential_process profile', () => {
    const run = runScript(ROLE_ENV);
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    const assumes = run.calls.filter((c) => c[0] === 'aws');
    expect(assumes.map((c) => [c[1], c[2], argOf(c, '--role-arn'), argOf(c, '--duration-seconds')])).toEqual([
      ['sts', 'assume-role', ARN('pb-ask-agent'), '3600'],
      ['sts', 'assume-role', ARN('pb-pipeline'), '3600'],
    ]);
    expect(assumes.map((c) => argOf(c, '--role-session-name'))).toEqual(['pipeline-builder-ask-agent', 'pipeline-builder-pipeline']);
    // The deploy region's own STS endpoint, never the CLI's guess: the host's
    // root profile has no region of its own.
    expect(assumes.map((c) => argOf(c, '--region'))).toEqual(['eu-west-2', 'eu-west-2']);

    expect(run.applied.map((d) => [d.kind, d.metadata.name, d.metadata.namespace])).toEqual([
      ['Secret', 'ask-agent-aws-credentials', 'pipeline-builder'],
      ['Secret', 'pipeline-aws-credentials', 'pipeline-builder'],
    ]);
    for (const [i, tag] of [[0, 'ask'], [1, 'pipe']] as const) {
      const s = run.applied[i]!;
      expect(Object.keys(s.data).sort()).toEqual(['config', 'credentials.json']);
      expect(b64(s.data.config)).toBe('[default]\ncredential_process = cat /var/run/pb-aws/credentials.json\n');
      // The roles are not crossed: each Secret carries ITS role's credentials.
      expect(JSON.parse(b64(s.data['credentials.json']))).toEqual({ Version: 1, ...creds(tag) });
    }
  });

  it('applies through kubectl in one call, reading the manifests from stdin (no credential file on disk)', () => {
    const run = runScript(ROLE_ENV);
    const kc = run.calls.filter((c) => c[0] === 'kubectl');
    expect(kc).toEqual([['kubectl', 'apply', '-f', '-']]);
  });

  it.each(WORKLOADS)('refuses an .env with no $key, and applies nothing', ({ key }) => {
    const run = runScript(ROLE_ENV.split('\n').filter((l) => !l.startsWith(`${key}=`)).join('\n'));
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain(key);
    expect(run.calls.filter((c) => c[0] === 'kubectl')).toEqual([]);
  });

  it('refuses a value that is not an IAM role ARN', () => {
    const run = runScript(ROLE_ENV.replace(ARN('pb-pipeline'), 'pb-pipeline; rm -rf /'));
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain('PIPELINE_AWS_ROLE_ARN');
    expect(run.calls).toEqual([]);
  });

  it('refuses an .env with no AWS_REGION (or a malformed one), and calls nothing', () => {
    for (const env of [ROLE_ENV.replace('AWS_REGION=eu-west-2\n', ''), ROLE_ENV.replace('eu-west-2', 'eu west 2')]) {
      const run = runScript(env);
      expect(run.status).not.toBe(0);
      expect(run.stderr).toContain('AWS_REGION');
      expect(run.calls).toEqual([]);
    }
  });

  it('a failed assume-role is retried, three attempts in all, then applies NOTHING (the old credentials stay valid until they expire)', () => {
    const run = runScript(ROLE_ENV, { awsFails: true });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain('AssumeRole');
    expect(run.calls.filter((c) => c[0] === 'aws')).toHaveLength(3);
    expect(run.calls.filter((c) => c[0] === 'sleep')).toHaveLength(2);
    expect(run.calls.filter((c) => c[0] === 'kubectl')).toEqual([]);
  });

  it('a transient STS failure is absorbed by the retry: both Secrets are still written', () => {
    const run = runScript(ROLE_ENV, { awsFailsOnce: true });
    expect(run.status).toBe(0);
    expect(run.calls.filter((c) => c[0] === 'aws').map((c) => argOf(c, '--role-arn'))).toEqual([ARN('pb-ask-agent'), ARN('pb-ask-agent'), ARN('pb-pipeline')]);
    expect(run.applied.map((d) => d.metadata.name)).toEqual(['ask-agent-aws-credentials', 'pipeline-aws-credentials']);
  });
});

describe('ec2 wiring: written before the apply, refreshed by a host timer', () => {
  it('startup.sh writes the Secrets before pb_apply_manifests (the pods mount them)', () => {
    const s = read('deploy/aws/ec2/bin/startup.sh');
    expect(s).toContain('. "$SCRIPT_DIR/workload-credentials.sh"');
    const call = s.indexOf('pb_workload_aws_credentials "$ENV_FILE"');
    expect(call).toBeGreaterThan(-1);
    expect(call).toBeLessThan(s.indexOf('pb_apply_manifests "$K8S_DIR"'));
  });

  it('bootstrap.sh installs and starts a 30-minute refresh timer (credentials last an hour)', () => {
    const b = read('deploy/aws/ec2/bin/bootstrap.sh');
    expect(b).toContain('/etc/systemd/system/pipeline-workload-credentials.service');
    expect(b).toContain('/etc/systemd/system/pipeline-workload-credentials.timer');
    expect(b).toMatch(/ExecStart=\/usr\/bin\/env bash \$\{INSTALL_DIR\}\/deploy\/aws\/ec2\/bin\/workload-credentials\.sh/);
    expect(b).toMatch(/^OnUnitActiveSec=30min$/m);
    // A run that still fails after its own retries is tried again within
    // minutes, not at the next tick half an hour later (by which time the pods'
    // credentials may be minutes from expiry).
    expect(b).toMatch(/^Restart=on-failure$/m);
    expect(b).toMatch(/^RestartSec=5min$/m);
    expect(b).toContain('systemctl enable --now pipeline-workload-credentials.timer');
  });

  it('pb_split_app_env keeps the role ARNs out of every pod', () => {
    const dir = tmp('split-');
    writeFileSync(join(dir, 'in'), `${ROLE_ENV}KEEP_ME=1\n`);
    const r = spawnSync('bash', ['-c', `. "${K8S_RES}" && pb_split_app_env "${dir}/in" "${dir}/cfg" "${dir}/sec"`], { encoding: 'utf-8' });
    expect(r.status).toBe(0);
    const both = readFileSync(join(dir, 'cfg'), 'utf-8') + readFileSync(join(dir, 'sec'), 'utf-8');
    expect(both).toContain('KEEP_ME=1');
    expect(both).not.toMatch(/_AWS_ROLE_ARN/);
  });
});

// ---- The pods: credentials from the Secret, IMDS off and unreachable --------

const deployment = (target: string, app: string) => yamlDocs<Doc>(`${target}/k8s/${app}.yaml`).find((d) => d.kind === 'Deployment')!;

// NetworkPolicies are ADDITIVE: the pod reaches IMDS if ANY egress rule of ANY
// policy selecting it (by its real pod labels, any selector form, `{}`
// included) admits 169.254.169.254:80 — a port-less rule, a rule with no `to`,
// or a CIDR that contains the address without excepting it.
const IMDS = '169.254.169.254';
const ipv4 = (a: string) => a.split('.').reduce((n, o) => n * 256 + Number(o), 0);
const inCidr = (addr: string, cidr: string) => {
  const [base, len] = cidr.split('/');
  if (!base!.includes('.')) return false;
  const span = 2 ** (32 - Number(len ?? 32));
  const start = Math.floor(ipv4(base!) / span) * span;
  return ipv4(addr) >= start && ipv4(addr) < start + span;
};
const selects = (sel: Doc | undefined, labels: Record<string, string>) =>
  Object.entries(sel?.matchLabels ?? {}).every(([k, v]) => labels[k] === v)
  && (sel?.matchExpressions ?? []).every((e: Doc) => ({
    In: () => e.values.includes(labels[e.key]),
    NotIn: () => !e.values.includes(labels[e.key]),
    Exists: () => labels[e.key] !== undefined,
    DoesNotExist: () => labels[e.key] === undefined,
  } as Record<string, () => boolean>)[e.operator]!());
const reachesImds = (target: string, app: string) => {
  const labels = deployment(target, app).spec.template.metadata.labels as Record<string, string>;
  return yamlDocs<Doc>(`${target}/k8s/networkpolicy.yaml`)
    .filter((d) => d.kind === 'NetworkPolicy' && (d.spec.policyTypes ?? []).includes('Egress') && selects(d.spec.podSelector, labels))
    .flatMap((d) => d.spec.egress ?? [])
    .some((r: Doc) =>
      (!r.ports || r.ports.some((p: Doc) => p.port === 80 || (p.endPort && p.port <= 80 && p.endPort >= 80)))
      && (!r.to || r.to.some((t: Doc) => t.ipBlock && inCidr(IMDS, t.ipBlock.cidr) && !(t.ipBlock.except ?? []).some((e: string) => inCidr(IMDS, e)))));
};

describe('ec2 pods: ask-agent and pipeline read their role from the Secret', () => {
  it.each(WORKLOADS)('$app mounts $app-aws-credentials and points the SDK at it, with IMDS off', ({ app }) => {
    const spec = deployment('deploy/aws/ec2', app).spec.template.spec;
    const vol = spec.volumes.find((v: Doc) => v.secret?.secretName === `${app}-aws-credentials`);
    expect(vol).toBeDefined();
    expect(vol.secret.optional).toBeUndefined();
    const c = spec.containers.find((x: Doc) => x.name === app);
    expect(c.volumeMounts).toContainEqual({ name: vol.name, mountPath: '/var/run/pb-aws', readOnly: true });
    expect(c.env).toContainEqual({ name: 'AWS_CONFIG_FILE', value: '/var/run/pb-aws/config' });
    expect(c.env).toContainEqual({ name: 'AWS_EC2_METADATA_DISABLED', value: 'true' });
  });

  it.each(K8S_TARGETS.flatMap((t) => ['ask-agent', 'pipeline', 'plugin'].map((a) => [t, a])))('%s: %s never reaches IMDS', (target, app) => {
    expect(reachesImds(target, app)).toBe(false);
  });

  it('the check is not vacuous: it sees platform\'s own IMDS rule on ec2 (kms:Sign as the instance role)', () => {
    expect(reachesImds('deploy/aws/ec2', 'platform')).toBe(true);
  });
});
