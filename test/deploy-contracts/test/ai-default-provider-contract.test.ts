// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The AI services keep the self-hosted model as their default and only failover
 * target until an operator deliberately switches them.
 *
 * Why this is a contract and not just config: every pod gets AWS_REGION, so the
 * moment one of these services is given an AWS role (eks setup.sh
 * AI_BEDROCK_PROFILES; ec2 BEDROCK_ENABLED), ai-core registers Bedrock BEFORE the
 * self-hosted provider. Without AI_DEFAULT_PROVIDER, every request that names no
 * provider moved to Bedrock; with an empty AI_FAILOVER_PROVIDERS (= "every
 * configured provider"), a refused connection to a scaled-down ask-model re-ran
 * the request on Bedrock. Either would send organizations' repository data to a
 * provider nobody chose.
 *
 * LEAN=1 … ask-model removes the self-hosted model, so the filter must strip the
 * two pins with it — left in, they name a provider that no longer exists and every
 * AI call fails with "AI_DEFAULT_PROVIDER … not configured".
 */
import { spawnSync } from 'child_process';
import { join } from 'path';
import { describe, it, expect } from '@jest/globals';
import { parseAllDocuments } from 'yaml';
import { REPO_ROOT, read, yamlDocs } from '../src/index.js';

type Env = { name: string; value?: string };
type Doc = { kind?: string; metadata?: { name?: string }; spec?: { template?: { spec?: { containers?: { name: string; env?: Env[] }[] } } } };

const AI_SERVICES = ['pipeline', 'plugin', 'ask-agent'] as const;
const AWS_TARGETS = ['deploy/aws/eks', 'deploy/aws/ec2'] as const;

/** The env of the service's own container in its Deployment. */
function envOf(docs: Doc[], service: string): Env[] {
  const dep = docs.find((d) => d.kind === 'Deployment' && d.metadata?.name === service);
  const container = dep?.spec?.template?.spec?.containers?.find((c) => c.name === service);
  if (!container) throw new Error(`no ${service} container in its Deployment`);
  return container.env ?? [];
}

const valueOf = (env: Env[], name: string) => env.find((e) => e.name === name)?.value;

describe.each(AWS_TARGETS)('%s AI services pin the self-hosted default', (target) => {
  it.each(AI_SERVICES)('%s sets AI_DEFAULT_PROVIDER and AI_FAILOVER_PROVIDERS to the self-hosted provider', (service) => {
    const env = envOf(yamlDocs<Doc>(`${target}/k8s/${service}.yaml`), service);
    // Guards a vacuous pass: the pins only mean something next to the provider they name.
    expect(valueOf(env, 'OPENAI_COMPATIBLE_BASE_URL')).toBe('http://ask-model:11434/v1');
    expect(valueOf(env, 'AI_DEFAULT_PROVIDER')).toBe('openai-compatible');
    expect(valueOf(env, 'AI_FAILOVER_PROVIDERS')).toBe('openai-compatible');
  });
});

describe('LEAN=1 … ask-model strips the pins with the self-hosted model', () => {
  const lean = (service: string, args: string): string => {
    const script = join(REPO_ROOT, 'deploy/bin/k8s-resources.sh');
    const manifest = join(REPO_ROOT, 'deploy/aws/eks/k8s', `${service}.yaml`);
    const r = spawnSync('bash', ['-c', `. "${script}" >/dev/null 2>&1; pb_lean_filter ${args} < "${manifest}"`], { encoding: 'utf-8' });
    expect(r.status).toBe(0);
    return r.stdout;
  };

  it.each(AI_SERVICES)('%s: gone under LEAN with ask-model, and the result still parses', (service) => {
    const out = lean(service, '1 ask-model');
    const parsed = parseAllDocuments(out);
    expect(parsed.flatMap((d) => d.errors.map((e) => e.message))).toEqual([]);
    const env = envOf(parsed.map((d) => d.toJSON() as Doc).filter(Boolean), service);
    const names = env.map((e) => e.name);
    expect(names).not.toContain('OPENAI_COMPATIBLE_BASE_URL');
    expect(names).not.toContain('AI_DEFAULT_PROVIDER');
    expect(names).not.toContain('AI_FAILOVER_PROVIDERS');
  });

  /** Run the LEAN filter over a manifest TEXT (stdin), as the targets pipe it. */
  const leanText = (text: string): string => {
    const script = join(REPO_ROOT, 'deploy/bin/k8s-resources.sh');
    const r = spawnSync('bash', ['-c', `. "${script}" >/dev/null 2>&1; pb_lean_filter 1 ask-model`], { encoding: 'utf-8', input: text });
    expect(r.status).toBe(0);
    return r.stdout;
  };
  const pipelineYaml = () => read('deploy/aws/eks/k8s/pipeline.yaml');

  it('REGRESSION: keeps an operator\'s pin to ANOTHER provider — LEAN must not reopen the implicit default', () => {
    // docs/aws-deployment.md: switch both pins to amazon-bedrock, then drop ask-model
    // with LEAN. Stripped whatever their value, the pins vanished and default
    // requests went to whichever provider registered first.
    const bedrockPinned = pipelineYaml().replaceAll('value: "openai-compatible"', 'value: "amazon-bedrock"');
    const out = leanText(bedrockPinned);
    expect(parseAllDocuments(out).flatMap((d) => d.errors)).toEqual([]);
    const env = envOf(parseAllDocuments(out).map((d) => d.toJSON() as Doc).filter(Boolean), 'pipeline');
    expect(valueOf(env, 'AI_DEFAULT_PROVIDER')).toBe('amazon-bedrock');
    expect(valueOf(env, 'AI_FAILOVER_PROVIDERS')).toBe('amazon-bedrock');
    expect(env.map((e) => e.name)).not.toContain('OPENAI_COMPATIBLE_BASE_URL');
  });

  it('keeps a multi-provider failover chain (dropping it would widen failover to every provider)', () => {
    const text = pipelineYaml().replace(
      /(- name: AI_FAILOVER_PROVIDERS\n\s+value: )"openai-compatible"/, '$1"openai-compatible,amazon-bedrock"');
    expect(text).toContain('"openai-compatible,amazon-bedrock"'); // guards a vacuous pass
    const env = envOf(parseAllDocuments(leanText(text)).map((d) => d.toJSON() as Doc).filter(Boolean), 'pipeline');
    expect(valueOf(env, 'AI_FAILOVER_PROVIDERS')).toBe('openai-compatible,amazon-bedrock');
    expect(env.map((e) => e.name)).not.toContain('AI_DEFAULT_PROVIDER'); // still pinned to the dropped model
  });

  it.each(AI_SERVICES)('%s: kept when ask-model is not dropped', (service) => {
    const env = envOf(parseAllDocuments(lean(service, '0')).map((d) => d.toJSON() as Doc).filter(Boolean), service);
    expect(valueOf(env, 'AI_DEFAULT_PROVIDER')).toBe('openai-compatible');
    expect(valueOf(env, 'AI_FAILOVER_PROVIDERS')).toBe('openai-compatible');
  });
});

describe('eks setup.sh Bedrock grant', () => {
  const setup = read('deploy/aws/eks/bin/setup.sh');
  const block = setup.slice(setup.indexOf('# ---- Amazon Bedrock for AI drafts'), setup.indexOf('# ---- Phase 6'));

  it('is opt-in, and refuses to grant while a manifest lacks either pin', () => {
    expect(block).toContain('if [ -n "${AI_BEDROCK_PROFILES:-}" ]; then');
    expect(block).toMatch(/for _sa in pipeline plugin ask-agent; do\n\s+for _key in AI_DEFAULT_PROVIDER AI_FAILOVER_PROVIDERS; do/);
    expect(block).toContain('exit 1');
  });

  it('grants only invoke actions, the models only THROUGH the listed profiles, and no Marketplace permission', () => {
    // Every IAM action the policy names (the Action lists only: `bedrock:InferenceProfileArn` is a condition key).
    const actionLists = [...block.matchAll(/Action: \[([^\]]*)\]/g)].map((m) => m[1]!);
    expect(actionLists).toHaveLength(2);
    const actions = new Set(actionLists.flatMap((l) => l.split(',').map((a) => a.trim())));
    expect(actions).toEqual(new Set(['"bedrock:InvokeModel"', '"bedrock:InvokeModelWithResponseStream"']));
    expect(block).toContain('"bedrock:InferenceProfileArn": $p');
    expect(block).not.toMatch(/aws-marketplace:|bedrock:\*|"Resource":\s*"\*"/);
  });

  it('reads AI_BEDROCK_PROFILES from .env itself, so `--only-phase 5` cannot skip the grant', () => {
    // .env is sourced inside phase 4; a phase-5-only run used to see the variable unset.
    expect(block).toContain('AI_BEDROCK_PROFILES="${AI_BEDROCK_PROFILES:-$(pb_env_value AI_BEDROCK_PROFILES "$ENV_FILE")}"');
  });

  it('UPDATES the policy when the profiles change, instead of reusing a stale grant', () => {
    // grant_pod_identity reuses an existing policy, and an attached policy cannot be
    // deleted to rebuild it — so a changed list kept the old grant (AccessDenied).
    expect(block).not.toMatch(/^\s*grant_pod_identity\s/m); // no CALL (a comment explains why)
    expect(block).toContain('aws iam create-policy-version');
    expect(block).toContain('--set-as-default');
    expect(block).toMatch(/jq -S \. <<<"\$_live"\)" = "\$\(jq -S \. <<<"\$_bedrock_doc"/);
  });

  it('keeps the AWS CLI\'s stderr out of the JSON it parses', () => {
    expect(block).toContain('--output json 2>"$_cli_err"');
    expect(block).not.toMatch(/get-inference-profile[^\n]*\n[^\n]*2>&1/);
  });

  it('warns about a grant left attached after opting out', () => {
    expect(block).toMatch(/else\n[\s\S]*WARNING: Bedrock grants from an earlier run are still attached/);
  });

  it('builds the resources from get-inference-profile, not a hand-kept region list', () => {
    expect(block).toContain('aws bedrock get-inference-profile');
    expect(block).toContain('models[].modelArn');
    expect(block).not.toMatch(/us-east-2|us-west-2/);
  });
});
