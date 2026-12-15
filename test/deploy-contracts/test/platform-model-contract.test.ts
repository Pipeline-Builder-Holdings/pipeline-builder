// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Platform model: the deployment's ONE model, Amazon Bedrock or
 * self-hosted, chosen by the operator with PLATFORM_MODEL_ENABLED and
 * PLATFORM_MODEL_BACKEND.
 *
 * `pb_platform_model_env` (deploy/bin/platform-model.sh) is the single place
 * the deploy reads those settings. It validates them strictly, resolves the
 * defaults (the schedule per backend, the Bedrock profiles from AWS_REGION),
 * and writes the env that ONLY pipeline, plugin and ask-agent receive. Every
 * target runs it, so the settings cannot mean one thing on eks and another on
 * docker.
 *
 * What fails silently without these checks, and why each is here:
 *   - a typo such as `PLATFORM_MODEL_ENABLED=yes` that reads as "off";
 *   - a platform setting in app-env, which reaches message and reporting —
 *     services with no Bedrock role and no self-hosted model;
 *   - platform-model workloads left running (a GPU node, a 50Gi volume) after
 *     a switch to Bedrock, because `kubectl apply` never prunes;
 *   - a Bedrock grant that outlives a switch away from Bedrock;
 *   - tenant build code reaching the instance role on ec2 through IMDS.
 *
 * The phase-5 grant is EXECUTED here with a stub `aws` on PATH — no real AWS
 * call is made.
 */
import { spawnSync } from 'child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, it, expect } from '@jest/globals';
import { parseAllDocuments, parseDocument, type Tags } from 'yaml';
import { K8S_TARGETS, REPO_ROOT, read, yamlDocs } from '../src/index.js';

type Doc = Record<string, any>;

const PM = join(REPO_ROOT, 'deploy/bin/platform-model.sh');
const K8S_RES = join(REPO_ROOT, 'deploy/bin/k8s-resources.sh');
const COMMON = join(REPO_ROOT, 'deploy/bin/common.sh');
const GRANT = join(REPO_ROOT, 'deploy/aws/eks/bin/bedrock-grant.sh');
const SERVICES = ['pipeline', 'plugin', 'ask-agent'] as const;
const LABEL = 'app.kubernetes.io/component';

const tmpDirs: string[] = [];
afterEach(() => { while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true }); });
const tmp = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); tmpDirs.push(d); return d; };

/** Parse a KEY=VALUE file into a map (no quote handling: the writer never quotes). */
function envMap(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m) out[m[1]!] = m[2]!;
  }
  return out;
}

interface Resolved { status: number | null; stderr: string; stdout: string; out: Record<string, string>; plugin: Record<string, string>; message: Record<string, string>; vars: Record<string, string> }

/** Run pb_platform_model_env on an .env for a target; `out` is the injected env, `vars` the exported PB_* state. */
function resolve(env: string, target = 'eks', shell = ''): Resolved {
  const dir = tmp('pm-env-');
  writeFileSync(join(dir, '.env'), env);
  const script = `. "${PM}"; ${shell}
    pb_platform_model_env "${dir}/.env" ${target} "${dir}/out.env" "${dir}/plugin.env" "${dir}/message.env" || exit $?
    env | grep -E '^PB_(PLATFORM_MODEL|AI_BEDROCK)' > "${dir}/vars.env"`;
  const r = spawnSync('bash', ['-c', script], { encoding: 'utf-8', env: { PATH: process.env.PATH!, HOME: dir } });
  const at = (f: string) => (existsSync(join(dir, f)) ? envMap(readFileSync(join(dir, f), 'utf-8')) : {});
  return { status: r.status, stderr: r.stderr, stdout: r.stdout, out: at('out.env'), plugin: at('plugin.env'), message: at('message.env'), vars: at('vars.env') };
}

const BEDROCK = 'PLATFORM_MODEL_ENABLED=true\nPLATFORM_MODEL_BACKEND=bedrock\nAWS_REGION=us-west-2\n';
const SELF_HOSTED = 'PLATFORM_MODEL_ENABLED=true\nPLATFORM_MODEL_BACKEND=self-hosted\nAWS_REGION=us-east-1\n';
const DISABLED = 'PLATFORM_MODEL_ENABLED=false\nAWS_REGION=us-east-1\n';

describe('pb_platform_model_env: Bedrock', () => {
  it('derives Haiku 5.5 then Sonnet 5.5 from AWS_REGION, with the schedule off and no self-hosted env', () => {
    const r = resolve(BEDROCK);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.out).toEqual({
      PLATFORM_MODEL_ENABLED: 'true',
      PLATFORM_MODEL_BACKEND: 'bedrock',
      AI_BEDROCK_PROFILES: 'us.anthropic.claude-haiku-5-5,us.anthropic.claude-sonnet-5-5',
      PLATFORM_MODEL_SCHEDULE_ENABLED: 'false',
    });
    expect(r.vars.PB_PLATFORM_MODEL_SELF_HOSTED).toBe('false');
    expect(r.vars.PB_AI_BEDROCK_PROFILES).toBe(r.out.AI_BEDROCK_PROFILES);
  });

  it.each([
    ['eu-west-1', 'eu'], ['eu-central-1', 'eu'], ['ap-southeast-2', 'apac'], ['ap-northeast-1', 'apac'],
    ['us-east-2', 'us'], ['us-gov-west-1', 'us-gov'],
  ])('maps %s to the %s. geography', (region, geo) => {
    const r = resolve(BEDROCK.replace('us-west-2', region));
    expect(r.status).toBe(0);
    expect(r.out.AI_BEDROCK_PROFILES).toBe(`${geo}.anthropic.claude-haiku-5-5,${geo}.anthropic.claude-sonnet-5-5`);
  });

  it('refuses a region with no known geography when no profiles are listed', () => {
    const r = resolve(BEDROCK.replace('us-west-2', 'sa-east-1'));
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/AI_BEDROCK_PROFILES/);
  });

  it('refuses Bedrock with no AWS_REGION at all', () => {
    const r = resolve('PLATFORM_MODEL_ENABLED=true\nPLATFORM_MODEL_BACKEND=bedrock\n');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/AWS_REGION/);
  });

  it('keeps listed profiles in order (the first is the default model), trimming spaces', () => {
    const r = resolve(`${BEDROCK}AI_BEDROCK_PROFILES="us.anthropic.claude-sonnet-5-5, us.anthropic.claude-haiku-5-5"\n`);
    expect(r.status).toBe(0);
    expect(r.out.AI_BEDROCK_PROFILES).toBe('us.anthropic.claude-sonnet-5-5,us.anthropic.claude-haiku-5-5');
  });

  it.each(['global.anthropic.claude-haiku-5-5', 'arn:aws:bedrock:us-east-1:123456789012:inference-profile/global.anthropic.claude-haiku-5-5'])(
    'refuses a global profile (%s)', (id) => {
      const r = resolve(`${BEDROCK}AI_BEDROCK_PROFILES=${id}\n`);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/global/);
    });

  it('accepts a monthly budget and exports it; refuses one that is not a positive number', () => {
    expect(resolve(`${BEDROCK}PLATFORM_MODEL_MONTHLY_BUDGET_USD=150\n`).vars.PB_PLATFORM_MODEL_MONTHLY_BUDGET_USD).toBe('150');
    expect(resolve(`${BEDROCK}PLATFORM_MODEL_MONTHLY_BUDGET_USD=99.50\n`).status).toBe(0);
    for (const bad of ['0', '-5', 'lots', '$100']) {
      expect([bad, resolve(`${BEDROCK}PLATFORM_MODEL_MONTHLY_BUDGET_USD=${bad}\n`).status]).not.toEqual([bad, 0]);
    }
  });
});

describe('pb_platform_model_env: self-hosted', () => {
  it.each([
    ['eks', 'qwen2.5:32b-instruct-ctx16k|Qwen 2.5 32B Instruct'],
    ['ec2', 'qwen2.5:1.5b-instruct-ctx16k|Qwen 2.5 1.5B Instruct'],
    ['minikube', 'qwen2.5:1.5b-instruct-ctx16k|Qwen 2.5 1.5B Instruct'],
    ['docker', 'qwen2.5:1.5b-instruct-ctx16k|Qwen 2.5 1.5B Instruct'],
  ])('%s: points the three services at platform-model, with the schedule ON by default', (target, models) => {
    const r = resolve(SELF_HOSTED, target);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.out).toMatchObject({
      PLATFORM_MODEL_ENABLED: 'true',
      PLATFORM_MODEL_BACKEND: 'self-hosted',
      PLATFORM_MODEL_SCHEDULE_ENABLED: 'true',
      PLATFORM_MODEL_SCHEDULE_TIMEZONE: 'America/New_York',
      PLATFORM_MODEL_SCHEDULE_UP: '45 7 * * 1-5',
      PLATFORM_MODEL_SCHEDULE_DOWN: '0 17 * * 1-5',
      OPENAI_COMPATIBLE_BASE_URL: 'http://platform-model:11434/v1',
      OPENAI_COMPATIBLE_MODELS: models,
      OPENAI_COMPATIBLE_CONTEXT_TOKENS: '16384',
    });
    if (target === 'eks') {
      // The 32B on a GPU: a draft outlasts the 120s code default.
      expect(Number(r.out.AI_REQUEST_TIMEOUT_MS)).toBeGreaterThan(120000);
      expect(Number(r.out.SSE_STREAM_TIMEOUT_MS)).toBeGreaterThan(Number(r.out.AI_REQUEST_TIMEOUT_MS) + 30000);
      expect(Number(r.out.SSE_STREAM_TIMEOUT_MS)).toBeLessThan(900000); // under nginx's / the ALB's 900s
    } else {
      expect([r.out.AI_REQUEST_TIMEOUT_MS, r.out.SSE_STREAM_TIMEOUT_MS]).toEqual([undefined, undefined]);
    }
    expect(r.out.AI_BEDROCK_PROFILES).toBeUndefined();
    expect(r.vars.PB_PLATFORM_MODEL_SELF_HOSTED).toBe('true');
  });

  it('fires the CronJobs 30 minutes before the window opens and 15 after it closes', () => {
    const r = resolve(SELF_HOSTED);
    expect(r.vars).toMatchObject({
      PB_PLATFORM_MODEL_SCALE_UP: '15 7 * * 1-5',
      PB_PLATFORM_MODEL_SCALE_DOWN: '15 17 * * 1-5',
      PB_PLATFORM_MODEL_SCHEDULE_SUSPEND: 'false',
      PB_PLATFORM_MODEL_SCHEDULE_TIMEZONE: 'America/New_York',
    });
    const wrap = resolve(`${SELF_HOSTED}PLATFORM_MODEL_SCHEDULE_UP="10 8 * * *"\nPLATFORM_MODEL_SCHEDULE_DOWN="50 18 * * *"\n`);
    expect(wrap.status).toBe(0);
    expect([wrap.vars.PB_PLATFORM_MODEL_SCALE_UP, wrap.vars.PB_PLATFORM_MODEL_SCALE_DOWN]).toEqual(['40 7 * * *', '5 19 * * *']);
  });

  it('with the schedule off: no window reaches the services and the CronJobs are applied suspended', () => {
    const r = resolve(`${SELF_HOSTED}PLATFORM_MODEL_SCHEDULE_ENABLED=false\nPLATFORM_MODEL_SCHEDULE_UP="garbage"\n`);
    expect(r.status).toBe(0);
    expect(r.out.PLATFORM_MODEL_SCHEDULE_ENABLED).toBe('false');
    expect(r.out.PLATFORM_MODEL_SCHEDULE_UP).toBeUndefined();
    expect(r.vars.PB_PLATFORM_MODEL_SCHEDULE_SUSPEND).toBe('true');
    expect(r.vars.PB_PLATFORM_MODEL_SCALE_UP!.split(' ')).toHaveLength(5); // still a valid spec field
  });

  it('a Bedrock schedule turned on is resolved for the services (and suspends nothing: there are no CronJobs)', () => {
    const r = resolve(`${BEDROCK}PLATFORM_MODEL_SCHEDULE_ENABLED=true\n`);
    expect(r.status).toBe(0);
    expect(r.out).toMatchObject({ PLATFORM_MODEL_SCHEDULE_ENABLED: 'true', PLATFORM_MODEL_SCHEDULE_UP: '45 7 * * 1-5' });
  });

  it('lets .env override the served model list and window size', () => {
    const r = resolve(`${SELF_HOSTED}OPENAI_COMPATIBLE_MODELS="qwen2.5:7b-instruct-ctx16k|Qwen 2.5 7B Instruct"\nOPENAI_COMPATIBLE_CONTEXT_TOKENS=8192\n`, 'docker');
    expect(r.out.OPENAI_COMPATIBLE_MODELS).toBe('qwen2.5:7b-instruct-ctx16k|Qwen 2.5 7B Instruct');
    expect(r.out.OPENAI_COMPATIBLE_CONTEXT_TOKENS).toBe('8192');
  });
});

describe('pb_platform_model_env: disabled', () => {
  it('injects only the switch and a resolved schedule of false', () => {
    const r = resolve(`${DISABLED}PLATFORM_MODEL_BACKEND=self-hosted\nPLATFORM_MODEL_SCHEDULE_TIMEZONE=EST\nPLATFORM_MODEL_SCHEDULE_UP="nonsense"\n`, 'docker');
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.out).toEqual({ PLATFORM_MODEL_ENABLED: 'false', PLATFORM_MODEL_SCHEDULE_ENABLED: 'false' });
    expect(r.vars.PB_PLATFORM_MODEL_SELF_HOSTED).toBe('false');
  });

  it('refuses PLATFORM_MODEL_SCHEDULE_ENABLED=true', () => {
    const r = resolve(`${DISABLED}PLATFORM_MODEL_SCHEDULE_ENABLED=true\n`, 'minikube');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/PLATFORM_MODEL_SCHEDULE_ENABLED/);
  });

  const CLOUD_KEYS = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'XAI_API_KEY', 'AWS_BEARER_TOKEN_BEDROCK'];
  it.each(CLOUD_KEYS)('refuses %s even with the Platform model disabled (services never use env cloud keys)', (k) => {
    const r = resolve(`${DISABLED}${k}=${'x'.repeat(24)}\n`, 'docker');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain(k);
  });
});

describe('pb_platform_model_env: refusals', () => {
  it.each(['yes', 'True', '1', '', ' true', 'on'])('PLATFORM_MODEL_ENABLED=%j', (v) => {
    const r = resolve(`PLATFORM_MODEL_ENABLED=${v}\nPLATFORM_MODEL_BACKEND=bedrock\nAWS_REGION=us-east-1\n`);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/PLATFORM_MODEL_ENABLED/);
  });

  it('a missing PLATFORM_MODEL_ENABLED', () => {
    expect(resolve('PLATFORM_MODEL_BACKEND=bedrock\nAWS_REGION=us-east-1\n').status).not.toBe(0);
  });

  it.each(['Bedrock', 'selfhosted', 'ollama', ''])('PLATFORM_MODEL_BACKEND=%j while enabled', (v) => {
    const r = resolve(`PLATFORM_MODEL_ENABLED=true\nPLATFORM_MODEL_BACKEND=${v}\nAWS_REGION=us-east-1\n`);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/PLATFORM_MODEL_BACKEND/);
  });

  it.each(['yes', 'TRUE', 'off'])('PLATFORM_MODEL_SCHEDULE_ENABLED=%j', (v) => {
    expect(resolve(`${SELF_HOSTED}PLATFORM_MODEL_SCHEDULE_ENABLED=${v}\n`).status).not.toBe(0);
  });

  it.each([
    ['AI_BEDROCK_PROFILES with the platform model disabled', `${DISABLED}AI_BEDROCK_PROFILES=us.anthropic.claude-haiku-5-5\n`],
    ['AI_BEDROCK_PROFILES with backend=self-hosted', `${SELF_HOSTED}AI_BEDROCK_PROFILES=us.anthropic.claude-haiku-5-5\n`],
    ['OPENAI_COMPATIBLE_BASE_URL with backend=bedrock', `${BEDROCK}OPENAI_COMPATIBLE_BASE_URL=http://elsewhere:11434/v1\n`],
    ['OPENAI_COMPATIBLE_MODELS with the platform model disabled', `${DISABLED}OPENAI_COMPATIBLE_MODELS=x\n`],
    ['a monthly budget with backend=self-hosted', `${SELF_HOSTED}PLATFORM_MODEL_MONTHLY_BUDGET_USD=100\n`],
  ])('a backend/opt-in mismatch: %s', (_label, env) => {
    const r = resolve(env);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/ERROR/);
  });

  it.each(['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'XAI_API_KEY', 'AWS_BEARER_TOKEN_BEDROCK'])(
    'a platform env cloud key (%s) while the platform model is enabled', (key) => {
      const r = resolve(`${BEDROCK}${key}=${'k'.repeat(24)}\n`);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain(key);
    });

  it.each([
    ['a step expression', '*/5 7 * * 1-5', '0 17 * * 1-5'],
    ['a day-of-month', '45 7 1 * *', '0 17 1 * *'],
    ['four fields', '45 7 * *', '0 17 * *'],
    ['different days in UP and DOWN', '45 7 * * 1-5', '0 17 * * 0-6'],
    ['DOWN before UP', '0 17 * * 1-5', '45 7 * * 1-5'],
    ['DOWN equal to UP', '0 9 * * *', '0 9 * * *'],
    ['an hour of 24', '0 24 * * *', '0 25 * * *'],
    ['a window opening before 00:30 (the scale-up would fall on the previous day)', '15 0 * * *', '0 9 * * *'],
    ['a window closing after 23:44 (the scale-down would fall on the next day)', '0 9 * * *', '50 23 * * *'],
  ])('an unreadable window: %s', (_label, up, down) => {
    const r = resolve(`${SELF_HOSTED}PLATFORM_MODEL_SCHEDULE_UP="${up}"\nPLATFORM_MODEL_SCHEDULE_DOWN="${down}"\n`);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/PLATFORM_MODEL_SCHEDULE_(UP|DOWN)/);
  });

  it('accepts a single day, a list and every day', () => {
    for (const dow of ['3', '1,3,5', '*', '0-6']) {
      expect([dow, resolve(`${SELF_HOSTED}PLATFORM_MODEL_SCHEDULE_UP="0 9 * * ${dow}"\nPLATFORM_MODEL_SCHEDULE_DOWN="30 18 * * ${dow}"\n`).status]).toEqual([dow, 0]);
    }
  });

  it('a timezone abbreviation', () => {
    const r = resolve(`${SELF_HOSTED}PLATFORM_MODEL_SCHEDULE_TIMEZONE=EST\n`);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/PLATFORM_MODEL_SCHEDULE_TIMEZONE/);
  });

  it('an unknown target', () => {
    expect(resolve(BEDROCK, 'kind').status).not.toBe(0);
  });
});

describe('pb_platform_model_lean_check (ec2): LEAN cannot carry the self-hosted model', () => {
  const lean = (env: string, value: string) => spawnSync('bash', ['-c', `. "${PM}"; d=$(mktemp -d); printf '%s' "$ENV" > "$d/.env"; pb_platform_model_env "$d/.env" ec2 >/dev/null && pb_platform_model_lean_check ${value}`],
    { encoding: 'utf-8', env: { PATH: process.env.PATH!, ENV: env } }).status;
  it('refuses LEAN=1 with backend=self-hosted', () => { expect(lean(SELF_HOSTED, '1')).not.toBe(0); });
  it('accepts LEAN=1 with Bedrock, and LEAN=0 with self-hosted', () => {
    expect(lean(BEDROCK, '1')).toBe(0);
    expect(lean(SELF_HOSTED, '0')).toBe(0);
  });
  it('runs in ec2 startup.sh before the apply', () => {
    const s = read('deploy/aws/ec2/bin/startup.sh');
    expect(s).toMatch(/pb_platform_model_lean_check "\$LEAN" \|\| exit 1/);
    expect(s.indexOf('pb_platform_model_lean_check')).toBeLessThan(s.indexOf('pb_apply_manifests "$K8S_DIR"'));
  });
});

describe('every target runs pb_platform_model_env (through pb_check_ai_env or the ConfigMap builder)', () => {
  it.each([
    ['deploy/aws/eks/bin/setup.sh', /pb_check_ai_env "\$ENV_FILE" eks \|\| exit 1/],
    ['deploy/aws/ec2/bin/bootstrap.sh', /pb_check_ai_env "\$DEPLOY_DIR\/\.env" ec2 \|\| exit 1/],
    ['deploy/aws/ec2/bin/startup.sh', /pb_check_ai_env "\$ENV_FILE" ec2 \|\| exit 1/],
    ['deploy/local/minikube/bin/setup.sh', /pb_check_ai_env "\$ENV_FILE" minikube \|\| exit 1/],
    ['deploy/local/docker/bin/setup.sh', /pb_platform_model_env "\$DEPLOY_DIR\/\.env" docker/],
  ])('%s', (file, re) => { expect(read(file)).toMatch(re); });

  it('pb_check_ai_env is pb_platform_model_env in validate-only form', () => {
    const r = spawnSync('bash', ['-c', `. "${join(REPO_ROOT, 'deploy/bin/gen-env-secrets.sh')}"; d=$(mktemp -d); printf 'XAI_API_KEY=%s\\n%s' "$KEY" "$ENV" > "$d/.env"; pb_check_ai_env "$d/.env" eks`],
      { encoding: 'utf-8', env: { PATH: process.env.PATH!, ENV: BEDROCK, KEY: 'k'.repeat(24) } });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('XAI_API_KEY');
  });

  it.each(['deploy/aws/eks', 'deploy/aws/ec2', 'deploy/local/minikube', 'deploy/local/docker'])('%s/.env.example passes it', (target) => {
    const t = target.split('/').pop()!;
    const r = resolve(read(`${target}/.env.example`), t);
    expect([target, r.stderr]).toEqual([target, '']);
    expect(r.status).toBe(0);
  });

  it.each([
    ['deploy/aws/eks', 'true'], ['deploy/aws/ec2', 'true'], ['deploy/local/minikube', 'false'], ['deploy/local/docker', 'false'],
  ])('%s/.env.example ships PLATFORM_MODEL_ENABLED=%s (AWS on, laptops BYOK-only)', (target, v) => {
    const env = read(`${target}/.env.example`);
    expect(env).toMatch(new RegExp(`^PLATFORM_MODEL_ENABLED=${v}$`, 'm'));
    if (v === 'true') expect(env).toMatch(/^PLATFORM_MODEL_BACKEND=bedrock$/m);
    expect(env).toMatch(/^AI_MODEL_WEIGHTS='\{"sonnet":3\}'$/m);
  });
});

// ---- app-env never carries the platform settings ----------------------------

describe('pb_split_app_env keeps platform settings out of the shared app-env', () => {
  it('drops PLATFORM_MODEL_*, AI_BEDROCK_PROFILES and OPENAI_COMPATIBLE_* from both outputs', () => {
    const dir = tmp('pm-split-');
    writeFileSync(join(dir, 'clean.env'), [
      'PLATFORM_MODEL_ENABLED=true', 'PLATFORM_MODEL_BACKEND=bedrock', 'PLATFORM_MODEL_SCHEDULE_UP="45 7 * * 1-5"',
      'PLATFORM_MODEL_MONTHLY_BUDGET_USD=100', 'AI_BEDROCK_PROFILES=us.anthropic.claude-haiku-5-5',
      'OPENAI_COMPATIBLE_BASE_URL=http://platform-model:11434/v1', `OPENAI_COMPATIBLE_API_KEY=${'z'.repeat(20)}`,
      'AWS_REGION=us-east-1', 'AI_MODEL_WEIGHTS={"sonnet":3}', 'OFFERS_SENTIMENT_ENABLED=true', 'OFFERS_SENTIMENT_MAX_PER_HOUR=200', '',
    ].join('\n'));
    const r = spawnSync('bash', ['-c', `. "${K8S_RES}" >/dev/null 2>&1; pb_split_app_env "${dir}/clean.env" "${dir}/cfg" "${dir}/sec"`], { encoding: 'utf-8' });
    expect(r.status).toBe(0);
    const all = readFileSync(join(dir, 'cfg'), 'utf-8') + readFileSync(join(dir, 'sec'), 'utf-8');
    expect(all).not.toMatch(/PLATFORM_MODEL_|AI_BEDROCK_PROFILES|OPENAI_COMPATIBLE_|OFFERS_SENTIMENT_/);
    expect(all).toContain('AWS_REGION=us-east-1');
    expect(all).toContain('AI_MODEL_WEIGHTS=');
  });
});

// ---- The three services, and only they, read platform-model-env --------------

type Container = { name: string; env?: { name: string }[]; envFrom?: { configMapRef?: { name: string }; secretRef?: { name: string } }[] };
const deployments = (target: string) => readdirSync(join(REPO_ROOT, target, 'k8s')).filter((f) => f.endsWith('.yaml'))
  .flatMap((f) => yamlDocs<Doc>(`${target}/k8s/${f}`).filter((d) => d.kind === 'Deployment').map((d) => ({ f, d })));
const containersOf = (d: Doc): Container[] => d.spec.template.spec.containers;

const READERS = [...SERVICES, 'message'] as const;
/** What a reader's envFrom ends with: the shared platform-model-env, then its own ConfigMap if it has one. */
const ownEnv = (target: string, svc: string): string[] =>
  svc === 'message' ? ['platform-model-env', 'platform-model-message-env']
    : target === 'deploy/aws/ec2' && svc === 'plugin' ? ['platform-model-env', 'platform-model-plugin-env'] : ['platform-model-env'];

describe.each(K8S_TARGETS)('%s: platform env reaches pipeline, plugin, ask-agent and message only', (target) => {
  it.each(READERS)('%s reads platform-model-env (then its own, if any) LAST in envFrom, and pins none of it in env', (svc) => {
    const dep = deployments(target).find((x) => x.d.metadata.name === svc)!.d;
    const c = containersOf(dep).find((x) => x.name === svc)!;
    const from = (c.envFrom ?? []).map((e) => e.configMapRef?.name ?? e.secretRef?.name);
    const own = ownEnv(target, svc);
    expect(from.slice(-own.length)).toEqual(own);
    expect(from).toContain('app-env');
    const names = (c.env ?? []).map((e) => e.name);
    for (const n of names) {
      expect([n, /^(OPENAI_COMPATIBLE_|PLATFORM_MODEL_|AI_BEDROCK_PROFILES|AI_REQUEST_TIMEOUT_MS|SSE_STREAM_TIMEOUT_MS|OFFERS_SENTIMENT_)/.test(n)])
        .toEqual([n, false]);
    }
  });

  it('no other workload reads it', () => {
    const readers = deployments(target).filter(({ d }) => /"platform-model-env"/.test(JSON.stringify(d))).map(({ d }) => d.metadata.name).sort();
    expect(readers).toEqual([...READERS].sort());
  });

  it('message alone reads platform-model-message-env; plugin-env is ec2 plugin\'s alone', () => {
    const who = (cm: string) => deployments(target).filter(({ d }) => JSON.stringify(d).includes(`"${cm}"`)).map(({ d }) => d.metadata.name);
    expect(who('platform-model-message-env')).toEqual(['message']);
    expect(who('platform-model-plugin-env')).toEqual(target === 'deploy/aws/ec2' ? ['plugin'] : []);
  });
});

// ---- Platform-model resources: labelled, filtered, pruned ---------------------

/** The docs of every file a target's kustomization lists, concatenated as kustomize would emit them. */
function stream(target: string): string {
  const k = parseDocument(read(`${target}/k8s/kustomization.yaml`)).toJSON() as { resources: string[] };
  return k.resources.filter((f) => f.endsWith('.yaml')).map((f) => read(`${target}/k8s/${f}`)).join('\n---\n');
}
const labelled = (d: Doc) => d?.metadata?.labels?.[LABEL] === 'platform-model';
const PM_FILES = (target: string) => readdirSync(join(REPO_ROOT, target, 'k8s')).filter((f) => /^platform-model.*\.yaml$/.test(f));

function filtered(text: string, keep: string): Doc[] {
  const r = spawnSync('bash', ['-c', `. "${K8S_RES}" >/dev/null 2>&1; pb_platform_model_filter ${keep}`], { encoding: 'utf-8', input: text, maxBuffer: 64 * 1024 * 1024 });
  expect(r.status).toBe(0);
  const docs = parseAllDocuments(r.stdout);
  expect(docs.flatMap((d) => d.errors.map((e) => e.message))).toEqual([]);
  return docs.map((d) => d.toJSON() as Doc).filter(Boolean);
}

describe.each(K8S_TARGETS)('%s: platform-model resources', (target) => {
  it('every document in the platform-model files carries the label, and nothing else does', () => {
    const files = PM_FILES(target);
    expect(files).toContain('platform-model.yaml');
    for (const f of files) for (const d of yamlDocs<Doc>(`${target}/k8s/${f}`)) expect([f, d.kind, labelled(d)]).toEqual([f, d.kind, true]);
    const others = readdirSync(join(REPO_ROOT, target, 'k8s')).filter((f) => f.endsWith('.yaml') && !files.includes(f));
    for (const f of others) for (const d of yamlDocs<Doc>(`${target}/k8s/${f}`)) expect([f, d.metadata?.name, labelled(d)]).toEqual([f, d.metadata?.name, false]);
  });

  it('the kustomization lists them (the filter, not the file list, decides)', () => {
    for (const f of PM_FILES(target)) expect(read(`${target}/k8s/kustomization.yaml`)).toMatch(new RegExp(`^\\s+- ${f.replace('.', '\\.')}`, 'm'));
  });

  it('the rendered stream has ALL of them for self-hosted and NONE for Bedrock or disabled', () => {
    const all = parseAllDocuments(stream(target)).map((d) => d.toJSON() as Doc).filter(Boolean);
    const expected = all.filter(labelled).length;
    expect(expected).toBeGreaterThanOrEqual(5);
    const kept = filtered(stream(target), 'true');
    expect(kept.filter(labelled)).toHaveLength(expected);
    expect(kept).toHaveLength(all.length);
    const dropped = filtered(stream(target), 'false');
    expect(dropped.filter(labelled)).toEqual([]);
    expect(dropped).toHaveLength(all.length - expected);
  });

  it('the apply runs the filter and, off self-hosted, deletes what an earlier apply left', () => {
    const res = read('deploy/bin/k8s-resources.sh');
    const apply = res.slice(res.indexOf('pb_apply_manifests() {'), res.indexOf('\n}\n', res.indexOf('pb_apply_manifests() {')));
    expect(apply).toMatch(/\| pb_platform_model_filter "\$_pm" \|/);
    expect(apply).toMatch(/pb_platform_model_prune/);
    const script = { 'deploy/aws/eks': 'deploy/aws/eks/bin/setup.sh', 'deploy/aws/ec2': 'deploy/aws/ec2/bin/startup.sh', 'deploy/local/minikube': 'deploy/local/minikube/bin/setup.sh' }[target];
    // Line continuations folded: eks spreads the call over three lines.
    expect(read(script).replace(/\\\n\s*/g, ' ')).toMatch(/pb_apply_manifests "\$K8S_DIR"[^\n]*"\$PB_PLATFORM_MODEL_SELF_HOSTED"$/m);
  });

  it('the platform-model-env ConfigMap is built before the apply', () => {
    const script = { 'deploy/aws/eks': 'deploy/aws/eks/bin/setup.sh', 'deploy/aws/ec2': 'deploy/aws/ec2/bin/startup.sh', 'deploy/local/minikube': 'deploy/local/minikube/bin/setup.sh' }[target];
    const s = read(script);
    expect(s).toMatch(/pb_platform_model_resources "\$ENV_FILE" (eks|ec2|minikube)/);
    expect(s.indexOf('pb_platform_model_resources')).toBeLessThan(s.indexOf('pb_apply_manifests "$K8S_DIR"'));
  });
});

describe('pb_platform_model_prune', () => {
  it('deletes every labelled kind the platform-model files ship, PersistentVolumes included', () => {
    const dir = tmp('pm-prune-');
    writeFileSync(join(dir, 'kubectl'), '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$LOG"\n'); chmodSync(join(dir, 'kubectl'), 0o755);
    const r = spawnSync('bash', ['-c', `. "${K8S_RES}" >/dev/null 2>&1; PB_KUBECTL="${dir}/kubectl" PB_NAMESPACE=pipeline-builder pb_platform_model_prune`],
      { encoding: 'utf-8', env: { ...process.env, LOG: join(dir, 'log') } });
    expect(r.status).toBe(0);
    const calls = readFileSync(join(dir, 'log'), 'utf-8');
    expect(calls).toMatch(/delete deploy,svc,sa,cronjob,role,rolebinding,pvc,networkpolicy,authorizationpolicy -n pipeline-builder -l app\.kubernetes\.io\/component=platform-model --ignore-not-found/);
    expect(calls).toMatch(/delete pv -l app\.kubernetes\.io\/component=platform-model --ignore-not-found/);
    // Covers every kind the files actually contain.
    const short: Record<string, string> = { Deployment: 'deploy', Service: 'svc', ServiceAccount: 'sa', CronJob: 'cronjob', Role: 'role', RoleBinding: 'rolebinding', PersistentVolumeClaim: 'pvc', NetworkPolicy: 'networkpolicy', AuthorizationPolicy: 'authorizationpolicy', PersistentVolume: 'pv' };
    for (const t of K8S_TARGETS) for (const f of PM_FILES(t)) for (const d of yamlDocs<Doc>(`${t}/k8s/${f}`)) expect([t, d.kind, !!short[d.kind]]).toEqual([t, d.kind, true]);
  });
});

describe('eks: the model volume and the GPU pool', () => {
  it('the model PVC uses its own StorageClass that DELETES its volume (the weights can be pulled again)', () => {
    const pvc = yamlDocs<Doc>('deploy/aws/eks/k8s/platform-model.yaml').find((d) => d.kind === 'PersistentVolumeClaim')!;
    const sc = yamlDocs<Doc>('deploy/aws/eks/k8s/storageclasses.yaml').find((d) => d.metadata.name === pvc.spec.storageClassName)!;
    expect(pvc.spec.storageClassName).not.toBe('pb-ebs');
    expect(sc.reclaimPolicy).toBe('Delete');
    expect(sc.provisioner).toBe('ebs.csi.eks.amazonaws.com');
    expect(sc.volumeBindingMode).toBe('WaitForFirstConsumer');
  });

  it('the GPU NodePool stays applied always (an empty pool costs nothing) and the model selects it', () => {
    const pools = yamlDocs<Doc>('deploy/aws/eks/cluster/nodepool.yaml').filter((d) => d.kind === 'NodePool').map((d) => d.metadata.name);
    expect(pools).toContain('platform-model-gpu');
    expect(read('deploy/aws/eks/bin/setup.sh')).toMatch(/^kubectl apply -f "\$DEPLOY_DIR\/cluster\/nodepool\.yaml"$/m);
    const dep = yamlDocs<Doc>('deploy/aws/eks/k8s/platform-model.yaml').find((d) => d.kind === 'Deployment')!;
    expect(dep.spec.template.spec.nodeSelector).toEqual({ 'pipeline-builder/pool': 'platform-model-gpu' });
  });
});

// ---- eks phase 5: the Bedrock grant and the budget (executed) ----------------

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

function runPhase5(opts: { env: string; fixtures?: Record<string, string>; shell?: string }): Run {
  const dir = tmp('bedrock-grant-');
  const bin = join(dir, 'bin'); const stubs = join(dir, 'stubs'); const k8s = join(dir, 'k8s');
  mkdirSync(bin); mkdirSync(stubs);
  cpSync(join(REPO_ROOT, 'deploy/aws/eks/k8s'), k8s, { recursive: true });
  writeFileSync(join(bin, 'aws'), STUB_AWS); chmodSync(join(bin, 'aws'), 0o755);
  const fixtures = {
    'sts_get-caller-identity': '123456789012\tarn:aws:iam::123456789012:user/operator',
    // No budget yet, unless a fixture says one exists.
    ...(opts.fixtures?.['budgets_describe-budget'] ? {} : { 'budgets_describe-budget.err': 'An error occurred (NotFoundException) when calling the DescribeBudget operation' }),
    ...opts.fixtures,
  };
  for (const [name, text] of Object.entries(fixtures)) writeFileSync(join(stubs, name), text);
  writeFileSync(join(dir, '.env'), opts.env);
  const log = join(dir, 'calls'); writeFileSync(log, '');
  const script = `
    . "${COMMON}" >/dev/null 2>&1
    . "${PM}"
    set -euo pipefail
    . "${GRANT}"
    associate_pod_identity() { { printf '%s\\037' ASSOC "$@"; printf '\\n'; } >> "$STUB_LOG"; }
    ENV_FILE="${dir}/.env" K8S_DIR="${k8s}" CLUSTER_NAME=pb REGION=us-east-1
    ACCOUNT_ID="" AWS_PARTITION="" ALERT_EMAIL=""
    ${opts.shell ?? ''}
    pb_aws_identity
    pb_bedrock_phase5
  `;
  const r = spawnSync('bash', ['-c', script], { encoding: 'utf-8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_LOG: log, STUB_DIR: stubs } });
  const calls = readFileSync(log, 'utf-8').split('\n').filter(Boolean).map((l) => l.split('\x1f').slice(0, -1));
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls };
}

const HAIKU = 'us.anthropic.claude-haiku-5-5';
const SONNET = 'us.anthropic.claude-sonnet-5-5';
const profileDesc = (id: string, partition = 'aws') => JSON.stringify({
  arn: `arn:${partition}:bedrock:us-west-2:123456789012:inference-profile/${id}`,
  models: ['us-east-1', 'us-east-2', 'us-west-2'].map((r) => `arn:${partition}:bedrock:${r}::foundation-model/${id.slice(3)}`),
});
const DESCS = { [`bedrock_get-inference-profile_${HAIKU}`]: profileDesc(HAIKU), [`bedrock_get-inference-profile_${SONNET}`]: profileDesc(SONNET) };
const op = (c: string[]) => `${c[0]} ${c[1]}`;
const argOf = (c: string[], flag: string) => c[c.indexOf(flag) + 1];
const callsOf = (run: Run, name: string) => run.calls.filter((c) => op(c) === name);
const bedrockSas = () => read('deploy/aws/eks/bin/bedrock-grant.sh').match(/^PB_BEDROCK_SAS="([^"]+)"$/m)![1]!.split(/\s+/);

describe('eks phase 5: the Bedrock grant is gated on the Platform model being Bedrock', () => {
  it('grants the profiles derived from AWS_REGION when none are listed, one scoped policy per service account', () => {
    const run = runPhase5({ env: BEDROCK, fixtures: { ...DESCS, 'iam_get-policy.err': '(NoSuchEntity)' } });
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(callsOf(run, 'bedrock get-inference-profile').map((c) => [argOf(c, '--inference-profile-identifier'), argOf(c, '--region')]))
      .toEqual([[HAIKU, 'us-west-2'], [SONNET, 'us-west-2']]);
    const created = callsOf(run, 'iam create-policy');
    expect(created.map((c) => argOf(c, '--policy-name'))).toEqual(bedrockSas().map((s) => `pb-eks-bedrock-${s}`));
    const doc = JSON.parse(argOf(created[0]!, '--policy-document')!);
    expect(doc.Statement[0].Resource).toHaveLength(2);
    expect(doc.Statement[1].Condition.StringLike['bedrock:InferenceProfileArn']).toEqual(doc.Statement[0].Resource);
    expect(JSON.stringify(doc)).not.toMatch(/aws-marketplace:|bedrock:\*|"Resource":"\*"/);
  });

  it.each([['disabled', DISABLED], ['self-hosted', SELF_HOSTED]])('%s: grants nothing and REVOKES an earlier grant', (_label, env) => {
    const arns = bedrockSas().map((s) => `arn:aws:iam::123456789012:policy/pb-eks-bedrock-${s}`);
    const run = runPhase5({
      env,
      shell: `export AI_BEDROCK_PROFILES=${HAIKU} PLATFORM_MODEL_BACKEND=bedrock`, // a stale shell must not grant
      fixtures: { 'iam_list-policies': arns.join('\t'), 'iam_list-entities-for-policy': 'role-a', 'iam_list-policy-versions': 'v1' },
    });
    expect(run.status).toBe(0);
    expect(callsOf(run, 'bedrock get-inference-profile')).toEqual([]);
    expect(callsOf(run, 'iam create-policy')).toEqual([]);
    expect(callsOf(run, 'iam delete-policy').map((c) => argOf(c, '--policy-arn'))).toEqual(arns);
  });

  it('refuses (before calling AWS) a .env the Platform model would refuse', () => {
    const run = runPhase5({ env: `${BEDROCK}AI_BEDROCK_PROFILES=global.anthropic.claude-haiku-5-5\n` });
    expect(run.status).not.toBe(0);
    expect(callsOf(run, 'bedrock get-inference-profile')).toEqual([]);
  });

  it('refuses a profile whose models resolve with no region (global routing under another name)', () => {
    const run = runPhase5({
      env: `${BEDROCK}AI_BEDROCK_PROFILES=${HAIKU}\n`,
      fixtures: { [`bedrock_get-inference-profile_${HAIKU}`]: JSON.stringify({ arn: `arn:aws:bedrock:us-west-2:1:inference-profile/${HAIKU}`, models: ['arn:aws:bedrock:::foundation-model/x'] }) },
    });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(/global routing/);
  });

  it('leaves a current policy alone, and UPDATES a changed one at the 5-version limit', () => {
    const current = runPhase5({ env: `${BEDROCK}AI_BEDROCK_PROFILES=${HAIKU}\n`, fixtures: { ...DESCS, 'iam_get-policy': 'v3', 'iam_get-policy-version': '{}', 'iam_list-policy-versions': 'v1\tv2\tv3\tv4' } });
    expect(current.status).toBe(0);
    expect(callsOf(current, 'iam delete-policy-version').map((c) => argOf(c, '--version-id'))).toEqual(['v1', 'v1', 'v1']);
    expect(callsOf(current, 'iam create-policy-version')).toHaveLength(3);
  });

  it('a policy it cannot READ (not absent) stops the phase instead of trying to create it', () => {
    const run = runPhase5({ env: BEDROCK, fixtures: { ...DESCS, 'iam_get-policy.err': 'An error occurred (Throttling)' } });
    expect(run.status).not.toBe(0);
    expect(callsOf(run, 'iam create-policy')).toEqual([]);
  });
});

describe('eks phase 5: the monthly Bedrock budget', () => {
  const NAME = 'pb-platform-model-bedrock';

  it('creates the budget, scoped to Bedrock, alerting ALERT_EMAIL', () => {
    const run = runPhase5({
      env: `${BEDROCK}PLATFORM_MODEL_MONTHLY_BUDGET_USD=150\n`,
      fixtures: { ...DESCS, 'iam_get-policy.err': '(NoSuchEntity)' },
      shell: 'ALERT_EMAIL=ops@example.com',
    });
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    const [create] = callsOf(run, 'budgets create-budget');
    expect(argOf(create!, '--account-id')).toBe('123456789012');
    const budget = JSON.parse(argOf(create!, '--budget')!);
    expect(budget).toMatchObject({ BudgetName: NAME, BudgetType: 'COST', TimeUnit: 'MONTHLY', BudgetLimit: { Amount: '150', Unit: 'USD' } });
    expect(budget.CostFilters.Service).toContain('Amazon Bedrock');
    const notes = JSON.parse(argOf(create!, '--notifications-with-subscribers')!);
    expect(notes.length).toBeGreaterThan(0);
    for (const n of notes) expect(n.Subscribers).toEqual([{ SubscriptionType: 'EMAIL', Address: 'ops@example.com' }]);
  });

  it('updates a budget that already exists', () => {
    const run = runPhase5({ env: `${BEDROCK}PLATFORM_MODEL_MONTHLY_BUDGET_USD=200\n`, fixtures: { ...DESCS, 'iam_get-policy.err': '(NoSuchEntity)', 'budgets_describe-budget': NAME } });
    expect(run.status).toBe(0);
    expect(callsOf(run, 'budgets create-budget')).toEqual([]);
    expect(JSON.parse(argOf(callsOf(run, 'budgets update-budget')[0]!, '--new-budget')!).BudgetLimit.Amount).toBe('200');
  });

  it('deletes a leftover budget when none is set', () => {
    const run = runPhase5({ env: DISABLED, fixtures: { 'budgets_describe-budget': NAME } });
    expect(run.status).toBe(0);
    expect(callsOf(run, 'budgets delete-budget').map((c) => argOf(c, '--budget-name'))).toEqual([NAME]);
  });

  it('shutdown.sh deletes the budget and the Bedrock policies', () => {
    const sh = read('deploy/aws/eks/bin/shutdown.sh');
    expect(sh).toMatch(/aws budgets delete-budget --account-id "\$ACCOUNT_ID" --budget-name "\$\{CLUSTER_NAME\}-platform-model-bedrock"/);
    expect(sh).toMatch(new RegExp(`for _sa in ${bedrockSas().join(' ')}; do\\n\\s+delete_managed_policy "\\$\\{CLUSTER_NAME\\}-eks-bedrock-\\$\\{_sa\\}"`));
  });

  it('nothing in phase 5 builds an ARN with a hard-coded `aws` partition', () => {
    for (const f of ['deploy/aws/eks/bin/setup.sh', 'deploy/aws/eks/bin/shutdown.sh', 'deploy/aws/eks/bin/bedrock-grant.sh']) {
      const code = read(f).split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
      expect([f, code.match(/arn:aws:/g)]).toEqual([f, null]);
    }
  });

  it('setup.sh phase 5 runs the lib', () => {
    const setup = read('deploy/aws/eks/bin/setup.sh');
    const phase5 = setup.slice(setup.indexOf('if pb_phase 5; then'), setup.indexOf('# ---- Phase 6'));
    expect(phase5).toContain('. "$SCRIPT_DIR/bedrock-grant.sh"');
    expect(phase5).toMatch(/^pb_bedrock_phase5 \|\| exit 1$/m);
  });
});

// ---- ec2: the CloudFormation grant, IMDS and the budget ----------------------

const CFN_TAGS: Tags = ['Ref', 'Sub', 'If', 'Equals', 'And', 'Or', 'Not', 'Condition', 'GetAtt', 'Select', 'Split', 'Join', 'FindInMap', 'Base64', 'GetAZs', 'ImportValue', 'Cidr']
  .flatMap((n) => [
    { tag: `!${n}`, resolve: (v: unknown) => ({ [n]: v }) },
    { tag: `!${n}`, collection: 'seq' as const, resolve: (v: any) => ({ [n]: v.toJSON() }) },
    { tag: `!${n}`, collection: 'map' as const, resolve: (v: any) => ({ [n]: v.toJSON() }) },
  ]) as Tags;

describe('ec2 template: the Bedrock grant, by CloudFormation', () => {
  const tpl = parseDocument(read('deploy/aws/ec2/template.yaml'), { customTags: CFN_TAGS }).toJSON() as Doc;

  it('takes the backend, the profiles and the budget as parameters', () => {
    expect(tpl.Parameters.PlatformModelBackend.AllowedValues).toEqual(['bedrock', 'self-hosted', 'disabled']);
    expect(tpl.Parameters.PlatformModelBackend.Default).toBe('bedrock');
    expect(tpl.Parameters.BedrockProfiles.Type).toBe('String');
    // A geographic profile only — `global.` would route anywhere in the world.
    const re = new RegExp(tpl.Parameters.BedrockProfiles.AllowedPattern);
    expect(re.test('us.anthropic.claude-haiku-5-5,us.anthropic.claude-sonnet-5-5')).toBe(true);
    expect(re.test('global.anthropic.claude-haiku-5-5')).toBe(false);
    expect(re.test('')).toBe(true);
    expect(tpl.Parameters.PlatformModelMonthlyBudgetUsd).toBeDefined();
  });

  it('the policy exists only for backend=bedrock and grants models only THROUGH the profiles', () => {
    const policy = Object.values(tpl.Resources as Record<string, Doc>).find((r) => r.Type === 'AWS::IAM::Policy' && r.Properties.PolicyName === 'pipeline-builder-bedrock')!;
    expect(policy).toBeDefined();
    expect(policy.Condition).toBe('PlatformModelIsBedrock');
    expect(tpl.Conditions.PlatformModelIsBedrock).toEqual({ Equals: [{ Ref: 'PlatformModelBackend' }, 'bedrock'] });
    const [profiles, models] = policy.Properties.PolicyDocument.Statement as Doc[];
    const actions = ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'];
    expect(profiles!.Action).toEqual(actions);
    expect(models!.Action).toEqual(actions);
    expect(JSON.stringify(profiles!.Resource)).toContain(':inference-profile/');
    expect(JSON.stringify(models!.Resource)).toContain('::foundation-model/');
    expect(models!.Condition.StringLike['bedrock:InferenceProfileArn']).toEqual(profiles!.Resource);
    expect(JSON.stringify(policy)).not.toMatch(/aws-marketplace|"bedrock:\*"/);
  });

  it('requires profiles when the backend is Bedrock (bin/setup.sh derives them from the region)', () => {
    const rule = tpl.Rules.BedrockNeedsProfiles;
    expect(JSON.stringify(rule)).toContain('BedrockProfiles');
    expect(read('deploy/aws/ec2/bin/setup.sh')).toMatch(/"BedrockProfiles=\$\{BEDROCK_PROFILES\}"/);
    expect(read('deploy/aws/ec2/bin/setup.sh')).toContain('pb_platform_model_default_profiles');
  });

  it('a monthly AWS Budget on Bedrock spend, alerting AlertEmail', () => {
    const budget = Object.values(tpl.Resources as Record<string, Doc>).find((r) => r.Type === 'AWS::Budgets::Budget')!;
    expect(budget.Condition).toBe('HasPlatformModelBudget');
    expect(budget.Properties.Budget.CostFilters.Service).toContain('Amazon Bedrock');
    expect(budget.Properties.Budget.BudgetLimit.Amount).toEqual({ Ref: 'PlatformModelMonthlyBudgetUsd' });
    expect(JSON.stringify(budget.Properties.NotificationsWithSubscribers)).toContain('AlertEmail');
  });

  it('UserData hands the choice to bootstrap.sh, which persists it to .env', () => {
    const text = read('deploy/aws/ec2/template.yaml');
    expect(text).toContain('export PLATFORM_MODEL_BACKEND="${PlatformModelBackend}"');
    expect(text).toContain('export AI_BEDROCK_PROFILES="${BedrockProfiles}"');
    const boot = read('deploy/aws/ec2/bin/bootstrap.sh');
    expect(boot).toMatch(/_pb_set_env_value "\$DEPLOY_DIR\/\.env" AI_BEDROCK_PROFILES/);
    expect(boot).toMatch(/_pb_set_env_value "\$DEPLOY_DIR\/\.env" PLATFORM_MODEL_BACKEND/);
    expect(boot).toMatch(/_pb_set_env_value "\$DEPLOY_DIR\/\.env" PLATFORM_MODEL_ENABLED/);
    expect(boot.indexOf('_pb_set_env_value "$DEPLOY_DIR/.env" AI_BEDROCK_PROFILES')).toBeLessThan(boot.indexOf('pb_check_ai_env "$DEPLOY_DIR/.env" ec2'));
  });

  it('says nothing about a GPU (ec2 runs the 1.5B on the CPU)', () => {
    for (const f of ['deploy/aws/ec2/template.yaml', 'deploy/aws/ec2/k8s/platform-model.yaml', 'deploy/aws/ec2/k8s/platform-model-schedule.yaml', 'deploy/aws/ec2/.env.example']) {
      expect([f, read(f).match(/\bGPU\b/g)]).toEqual([f, null]);
    }
  });

  it('LEAN no longer strips anything AI: the backend decides', () => {
    expect(read('deploy/bin/k8s-resources.sh')).not.toMatch(/_strip_ask_env|extra-names/);
    expect(read('deploy/aws/ec2/bin/startup.sh')).not.toMatch(/"\$LEAN" platform-model/);
  });
});

// ---- Network: IMDS on ask-agent only, never plugin ---------------------------

const reachesImds = (target: string, app: string) => yamlDocs<Doc>(`${target}/k8s/networkpolicy.yaml`)
  .filter((d) => d.kind === 'NetworkPolicy' && d.spec?.podSelector?.matchLabels?.app === app && (d.spec.policyTypes ?? []).includes('Egress'))
  .flatMap((d) => d.spec.egress ?? [])
  .some((r: Doc) => (r.to ?? []).some((t: Doc) => t.ipBlock?.cidr === '169.254.169.254/32') && (r.ports ?? []).some((p: Doc) => Number(p.port) === 80));

describe('IMDS: the instance role reaches ask-agent on ec2, and never plugin', () => {
  it('ec2 ask-agent reaches IMDS on :80 (its Platform model calls Bedrock as the instance role)', () => {
    expect(reachesImds('deploy/aws/ec2', 'ask-agent')).toBe(true);
  });
  it.each(['deploy/aws/ec2', 'deploy/local/minikube'])('%s plugin never does (it shares a netns with buildkitd running tenant RUN steps)', (target) => {
    expect(reachesImds(target, 'plugin')).toBe(false);
  });
});

// ---- The Bedrock proxy: ask-agent serves Bedrock to the pods without AWS credentials

const PROXY = 'http://ask-agent.pipeline-builder.svc.cluster.local:3000/internal/bedrock';
const DOCKER_PROXY = 'http://ask-agent:3000/internal/bedrock';
const AWS_KEYS = `AWS_ACCESS_KEY_ID=AKIA${'X'.repeat(16)}\nAWS_SECRET_ACCESS_KEY=${'s'.repeat(40)}\n`;
const LOCAL_BEDROCK = BEDROCK + AWS_KEYS;

describe('the Bedrock proxy URL: message on every target, plugin on ec2', () => {
  it.each([['eks', BEDROCK, PROXY], ['ec2', BEDROCK, PROXY], ['minikube', LOCAL_BEDROCK, PROXY], ['docker', LOCAL_BEDROCK, DOCKER_PROXY]])(
    'reaches message on %s for backend=bedrock (that target\'s ask-agent address)', (target, env, url) => {
      const r = resolve(env, target);
      expect([r.stderr, r.status]).toEqual(['', 0]);
      expect(r.message.PLATFORM_MODEL_BEDROCK_PROXY_URL).toBe(url);
      expect(r.out.PLATFORM_MODEL_BEDROCK_PROXY_URL).toBeUndefined();
      expect(r.plugin).toEqual(target === 'ec2' ? { PLATFORM_MODEL_BEDROCK_PROXY_URL: PROXY } : {});
    });

  it.each([['ec2', SELF_HOSTED], ['ec2', DISABLED], ['eks', SELF_HOSTED], ['minikube', DISABLED], ['docker', SELF_HOSTED]])(
    'reaches nobody on %s for %j (no Bedrock to proxy)', (target, env) => {
      const r = resolve(env, target);
      expect(r.status).toBe(0);
      expect(r.message.PLATFORM_MODEL_BEDROCK_PROXY_URL).toBeUndefined();
      expect(r.plugin).toEqual({});
    });

  it('pb_platform_model_resources builds message\'s ConfigMap on every k8s target and plugin\'s on ec2', () => {
    const fn = read('deploy/bin/k8s-resources.sh');
    expect(fn).toMatch(/pb_configmap platform-model-message-env --from-env-file/);
    expect(fn).toMatch(/\[ "\$2" != ec2 \] \|\| pb_configmap platform-model-plugin-env --from-env-file/);
  });
});

describe('the proxy itself has AWS credentials (docker / minikube: the .env keys)', () => {
  it.each(['minikube', 'docker'])('%s refuses backend=bedrock without AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY', (target) => {
    for (const env of [BEDROCK, `${BEDROCK}AWS_ACCESS_KEY_ID=AKIA${'X'.repeat(16)}\n`, `${BEDROCK}AWS_SECRET_ACCESS_KEY=${'s'.repeat(40)}\n`]) {
      const r = resolve(env, target);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY/);
    }
    expect(resolve(LOCAL_BEDROCK, target).status).toBe(0);
  });

  it.each(['eks', 'ec2'])('%s needs no keys (Pod Identity / the instance role)', (target) => {
    expect(resolve(BEDROCK, target).status).toBe(0);
  });

  it('docker ask-agent receives the keys; minikube ask-agent reads app-env / app-secrets, where the split puts them', () => {
    const compose = parseDocument(read('deploy/local/docker/docker-compose.yml'), { merge: true }).toJSON() as Doc;
    const env = compose.services['ask-agent'].environment;
    for (const k of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_REGION']) expect([k, env[k]]).toEqual([k, `\${${k}:-}`]);
    const dir = tmp('pm-split-aws-');
    writeFileSync(join(dir, 'clean.env'), `AWS_REGION=us-east-1\n${AWS_KEYS}AWS_SESSION_TOKEN=${'t'.repeat(30)}\n`);
    const r = spawnSync('bash', ['-c', `. "${K8S_RES}" >/dev/null 2>&1; pb_split_app_env "${dir}/clean.env" "${dir}/cfg" "${dir}/sec"`], { encoding: 'utf-8' });
    expect(r.status).toBe(0);
    const all = readFileSync(join(dir, 'cfg'), 'utf-8') + readFileSync(join(dir, 'sec'), 'utf-8');
    for (const k of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_REGION']) expect(all).toContain(`${k}=`);
    const c = containersOf(deployments('deploy/local/minikube').find((x) => x.d.metadata.name === 'ask-agent')!.d).find((x) => x.name === 'ask-agent')!;
    const from = (c.envFrom ?? []).map((e) => e.configMapRef?.name ?? e.secretRef?.name);
    expect(from).toEqual(expect.arrayContaining(['app-env', 'app-secrets']));
  });
});

/** Every egress rule of every policy selecting `app` that reaches `cidr` on :80. */
const reachesCidr = (target: string, app: string, cidr: string) => yamlDocs<Doc>(`${target}/k8s/networkpolicy.yaml`)
  .filter((d) => d.kind === 'NetworkPolicy' && d.spec?.podSelector?.matchLabels?.app === app && (d.spec.policyTypes ?? []).includes('Egress'))
  .flatMap((d) => d.spec.egress ?? [])
  .some((r: Doc) => (r.to ?? []).some((t: Doc) => t.ipBlock?.cidr === cidr) && (r.ports ?? []).some((p: Doc) => Number(p.port) === 80));

describe('message holds NO AWS credentials anywhere', () => {
  it.each(K8S_TARGETS)('%s: no IMDS or credential-endpoint egress, and the AWS keys pinned empty', (target) => {
    expect(reachesCidr(target, 'message', '169.254.169.254/32')).toBe(false);
    expect(reachesCidr(target, 'message', '169.254.170.23/32')).toBe(false);
    const c = containersOf(deployments(target).find((x) => x.d.metadata.name === 'message')!.d).find((x) => x.name === 'message')!;
    const env = Object.fromEntries((c.env ?? []).map((e: Doc) => [e.name, e]));
    for (const k of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN']) expect([k, env[k]]).toEqual([k, { name: k, value: '' }]);
  });

  it('eks: message is not a Bedrock service account', () => {
    const sas = read('deploy/aws/eks/bin/bedrock-grant.sh').match(/^PB_BEDROCK_SAS="([^"]+)"$/m)![1]!.split(/\s+/);
    expect(sas).not.toContain('message');
  });

  it('docker: the AWS keys reach message empty, and no AWS region or token', () => {
    const compose = parseDocument(read('deploy/local/docker/docker-compose.yml'), { merge: true }).toJSON() as Doc;
    const env = compose.services.message.environment;
    expect([env.AWS_ACCESS_KEY_ID, env.AWS_SECRET_ACCESS_KEY]).toEqual(['', '']);
    expect(env.AWS_SESSION_TOKEN).toBeUndefined();
    expect(env.AWS_REGION).toBeUndefined();
  });
});

const admitsIngress = (target: string, file: string, app: string, from: string, port: number) => yamlDocs<Doc>(`${target}/k8s/${file}`)
  .filter((d) => d.kind === 'NetworkPolicy' && d.spec?.podSelector?.matchLabels?.app === app && (d.spec.policyTypes ?? []).includes('Ingress'))
  .flatMap((d) => d.spec.ingress ?? [])
  .some((r: Doc) => (r.from ?? []).some((f: Doc) => f.podSelector?.matchLabels?.app === from) && (r.ports ?? []).some((p: Doc) => Number(p.port) === port));
const meshAdmits = (target: string, file: string, app: string, sa: string, port: string) => yamlDocs<Doc>(`${target}/k8s/${file}`)
  .filter((d) => d.kind === 'AuthorizationPolicy' && d.spec?.selector?.matchLabels?.app === app && d.spec.action === 'ALLOW')
  .flatMap((d) => d.spec.rules ?? [])
  .some((r: Doc) => (r.from ?? []).some((f: Doc) => (f.source?.principals ?? []).includes(`cluster.local/ns/pipeline-builder/sa/${sa}`))
    && (r.to ?? []).some((t: Doc) => (t.operation?.ports ?? []).includes(port)));
const egressOpenTo = (target: string, app: string) => yamlDocs<Doc>(`${target}/k8s/networkpolicy.yaml`)
  .some((d) => d.kind === 'NetworkPolicy' && d.metadata.name === 'allow-internal-egress'
    && !(d.spec.podSelector.matchExpressions?.[0]?.values ?? []).includes(app)
    && (d.spec.egress ?? []).some((r: Doc) => (r.to ?? []).some((t: Doc) => t.podSelector && Object.keys(t.podSelector).length === 0)));

describe.each(K8S_TARGETS)('%s: message and plugin reach the proxy, message reaches the self-hosted model', (target) => {
  it('ask-agent admits message on :3000 (NetworkPolicy + mesh), and message may egress in-namespace', () => {
    expect(admitsIngress(target, 'networkpolicy.yaml', 'ask-agent', 'message', 3000)).toBe(true);
    expect(meshAdmits(target, 'istio.yaml', 'ask-agent', 'message', '3000')).toBe(true);
    expect(egressOpenTo(target, 'message')).toBe(true);
  });

  it('ask-agent admits plugin exactly on ec2 (plugin has Pod Identity on eks, the .env keys on minikube)', () => {
    const ec2 = target === 'deploy/aws/ec2';
    expect(admitsIngress(target, 'networkpolicy.yaml', 'ask-agent', 'plugin', 3000)).toBe(ec2);
    expect(meshAdmits(target, 'istio.yaml', 'ask-agent', 'plugin', '3000')).toBe(ec2);
  });

  it('platform-model admits message on :11434 (NetworkPolicy + mesh), labelled so a switch away prunes it', () => {
    expect(admitsIngress(target, 'platform-model.yaml', 'platform-model', 'message', 11434)).toBe(true);
    expect(meshAdmits(target, 'platform-model.yaml', 'platform-model', 'message', '11434')).toBe(true);
  });

  it('plugin never reaches IMDS', () => {
    expect(reachesImds(target, 'plugin')).toBe(false);
  });
});

// ---- Offers sentiment: message's own settings ---------------------------------

describe('OFFERS_SENTIMENT_*: message only', () => {
  it.each(['deploy/aws/eks', 'deploy/aws/ec2', 'deploy/local/minikube', 'deploy/local/docker'])('%s/.env.example ships the defaults', (t) => {
    const env = read(`${t}/.env.example`);
    expect(env).toMatch(/^OFFERS_SENTIMENT_ENABLED=true$/m);
    expect(env).toMatch(/^OFFERS_SENTIMENT_MAX_PER_HOUR=200$/m);
  });

  it('the resolver hands them to message (defaults when unset), and nowhere else', () => {
    const r = resolve(DISABLED, 'eks');
    expect(r.message).toEqual({ OFFERS_SENTIMENT_ENABLED: 'true', OFFERS_SENTIMENT_MAX_PER_HOUR: '200' });
    const r2 = resolve(`${DISABLED}OFFERS_SENTIMENT_ENABLED=false\nOFFERS_SENTIMENT_MAX_PER_HOUR=50\n`, 'eks');
    expect(r2.message).toEqual({ OFFERS_SENTIMENT_ENABLED: 'false', OFFERS_SENTIMENT_MAX_PER_HOUR: '50' });
    expect(Object.keys(r2.out).some((k) => k.startsWith('OFFERS_'))).toBe(false);
  });

  it.each(['yes', 'True', '1'])('refuses OFFERS_SENTIMENT_ENABLED=%s', (v) => {
    const r = resolve(`${DISABLED}OFFERS_SENTIMENT_ENABLED=${v}\n`, 'eks');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('OFFERS_SENTIMENT_ENABLED');
  });

  it.each(['0', '-5', 'ten', '1.5'])('refuses OFFERS_SENTIMENT_MAX_PER_HOUR=%s', (v) => {
    const r = resolve(`${DISABLED}OFFERS_SENTIMENT_MAX_PER_HOUR=${v}\n`, 'eks');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('OFFERS_SENTIMENT_MAX_PER_HOUR');
  });

  it('docker passes them (and the Platform model and the proxy URL) to message alone', () => {
    const compose = parseDocument(read('deploy/local/docker/docker-compose.yml'), { merge: true }).toJSON() as Doc;
    const msg = compose.services.message.environment;
    expect(msg.OFFERS_SENTIMENT_ENABLED).toBe('${OFFERS_SENTIMENT_ENABLED:-true}');
    expect(msg.OFFERS_SENTIMENT_MAX_PER_HOUR).toBe('${OFFERS_SENTIMENT_MAX_PER_HOUR:-200}');
    expect(msg.PLATFORM_MODEL_BEDROCK_PROXY_URL).toBe('${PLATFORM_MODEL_BEDROCK_PROXY_URL:-}');
    for (const k of ['PLATFORM_MODEL_ENABLED', 'PLATFORM_MODEL_BACKEND', 'AI_BEDROCK_PROFILES', 'OPENAI_COMPATIBLE_BASE_URL', 'OPENAI_COMPATIBLE_MODELS']) expect(Object.keys(msg)).toContain(k);
    for (const [name, svc] of Object.entries(compose.services as Record<string, Doc>)) {
      if (name === 'message') continue;
      for (const k of Object.keys(svc.environment ?? {})) expect([name, k, /^(OFFERS_SENTIMENT_|PLATFORM_MODEL_BEDROCK_PROXY_URL$)/.test(k)]).toEqual([name, k, false]);
    }
    expect(read('deploy/local/docker/bin/setup.sh')).toMatch(/pb_platform_model_env "\$DEPLOY_DIR\/\.env" docker "\$PB_PM_ENV" "" "\$PB_PM_MESSAGE_ENV"/);
  });
});

// ---- env cloud keys: services never use them ----------------------------------

describe('env cloud keys are gone from every target', () => {
  const KEYS = /^#?\s*(ANTHROPIC_API_KEY|OPENAI_API_KEY|GOOGLE_GENERATIVE_AI_API_KEY|XAI_API_KEY|AWS_BEARER_TOKEN_BEDROCK)=/m;
  it.each(['deploy/aws/eks', 'deploy/aws/ec2', 'deploy/local/minikube', 'deploy/local/docker'])('%s/.env.example names none, commented or not', (t) => {
    expect(read(`${t}/.env.example`)).not.toMatch(KEYS);
  });

  it('no compose service and no k8s manifest passes one', () => {
    const compose = parseDocument(read('deploy/local/docker/docker-compose.yml'), { merge: true }).toJSON() as Doc;
    for (const [name, svc] of Object.entries(compose.services as Record<string, Doc>)) {
      for (const k of Object.keys(svc.environment ?? {})) {
        expect([name, k, /^(ANTHROPIC_API_KEY|OPENAI_API_KEY|GOOGLE_GENERATIVE_AI_API_KEY|XAI_API_KEY|AWS_BEARER_TOKEN_BEDROCK)$/.test(k)]).toEqual([name, k, false]);
      }
    }
    for (const t of K8S_TARGETS) {
      for (const { d } of deployments(t)) expect([t, d.metadata.name, /ANTHROPIC_API_KEY|OPENAI_API_KEY|GOOGLE_GENERATIVE_AI_API_KEY|XAI_API_KEY|AWS_BEARER_TOKEN_BEDROCK/.test(JSON.stringify(d))]).toEqual([t, d.metadata.name, false]);
    }
  });
});

// ---- docker -----------------------------------------------------------------

describe('docker compose: the platform anchor', () => {
  const compose = parseDocument(read('deploy/local/docker/docker-compose.yml'), { merge: true }).toJSON() as Doc;
  const raw = parseDocument(read('deploy/local/docker/docker-compose.yml')).toJSON() as Doc;

  it('passes AWS_REGION, AWS_SESSION_TOKEN and the platform settings to pipeline, plugin and ask-agent', () => {
    for (const s of SERVICES) {
      const want = [
        'AWS_REGION', 'AWS_SESSION_TOKEN', 'PLATFORM_MODEL_ENABLED', 'PLATFORM_MODEL_BACKEND', 'AI_BEDROCK_PROFILES',
        'PLATFORM_MODEL_SCHEDULE_ENABLED', 'PLATFORM_MODEL_SCHEDULE_TIMEZONE', 'PLATFORM_MODEL_SCHEDULE_UP', 'PLATFORM_MODEL_SCHEDULE_DOWN',
        'OPENAI_COMPATIBLE_BASE_URL', 'OPENAI_COMPATIBLE_MODELS',
      ];
      expect([s, Object.keys(compose.services[s].environment)]).toEqual([s, expect.arrayContaining(want)]);
    }
  });

  it('keeps the platform settings out of the shared x-ai-env, and away from reporting', () => {
    expect(Object.keys(raw['x-ai-env'])).not.toEqual(expect.arrayContaining(['PLATFORM_MODEL_ENABLED']));
    for (const k of Object.keys(raw['x-ai-env'])) expect([k, /^(PLATFORM_MODEL_|AI_BEDROCK_PROFILES|OPENAI_COMPATIBLE_)/.test(k)]).toEqual([k, false]);
    for (const k of Object.keys(compose.services.reporting.environment)) expect(['reporting', k, /^(PLATFORM_MODEL_|AI_BEDROCK_PROFILES|OPENAI_COMPATIBLE_)/.test(k)]).toEqual(['reporting', k, false]);
  });

  it('runs the platform-model service under the platform-model profile', () => {
    expect(compose.services['platform-model'].profiles).toEqual(['platform-model']);
  });

  it('setup.sh starts the profile exactly for backend=self-hosted, and refuses a mismatch', () => {
    const s = read('deploy/local/docker/bin/setup.sh');
    expect(s).toMatch(/--profile platform-model/);
    expect(s).toMatch(/PB_PLATFORM_MODEL_SELF_HOSTED/);
    expect(s).toMatch(/COMPOSE_PROFILES[\s\S]*platform-model[\s\S]*ERROR/);
  });
});

// ---- The gate: nothing in deploy says the old names --------------------------

describe('the removed names are gone from every deploy file', () => {
  it('no deploy file names AI_DEFAULT_PROVIDER, AI_FAILOVER_PROVIDERS, BEDROCK_ENABLED, ASK_SCHEDULE_ or ask-model', () => {
    const pattern = 'Local model|ask-model|ASK_SCHEDULE_|AI_DEFAULT_PROVIDER|AI_DEFAULT_MODEL|AI_FAILOVER_PROVIDERS|BEDROCK_ENABLED|ASK_MODEL=';
    const paths = ['deploy', 'test/deploy-contracts/test', ':!test/deploy-contracts/test/platform-model-contract.test.ts'];
    const r = spawnSync('git', ['grep', '--untracked', '-l', '-i', '-E', pattern, '--', ...paths], { cwd: REPO_ROOT, encoding: 'utf-8' });
    expect(r.stdout.split('\n').filter(Boolean)).toEqual([]);
  });

  it('no alert, promtool case or dashboard is left on the failover series (one backend has nothing to fail over to)', () => {
    const r = spawnSync('git', ['grep', '--untracked', '-l', '-E', 'ai_failover_total|AskFailoverHigh', '--', 'deploy'], { cwd: REPO_ROOT, encoding: 'utf-8' });
    expect(r.stdout.split('\n').filter(Boolean)).toEqual([]);
  });

  it.each(['deploy/aws/eks', 'deploy/aws/ec2', 'deploy/local/minikube', 'deploy/local/docker'])('%s pages on Platform-model AI errors only (key_source="platform")', (target) => {
    const groups = (parseDocument(read(`${target}/config/prometheus/alert-rules.yml`)).toJSON() as Doc).groups as Doc[];
    const rules = groups.flatMap((g) => g.rules as Doc[]);
    for (const name of ['AIProviderErrorBurst', 'AskErrorRatioHigh']) {
      const expr: string = rules.find((r) => r.alert === name)!.expr;
      const selectors = expr.match(/ai_requests_total\{[^}]*\}/g)!;
      expect(selectors.length).toBeGreaterThan(0);
      for (const sel of selectors) expect([name, sel]).toEqual([name, expect.stringContaining('key_source="platform"')]);
    }
  });

  it('post-provision-smoke.sh probes the Platform model from ask-agent (check 5)', () => {
    const s = read('deploy/bin/post-provision-smoke.sh');
    expect(s).toMatch(/5\. Platform model/);
    expect(s).toMatch(/exec[^\n]*ask-agent/);
    expect(s).toMatch(/AccessDenied/);
  });
});
