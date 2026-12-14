// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The AI services keep the self-hosted model as their default and only failover
 * target until an operator deliberately switches them — and repository data never
 * goes to a provider nobody chose.
 *
 * Why this is a contract and not just config: ai-core registers the self-hosted
 * provider FIRST and Bedrock only on an explicit opt-in (AI_BEDROCK_PROFILES or
 * BEDROCK_ENABLED) plus a credential source. On aws/eks, setup.sh phase 5 grants
 * the opt-in's profiles to pipeline, plugin and ask-agent; those three pin
 * AI_DEFAULT_PROVIDER / AI_DEFAULT_MODEL / AI_FAILOVER_PROVIDERS in their
 * manifests so the default and the failover chain stay explicit (the dashboard's
 * pickers follow the default). aws/ec2 has NO Bedrock grant — its bootstrap /
 * startup refuse the opt-in — but keeps the pins, which also stop failover to a
 * platform API key in .env.
 *
 * LEAN=1 … ask-model (ec2 only; eks has no LEAN) removes the self-hosted model,
 * so the filter must strip the pins naming it — left in, they name a provider
 * that no longer exists and every AI call fails with "AI_DEFAULT_PROVIDER … not
 * configured".
 *
 * The phase-5 grant (deploy/aws/eks/bin/bedrock-grant.sh) is EXECUTED here with a
 * stub `aws` on PATH — no real AWS call is made.
 */
import { spawnSync } from 'child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, it, expect } from '@jest/globals';
import { parseAllDocuments, parseDocument } from 'yaml';
import { REPO_ROOT, read, yamlDocs } from '../src/index.js';

type Env = { name: string; value?: string };
type Container = { name: string; env?: Env[] };
type Doc = {
  kind?: string;
  metadata?: { name?: string };
  spec?: { template?: { spec?: { serviceAccountName?: string; containers?: Container[] } } };
};

const AWS_TARGETS = ['deploy/aws/eks', 'deploy/aws/ec2'] as const;
const LIB = join(REPO_ROOT, 'deploy/aws/eks/bin/bedrock-grant.sh');
const COMMON = join(REPO_ROOT, 'deploy/bin/common.sh');
const SETUP = read('deploy/aws/eks/bin/setup.sh');
const readIf = (rel: string) => (existsSync(join(REPO_ROOT, rel)) ? read(rel) : '');

/** The env of the service's own container in its Deployment. */
function envOf(docs: Doc[], service: string): Env[] {
  const dep = docs.find((d) => d.kind === 'Deployment' && d.metadata?.name === service);
  const container = dep?.spec?.template?.spec?.containers?.find((c) => c.name === service);
  if (!container) throw new Error(`no ${service} container in its Deployment`);
  return container.env ?? [];
}

const valueOf = (env: Env[], name: string) => env.find((e) => e.name === name)?.value;

/** Every file under a directory, recursively. */
function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]);
}

/** Services whose OWN source imports ai-core — derived, not hand-kept. */
function aiCoreServices(): string[] {
  const dirs: [string, string][] = [
    ...readdirSync(join(REPO_ROOT, 'api'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e): [string, string] => ['api', e.name]),
    ['', 'platform'],
  ];
  return dirs
    .filter(([parent, name]) => walk(join(REPO_ROOT, parent, name, 'src'))
      .some((f) => f.endsWith('.ts') && readFileSync(f, 'utf-8').includes("from '@pipeline-builder/ai-core'")))
    .map(([, name]) => name)
    .sort();
}

/** PB_BEDROCK_SAS, as the lib declares it (the grant's service accounts). */
function bedrockSas(): string[] {
  const m = readIf('deploy/aws/eks/bin/bedrock-grant.sh').match(/^PB_BEDROCK_SAS="([^"]+)"$/m);
  return m ? m[1]!.split(/\s+/) : ['pipeline', 'plugin', 'ask-agent'];
}

/** The service accounts eks setup.sh (and the Bedrock lib) grant a Pod Identity role to. */
function grantedServiceAccounts(): Set<string> {
  const sas = new Set<string>();
  for (const m of SETUP.matchAll(/^\s*grant_pod_identity ([a-z][a-z-]*) /gm)) sas.add(m[1]!);
  for (const m of SETUP.matchAll(/for _sa in ([a-z -]+); do\n([\s\S]*?)\n\s*done/g)) {
    if (/grant_pod_identity "\$_sa"/.test(m[2]!)) m[1]!.trim().split(/\s+/).forEach((s) => sas.add(s));
  }
  bedrockSas().forEach((s) => sas.add(s));
  return sas;
}

/** serviceAccountName → Deployment name, across a target's manifests. */
function deploymentsBySa(target: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const f of readdirSync(join(REPO_ROOT, target, 'k8s')).filter((n) => n.endsWith('.yaml'))) {
    for (const d of yamlDocs<Doc>(`${target}/k8s/${f}`)) {
      const sa = d.spec?.template?.spec?.serviceAccountName;
      if (d.kind === 'Deployment' && sa && d.metadata?.name) map.set(sa, d.metadata.name);
    }
  }
  return map;
}

/** The self-hosted pin every AI service ships with. */
const SELF_HOSTED_PIN = { provider: 'openai-compatible', model: '' } as const;

/**
 * Ask's pin on aws/eks. Switching Ask to Bedrock (docs/aws-deployment.md,
 * "Switch Ask to Bedrock") is the ask-agent.yaml edit plus THIS one line, e.g.
 * `{ provider: 'amazon-bedrock', model: 'us.anthropic.claude-haiku-5-5' }`.
 * aws/ec2 has no Bedrock path, so it always keeps the self-hosted pin.
 */
const EKS_ASK_PIN: { provider: string; model: string } = SELF_HOSTED_PIN;

const expectedPin = (target: string, service: string) =>
  (target === 'deploy/aws/eks' && service === 'ask-agent' ? EKS_ASK_PIN : SELF_HOSTED_PIN);

function expectPinned(target: string, service: string) {
  const env = envOf(yamlDocs<Doc>(`${target}/k8s/${service}.yaml`), service);
  const pin = expectedPin(target, service);
  // Guards a vacuous pass: the pins only mean something next to the provider they
  // name — and a service moved off the self-hosted model drops its endpoint.
  expect(valueOf(env, 'OPENAI_COMPATIBLE_BASE_URL'))
    .toBe(pin.provider === SELF_HOSTED_PIN.provider ? 'http://ask-model:11434/v1' : undefined);
  expect(valueOf(env, 'AI_DEFAULT_PROVIDER')).toBe(pin.provider);
  expect(valueOf(env, 'AI_FAILOVER_PROVIDERS')).toBe(pin.provider);
  expect(valueOf(env, 'AI_DEFAULT_MODEL')).toBe(pin.model);
  // LEAN strips the model pin as "the entry after a stripped default": keep them adjacent.
  const names = env.map((e) => e.name);
  expect(names.indexOf('AI_DEFAULT_MODEL')).toBe(names.indexOf('AI_DEFAULT_PROVIDER') + 1);
}

describe('which services run ai-core, and which of them get an AWS role', () => {
  const services = aiCoreServices();

  it('the derived ai-core service list is non-vacuous and every one is deployed on both AWS targets', () => {
    expect(services).toEqual(expect.arrayContaining(bedrockSas()));
    for (const target of AWS_TARGETS) {
      for (const s of services) expect(() => envOf(yamlDocs<Doc>(`${target}/k8s/${s}.yaml`), s)).not.toThrow();
    }
  });

  it('every service account eks setup.sh grants a role to that runs ai-core carries the pins', () => {
    const bySa = deploymentsBySa('deploy/aws/eks');
    const granted = [...grantedServiceAccounts()];
    expect(granted).toEqual(expect.arrayContaining(['platform', ...bedrockSas()])); // guards the parser
    const aiGranted = granted.filter((sa) => services.includes(bySa.get(sa) ?? ''));
    expect(aiGranted.sort()).toEqual([...bedrockSas()].sort());
    for (const sa of aiGranted) expectPinned('deploy/aws/eks', bySa.get(sa)!);
  });

  it.each(AWS_TARGETS)('%s: the Bedrock service accounts pin default, model and failover to the self-hosted provider', (target) => {
    for (const s of bedrockSas()) expectPinned(target, s);
  });

  it('docker compose gives every ai-core service the shared AI env (message included)', () => {
    const compose = parseDocument(read('deploy/local/docker/docker-compose.yml'), { merge: true }).toJSON() as
      { services: Record<string, { environment?: Record<string, unknown> }> };
    for (const s of services) {
      expect([s, Object.keys(compose.services[s]?.environment ?? {})])
        .toEqual([s, expect.arrayContaining(['AI_BEDROCK_PROFILES', 'AI_DEFAULT_PROVIDER', 'AI_FAILOVER_PROVIDERS'])]);
    }
  });
});

describe('LEAN=1 … ask-model (ec2) strips the pins with the self-hosted model', () => {
  const EC2 = 'deploy/aws/ec2/k8s';
  const leanText = (text: string, args = '1 ask-model'): string => {
    const script = join(REPO_ROOT, 'deploy/bin/k8s-resources.sh');
    const r = spawnSync('bash', ['-c', `. "${script}" >/dev/null 2>&1; pb_lean_filter ${args}`], { encoding: 'utf-8', input: text });
    expect(r.status).toBe(0);
    expect(parseAllDocuments(r.stdout).flatMap((d) => d.errors.map((e) => e.message))).toEqual([]);
    return r.stdout;
  };
  const envAfter = (text: string, service: string, args?: string) =>
    envOf(parseAllDocuments(leanText(text, args)).map((d) => d.toJSON() as Doc).filter(Boolean), service);
  const pipelineYaml = () => read(`${EC2}/pipeline.yaml`);

  it.each(bedrockSas())('%s: all four go, and the result still parses', (service) => {
    const names = envAfter(read(`${EC2}/${service}.yaml`), service).map((e) => e.name);
    for (const n of ['OPENAI_COMPATIBLE_BASE_URL', 'AI_DEFAULT_PROVIDER', 'AI_DEFAULT_MODEL', 'AI_FAILOVER_PROVIDERS']) {
      expect(names).not.toContain(n);
    }
  });

  it('matches the provider id case-insensitively, as ai-core does', () => {
    const text = pipelineYaml().replaceAll('value: "openai-compatible"', 'value: "OpenAI-Compatible"');
    expect(text).toContain('"OpenAI-Compatible"'); // guards a vacuous pass
    const names = envAfter(text, 'pipeline').map((e) => e.name);
    expect(names).not.toContain('AI_DEFAULT_PROVIDER');
    expect(names).not.toContain('AI_DEFAULT_MODEL');
    expect(names).not.toContain('AI_FAILOVER_PROVIDERS');
  });

  it('REGRESSION: keeps an operator\'s pin to ANOTHER provider, with its model — LEAN must not reopen the implicit default', () => {
    const text = pipelineYaml()
      .replaceAll('value: "openai-compatible"', 'value: "amazon-bedrock"')
      .replace(/(- name: AI_DEFAULT_MODEL\n\s+value: )""/, '$1"us.anthropic.claude-haiku-5-5"');
    const env = envAfter(text, 'pipeline');
    expect(valueOf(env, 'AI_DEFAULT_PROVIDER')).toBe('amazon-bedrock');
    expect(valueOf(env, 'AI_DEFAULT_MODEL')).toBe('us.anthropic.claude-haiku-5-5');
    expect(valueOf(env, 'AI_FAILOVER_PROVIDERS')).toBe('amazon-bedrock');
    expect(env.map((e) => e.name)).not.toContain('OPENAI_COMPATIBLE_BASE_URL');
  });

  it('keeps a multi-provider failover chain (dropping it would widen failover), and drops the default with its model', () => {
    const text = pipelineYaml().replace(
      /(- name: AI_FAILOVER_PROVIDERS\n\s+value: )"openai-compatible"/, '$1"openai-compatible,anthropic"');
    expect(text).toContain('"openai-compatible,anthropic"'); // guards a vacuous pass
    const env = envAfter(text, 'pipeline');
    expect(valueOf(env, 'AI_FAILOVER_PROVIDERS')).toBe('openai-compatible,anthropic');
    expect(env.map((e) => e.name)).not.toContain('AI_DEFAULT_PROVIDER');
    expect(env.map((e) => e.name)).not.toContain('AI_DEFAULT_MODEL');
  });

  it.each(bedrockSas())('%s: kept when ask-model is not dropped', (service) => {
    const env = envAfter(read(`${EC2}/${service}.yaml`), service, '0');
    expect(valueOf(env, 'AI_DEFAULT_PROVIDER')).toBe(SELF_HOSTED_PIN.provider);
    expect(valueOf(env, 'AI_DEFAULT_MODEL')).toBe(SELF_HOSTED_PIN.model);
    expect(valueOf(env, 'AI_FAILOVER_PROVIDERS')).toBe(SELF_HOSTED_PIN.provider);
  });
});

// ---- The phase-5 Bedrock grant, executed against a stub `aws` ---------------

const STUB_AWS = `#!/usr/bin/env bash
{ printf '%s\\037' "$@"; printf '\\n'; } >> "$STUB_LOG"
key="$1_$2"
if [ "$key" = bedrock_get-inference-profile ]; then
  prev=""; for a in "$@"; do [ "$prev" = --inference-profile-identifier ] && key="\${key}_\${a//\\//_}"; prev="$a"; done
fi
f="$STUB_DIR/$key"
if [ -f "$f.err" ]; then cat "$f.err" >&2; exit 254; fi
[ -f "$f" ] && cat "$f"
exit 0
`;

interface Run { status: number | null; stdout: string; stderr: string; calls: string[][] }

const tmpDirs: string[] = [];
afterEach(() => { while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true }); });

/**
 * Run pb_aws_identity + pb_bedrock_phase5 with a stub aws whose responses are
 * `fixtures` (file name `<service>_<op>[_<profile id>]`, `.err` = fail with that
 * stderr). `env` is the .env; `k8s` overrides manifests in a copy of eks k8s/.
 */
function runPhase5(opts: { env: string; fixtures: Record<string, string>; k8s?: Record<string, string>; shell?: string }): Run {
  const dir = mkdtempSync(join(tmpdir(), 'bedrock-grant-'));
  tmpDirs.push(dir);
  const bin = join(dir, 'bin'); const stubs = join(dir, 'stubs'); const k8s = join(dir, 'k8s');
  mkdirSync(bin); mkdirSync(stubs);
  cpSync(join(REPO_ROOT, 'deploy/aws/eks/k8s'), k8s, { recursive: true });
  for (const [name, text] of Object.entries(opts.k8s ?? {})) writeFileSync(join(k8s, name), text);
  writeFileSync(join(bin, 'aws'), STUB_AWS); chmodSync(join(bin, 'aws'), 0o755);
  const fixtures = { 'sts_get-caller-identity': '123456789012\tarn:aws:iam::123456789012:user/operator', ...opts.fixtures };
  for (const [name, text] of Object.entries(fixtures)) writeFileSync(join(stubs, name), text);
  writeFileSync(join(dir, '.env'), opts.env);
  const log = join(dir, 'calls.jsonl'); writeFileSync(log, '');
  const script = `
    . "${COMMON}" >/dev/null 2>&1
    set -euo pipefail
    . "${LIB}"
    associate_pod_identity() { { printf '%s\\037' ASSOC "$@"; printf '\\n'; } >> "$STUB_LOG"; }
    ENV_FILE="${dir}/.env" K8S_DIR="${k8s}" CLUSTER_NAME=pb REGION=us-east-1
    ACCOUNT_ID="" AWS_PARTITION=""
    ${opts.shell ?? ''}
    pb_aws_identity
    pb_bedrock_phase5
  `;
  const r = spawnSync('bash', ['-c', script], {
    encoding: 'utf-8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_LOG: log, STUB_DIR: stubs },
  });
  const calls = readFileSync(log, 'utf-8').split('\n').filter(Boolean).map((l) => l.split('\x1f').slice(0, -1)); // one call per line, args \x1f-terminated
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls };
}

const PROFILE = 'us.anthropic.claude-haiku-5-5';
const profileDesc = (partition = 'aws', region = 'us-west-2') => JSON.stringify({
  arn: `arn:${partition}:bedrock:${region}:123456789012:inference-profile/${PROFILE}`,
  models: ['us-east-1', 'us-east-2', 'us-west-2'].map((r) => `arn:${partition}:bedrock:${r}::foundation-model/anthropic.claude-haiku-5-5`),
});
const ENV = `AWS_REGION=us-west-2\nAI_BEDROCK_PROFILES=${PROFILE}\n`;
const op = (c: string[]) => `${c[0]} ${c[1]}`;
const argOf = (c: string[], flag: string) => c[c.indexOf(flag) + 1];
const callsOf = (run: Run, name: string) => run.calls.filter((c) => op(c) === name);

/** The policy the lib builds for profileDesc() — what a "current" live version holds. */
function expectedDoc(partition = 'aws', region = 'us-west-2') {
  const d = JSON.parse(profileDesc(partition, region)) as { arn: string; models: string[] };
  const actions = ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'];
  return {
    Version: '2012-10-17',
    Statement: [
      { Sid: 'InvokeThroughProfiles', Effect: 'Allow', Action: actions, Resource: [d.arn] },
      {
        Sid: 'ModelsBehindProfilesOnly',
        Effect: 'Allow',
        Action: actions,
        Resource: [...d.models].sort(),
        Condition: { StringLike: { 'bedrock:InferenceProfileArn': [d.arn] } },
      },
    ],
  };
}

describe('eks setup.sh phase 5: the Bedrock grant (executed)', () => {
  it('creates one scoped policy per service account, with the partition from the caller ARN and the region from .env', () => {
    const run = runPhase5({
      env: ENV,
      fixtures: {
        'sts_get-caller-identity': '123456789012\tarn:aws-us-gov:iam::123456789012:user/operator',
        [`bedrock_get-inference-profile_${PROFILE}`]: profileDesc('aws-us-gov'),
        'iam_get-policy.err': 'An error occurred (NoSuchEntity) when calling the GetPolicy operation: Policy not found',
      },
    });
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    // .env's AWS_REGION (where the services call Bedrock), not setup's --region.
    expect(callsOf(run, 'bedrock get-inference-profile').map((c) => argOf(c, '--region'))).toEqual(['us-west-2']);
    const created = callsOf(run, 'iam create-policy');
    expect(created.map((c) => argOf(c, '--policy-name'))).toEqual(bedrockSas().map((s) => `pb-eks-bedrock-${s}`));
    expect(JSON.parse(argOf(created[0]!, '--policy-document')!)).toEqual(expectedDoc('aws-us-gov'));
    const assoc = run.calls.filter((c) => c[0] === 'ASSOC');
    expect(assoc).toEqual(bedrockSas().map((s) => ['ASSOC', s, `arn:aws-us-gov:iam::123456789012:policy/pb-eks-bedrock-${s}`]));
    expect(run.calls.flat().join(' ')).not.toMatch(/arn:aws:iam/);
  });

  it('grants only invoke actions, the models only THROUGH the profiles, and no Marketplace permission', () => {
    const run = runPhase5({
      env: ENV,
      fixtures: { [`bedrock_get-inference-profile_${PROFILE}`]: profileDesc(), 'iam_get-policy.err': '(NoSuchEntity)' },
    });
    expect(run.status).toBe(0);
    const doc = JSON.parse(argOf(callsOf(run, 'iam create-policy')[0]!, '--policy-document')!) as ReturnType<typeof expectedDoc>;
    const actions = new Set(doc.Statement.flatMap((s) => s.Action));
    expect(actions).toEqual(new Set(['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream']));
    expect(doc.Statement[1]!.Condition).toEqual({ StringLike: { 'bedrock:InferenceProfileArn': [JSON.parse(profileDesc()).arn] } });
    expect(JSON.stringify(doc)).not.toMatch(/aws-marketplace:|bedrock:\*|"Resource":"\*"/);
  });

  it('leaves a current policy alone (compare path)', () => {
    const run = runPhase5({
      env: ENV,
      fixtures: {
        [`bedrock_get-inference-profile_${PROFILE}`]: profileDesc(),
        'iam_get-policy': 'v3',
        'iam_get-policy-version': JSON.stringify(expectedDoc()),
      },
    });
    expect(run.status).toBe(0);
    expect(run.stdout.match(/is current/g)).toHaveLength(3);
    expect(callsOf(run, 'iam create-policy-version')).toEqual([]);
    expect(callsOf(run, 'iam create-policy')).toEqual([]);
  });

  it('UPDATES a changed policy, dropping the oldest version at exactly the 5-version limit', () => {
    const run = runPhase5({
      env: ENV,
      fixtures: {
        [`bedrock_get-inference-profile_${PROFILE}`]: profileDesc(),
        'iam_get-policy': 'v5',
        'iam_get-policy-version': JSON.stringify({ Version: '2012-10-17', Statement: [] }),
        'iam_list-policy-versions': 'v1\tv2\tv3\tv4', // + the default v5 = IAM's 5
      },
    });
    expect(run.status).toBe(0);
    expect(callsOf(run, 'iam delete-policy-version').map((c) => argOf(c, '--version-id'))).toEqual(['v1', 'v1', 'v1']);
    const updated = callsOf(run, 'iam create-policy-version');
    expect(updated).toHaveLength(3);
    expect(updated.every((c) => c.includes('--set-as-default'))).toBe(true);
    expect(JSON.parse(argOf(updated[0]!, '--policy-document')!)).toEqual(expectedDoc());
    // The delete precedes the create, per policy.
    const order = run.calls.map(op).filter((o) => o === 'iam delete-policy-version' || o === 'iam create-policy-version');
    expect(order).toEqual(Array(3).fill(['iam delete-policy-version', 'iam create-policy-version']).flat());
  });

  it('does not delete a version below the limit', () => {
    const run = runPhase5({
      env: ENV,
      fixtures: {
        [`bedrock_get-inference-profile_${PROFILE}`]: profileDesc(),
        'iam_get-policy': 'v4',
        'iam_get-policy-version': '{}',
        'iam_list-policy-versions': 'v1\tv2\tv3',
      },
    });
    expect(run.status).toBe(0);
    expect(callsOf(run, 'iam delete-policy-version')).toEqual([]);
    expect(callsOf(run, 'iam create-policy-version')).toHaveLength(3);
  });

  it.each(['global.anthropic.claude-haiku-5-5', 'arn:aws:bedrock:us-east-1:123456789012:inference-profile/global.anthropic.claude-haiku-5-5'])(
    'refuses a global profile (%s) before calling AWS for it', (id) => {
      const run = runPhase5({ env: `AWS_REGION=us-east-1\nAI_BEDROCK_PROFILES=${id}\n`, fixtures: {} });
      expect(run.status).not.toBe(0);
      expect(run.stderr).toMatch(/global inference profile/);
      expect(callsOf(run, 'bedrock get-inference-profile')).toEqual([]);
      expect(callsOf(run, 'iam create-policy')).toEqual([]);
    });

  it('refuses a profile whose models resolve with no region (global routing under another name)', () => {
    const run = runPhase5({
      env: ENV,
      fixtures: {
        [`bedrock_get-inference-profile_${PROFILE}`]: JSON.stringify({
          arn: `arn:aws:bedrock:us-west-2:123456789012:inference-profile/${PROFILE}`,
          models: ['arn:aws:bedrock:::foundation-model/anthropic.claude-haiku-5-5'],
        }),
      },
    });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(/global routing/);
    expect(callsOf(run, 'iam create-policy')).toEqual([]);
  });

  it('a failed profile lookup stops the phase with the CLI\'s message', () => {
    const run = runPhase5({ env: ENV, fixtures: { [`bedrock_get-inference-profile_${PROFILE}.err`]: 'An error occurred (ResourceNotFoundException)' } });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(/cannot read inference profile .* in us-west-2 — An error occurred \(ResourceNotFoundException\)/);
  });

  it('a policy it cannot READ (not absent) stops the phase instead of trying to create it', () => {
    const run = runPhase5({
      env: ENV,
      fixtures: { [`bedrock_get-inference-profile_${PROFILE}`]: profileDesc(), 'iam_get-policy.err': 'An error occurred (Throttling)' },
    });
    expect(run.status).not.toBe(0);
    expect(callsOf(run, 'iam create-policy')).toEqual([]);
  });

  describe('refuses to grant while a manifest lacks a pin, or leaves the default to the implicit choice', () => {
    const pipeline = read('deploy/aws/eks/k8s/pipeline.yaml');
    const emptyDefault = (text: string) => text.replace(/(- name: AI_DEFAULT_PROVIDER\n\s+value: )"openai-compatible"/, '$1""');
    const emptyFailover = (text: string) => text.replace(/(- name: AI_FAILOVER_PROVIDERS\n\s+value: )"openai-compatible"/, '$1""');
    const cases: [string, string][] = [
      ['AI_DEFAULT_MODEL missing', pipeline.replace(/\n\s+- name: AI_DEFAULT_MODEL\n\s+value: ""/, '')],
      ['AI_DEFAULT_PROVIDER empty', emptyDefault(pipeline)],
      ['AI_DEFAULT_PROVIDER and AI_FAILOVER_PROVIDERS both empty', emptyFailover(emptyDefault(pipeline))],
      ['AI_FAILOVER_PROVIDERS missing', pipeline.replace(/\n\s+- name: AI_FAILOVER_PROVIDERS\n\s+value: "openai-compatible"/, '')],
    ];
    it.each(cases)('%s', (_label, text) => {
      expect(text).not.toBe(pipeline); // guards a vacuous pass
      const run = runPhase5({ env: ENV, fixtures: { [`bedrock_get-inference-profile_${PROFILE}`]: profileDesc() }, k8s: { 'pipeline.yaml': text } });
      expect(run.status).not.toBe(0);
      expect(run.stderr).toMatch(/k8s\/pipeline\.yaml/);
      expect(callsOf(run, 'bedrock get-inference-profile')).toEqual([]);
    });

    // ai-core's platformFailoverChain(): an EMPTY AI_FAILOVER_PROVIDERS with
    // AI_DEFAULT_PROVIDER set is NO failover at all — the operator chose where
    // requests go — so it pins as tightly as naming the default does.
    it('accepts an EMPTY AI_FAILOVER_PROVIDERS when the default provider is pinned (= no failover)', () => {
      const text = emptyFailover(pipeline);
      expect(text).not.toBe(pipeline); // guards a vacuous pass
      const run = runPhase5({
        env: ENV,
        fixtures: { [`bedrock_get-inference-profile_${PROFILE}`]: profileDesc(), 'iam_get-policy.err': '(NoSuchEntity)' },
        k8s: { 'pipeline.yaml': text },
      });
      expect(run.stderr).toBe('');
      expect(run.status).toBe(0);
      expect(callsOf(run, 'iam create-policy')).toHaveLength(bedrockSas().length);
    });
  });

  it('opting out DETACHES and DELETES each leftover grant, checking what it is attached to', () => {
    const arns = bedrockSas().map((s) => `arn:aws:iam::123456789012:policy/pb-eks-bedrock-${s}`);
    const run = runPhase5({
      env: 'AWS_REGION=us-east-1\n',
      // A stale exported variable must not grant what .env does not ask for.
      shell: `export AI_BEDROCK_PROFILES=${PROFILE}`,
      fixtures: {
        'iam_list-policies': arns.join('\t'),
        'iam_list-entities-for-policy': 'role-a\trole-b',
        'iam_list-policy-versions': 'v1\tv2',
      },
    });
    expect(run.status).toBe(0);
    expect(callsOf(run, 'bedrock get-inference-profile')).toEqual([]);
    expect(argOf(callsOf(run, 'iam list-policies')[0]!, '--query')).toContain("starts_with(PolicyName, 'pb-eks-bedrock-')");
    expect(callsOf(run, 'iam list-entities-for-policy').map((c) => argOf(c, '--policy-arn'))).toEqual(arns);
    expect(callsOf(run, 'iam detach-role-policy').map((c) => [argOf(c, '--role-name'), argOf(c, '--policy-arn')]))
      .toEqual(arns.flatMap((a) => [['role-a', a], ['role-b', a]]));
    expect(callsOf(run, 'iam delete-policy-version')).toHaveLength(arns.length * 2);
    expect(callsOf(run, 'iam delete-policy').map((c) => argOf(c, '--policy-arn'))).toEqual(arns);
    expect(run.stdout.match(/deleted IAM policy/g)).toHaveLength(arns.length);
  });

  it('opting out keeps (and reports) a policy it could not detach', () => {
    const run = runPhase5({
      env: 'AWS_REGION=us-east-1\n',
      fixtures: {
        'iam_list-policies': 'arn:aws:iam::123456789012:policy/pb-eks-bedrock-pipeline',
        'iam_list-entities-for-policy': 'role-a',
        'iam_detach-role-policy.err': 'AccessDenied',
      },
    });
    expect(run.status).toBe(0); // non-fatal
    expect(run.stderr).toMatch(/could not detach/);
    expect(callsOf(run, 'iam delete-policy')).toEqual([]);
  });

  it('opting out with nothing left does nothing', () => {
    const run = runPhase5({ env: 'AWS_REGION=us-east-1\n', fixtures: {} });
    expect(run.status).toBe(0);
    expect(run.calls.map(op)).toEqual(['sts get-caller-identity', 'iam list-policies']);
  });
});

describe('eks setup.sh phase 5 wiring', () => {
  const phase5 = SETUP.slice(SETUP.indexOf('if pb_phase 5; then'), SETUP.indexOf('# ---- Phase 6'));

  it('sources .env itself when phase 4 did not run, so `--only-phase 5` sees every opt-in', () => {
    expect(phase5).toMatch(/if ! pb_phase 4; then\n[\s\S]*?set -a\n[\s\S]*?\. "\$ENV_FILE"\n\s*set \+a\nfi/);
    expect(phase5.indexOf('. "$ENV_FILE"')).toBeGreaterThan(-1);
    expect(phase5.indexOf('. "$ENV_FILE"')).toBeLessThan(phase5.indexOf('grant_pod_identity() {'));
  });

  it('runs the Bedrock lib, and nothing lets a shell variable override .env', () => {
    expect(phase5).toContain('. "$SCRIPT_DIR/bedrock-grant.sh"');
    expect(phase5).toMatch(/^pb_bedrock_phase5$/m);
    expect(SETUP + readIf('deploy/aws/eks/bin/bedrock-grant.sh')).not.toContain('${AI_BEDROCK_PROFILES:-');
  });

  it('builds no ARN with a hard-coded `aws` partition', () => {
    for (const f of ['deploy/aws/eks/bin/setup.sh', 'deploy/aws/eks/bin/shutdown.sh', 'deploy/aws/eks/bin/bedrock-grant.sh']) {
      const code = readIf(f).split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
      expect([f, code.match(/arn:aws:/g)]).toEqual([f, null]);
    }
  });

  it('shutdown deletes the Bedrock policies too', () => {
    expect(read('deploy/aws/eks/bin/shutdown.sh')).toMatch(new RegExp(
      `for _sa in ${bedrockSas().join(' ')}; do\\n\\s+delete_managed_policy "\\$\\{CLUSTER_NAME\\}-eks-bedrock-\\$\\{_sa\\}"`));
  });
});

// ---- .env pre-flight: what .env cannot say on the AWS targets ---------------

describe('pb_check_ai_env refuses what .env cannot safely say', () => {
  const check = (env: string, target: 'eks' | 'ec2') => {
    const dir = mkdtempSync(join(tmpdir(), 'ai-env-')); tmpDirs.push(dir);
    writeFileSync(join(dir, '.env'), env);
    return spawnSync('bash', ['-c', `. "${join(REPO_ROOT, 'deploy/bin/gen-env-secrets.sh')}"; pb_check_ai_env "${dir}/.env" ${target}`], { encoding: 'utf-8' });
  };

  it.each([
    ['AI_DEFAULT_PROVIDER=amazon-bedrock', 'eks'], ['AI_DEFAULT_MODEL=us.anthropic.claude-haiku-5-5', 'eks'],
    ['AI_DEFAULT_PROVIDER=openai-compatible', 'ec2'], ['AI_DEFAULT_MODEL="x"', 'ec2'],
    ['BEDROCK_ENABLED=true', 'ec2'], ['BEDROCK_ENABLED=TRUE', 'eks'], [`AI_BEDROCK_PROFILES=${PROFILE}`, 'ec2'],
  ] as const)('refuses %s on %s', (line, target) => {
    const r = check(`${line}\n`, target);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/ERROR/);
  });

  it.each([
    [`AI_BEDROCK_PROFILES=${PROFILE}`, 'eks'], ['BEDROCK_ENABLED=false', 'ec2'], ['AI_DEFAULT_PROVIDER=', 'eks'], ['# AI_DEFAULT_PROVIDER=x', 'ec2'],
  ] as const)('accepts %s on %s', (line, target) => {
    expect(check(`${line}\n`, target).status).toBe(0);
  });

  it.each(AWS_TARGETS)('%s/.env.example passes it, and offers no AI_DEFAULT_* line to uncomment', (target) => {
    const t = target.endsWith('eks') ? 'eks' : 'ec2';
    expect(check(read(`${target}/.env.example`), t).status).toBe(0);
    expect(read(`${target}/.env.example`)).not.toMatch(/^#?\s*AI_DEFAULT_(PROVIDER|MODEL)=/m);
  });

  it('ec2/.env.example offers no Bedrock opt-in to uncomment', () => {
    expect(read('deploy/aws/ec2/.env.example')).not.toMatch(/^#?\s*(BEDROCK_ENABLED|AI_BEDROCK_PROFILES)=/m);
  });

  it('runs in eks setup.sh phase 4 and in the ec2 bootstrap and startup', () => {
    const phase4 = SETUP.slice(SETUP.indexOf('if pb_phase 4; then'), SETUP.indexOf('if pb_phase 5; then'));
    expect(phase4).toContain('pb_check_ai_env "$ENV_FILE" eks || exit 1');
    expect(read('deploy/aws/ec2/bin/bootstrap.sh')).toContain('pb_check_ai_env "$DEPLOY_DIR/.env" ec2 || exit 1');
    expect(read('deploy/aws/ec2/bin/startup.sh')).toContain('pb_check_ai_env "$ENV_FILE" ec2 || exit 1');
  });
});

// ---- Switching Ask to Bedrock: the operator runbook ---------------------------

describe('docs: the switch-to-Bedrock steps cover everything the switch touches', () => {
  const doc = read('docs/aws-deployment.md');
  const section = doc.slice(doc.indexOf('#### Switch Ask to Bedrock'), doc.indexOf('\n#', doc.indexOf('#### Switch Ask to Bedrock') + 5));

  it('has the section (guards a vacuous pass)', () => {
    expect(doc).toContain('#### Switch Ask to Bedrock');
    expect(section.length).toBeGreaterThan(500);
  });

  it.each([
    ['the Pod Identity egress', /169\.254\.170\.23/],
    ['all three pins', /AI_DEFAULT_PROVIDER[\s\S]*AI_DEFAULT_MODEL[\s\S]*AI_FAILOVER_PROVIDERS/],
    ['the request timeout back to its default', /AI_REQUEST_TIMEOUT_MS[^\n]*120000/],
    ['the stream timeout back to its default', /SSE_STREAM_TIMEOUT_MS[^\n]*300000/],
    ['the OPENAI_COMPATIBLE_* env removed', /OPENAI_COMPATIBLE_\*/],
    ['ask-model removed from the kustomization, not scaled to 0', /ask-model\.yaml[\s\S]*ask-model-schedule\.yaml[\s\S]*kustomization/],
    ['the quota cost', /weight 1[\s\S]*3 `aiCalls`[\s\S]*20 `aiCalls`[\s\S]*7 turns/],
    ['the one-line test change', /EKS_ASK_PIN/],
  ])('covers %s', (_label, re) => {
    expect(section).toMatch(re);
  });

  it('quotes the timeout defaults ai-core and api-server actually use', () => {
    expect(read('packages/ai-core/src/config.ts')).toContain("envInt('AI_REQUEST_TIMEOUT_MS', 120_000");
    expect(read('docs/environment-variables.md')).toContain('| `SSE_STREAM_TIMEOUT_MS` | `300000` |');
  });

  it('docs/quotas.md states the same Ask cost on a weighted provider', () => {
    expect(read('docs/quotas.md')).toMatch(/agent turn[^\n]*at most 3 `aiCalls`[^\n]*Developer[^\n]*20[^\n]*7/);
  });
});
