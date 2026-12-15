#!/usr/bin/env node
// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * compare-platform-backends — the Platform model quality check an operator runs before choosing a backend.
 *
 * Runs one generation prompt per sample template (deploy/samples/templates/*)
 * through BOTH Platform-model backends, Amazon Bedrock and self-hosted, validates
 * each draft against the schema the pipeline service generates into
 * (PipelineGenerationSchema), and writes a side-by-side Markdown report.
 *
 * Each backend runs in its OWN child process with only that backend's settings
 * in the environment, exactly as a service sees them: ai-core registers the
 * chosen backend alone, so the two cannot share one process.
 *
 * Prerequisites:
 *   - built packages: `npx nx run-many -t compile -p @pipeline-builder/ai-core
 *     @pipeline-builder/pipeline` (the script imports packages/ai-core/lib and
 *     api/pipeline/lib/services/generation-schema.js);
 *   - Bedrock: AWS credentials allowed to invoke the profiles, and the models
 *     enabled in the Bedrock console;
 *   - self-hosted: the model port-forwarded, e.g.
 *       kubectl -n pipeline-builder port-forward svc/platform-model 11434:11434
 *     (docker: the platform-model service publishes nothing; use
 *       docker run --rm --network <project>_backend-network -p 11434:11434 alpine/socat
 *       tcp-listen:11434,fork,reuseaddr tcp-connect:platform-model:11434).
 *
 * Usage:
 *   node scripts/compare-platform-backends.mjs [--region us-east-1]
 *     [--bedrock-profiles us.anthropic.claude-haiku-5-5,us.anthropic.claude-sonnet-5-5]
 *     [--self-hosted-url http://127.0.0.1:11434/v1]
 *     [--self-hosted-model "qwen2.5:32b-instruct-ctx16k|Qwen 2.5 32B Instruct"]
 *     [--only bedrock|self-hosted] [--templates deploy/samples/templates]
 *     [--out platform-backends-report.md]
 *
 * Exit status: 0 when every draft that ran is schema-valid, 1 otherwise (or on
 * a usage error). The report is written either way.
 */

import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const AI_CORE = join(ROOT, 'packages/ai-core/lib/index.js');
const SCHEMA = join(ROOT, 'api/pipeline/lib/services/generation-schema.js');
const BACKENDS = ['bedrock', 'self-hosted'];

function parseArgs(argv) {
  const opts = {
    region: process.env.AWS_REGION || 'us-east-1',
    bedrockProfiles: '',
    selfHostedUrl: 'http://127.0.0.1:11434/v1',
    selfHostedModel: 'qwen2.5:32b-instruct-ctx16k|Qwen 2.5 32B Instruct',
    only: '',
    templates: join(ROOT, 'deploy/samples/templates'),
    out: join(process.cwd(), 'platform-backends-report.md'),
    worker: '',
  };
  const keys = { '--region': 'region', '--bedrock-profiles': 'bedrockProfiles', '--self-hosted-url': 'selfHostedUrl',
    '--self-hosted-model': 'selfHostedModel', '--only': 'only', '--templates': 'templates', '--out': 'out', '--worker': 'worker' };
  for (let i = 0; i < argv.length; i++) {
    const k = keys[argv[i]];
    if (!k || argv[i + 1] === undefined) throw new Error(`unknown or incomplete option: ${argv[i]}`);
    opts[k] = argv[++i];
  }
  if (opts.only && !BACKENDS.includes(opts.only)) throw new Error(`--only must be one of ${BACKENDS.join(', ')}`);
  if (opts.worker && !BACKENDS.includes(opts.worker)) throw new Error(`--worker must be one of ${BACKENDS.join(', ')}`);
  return opts;
}

/** The sample templates, each with the prompt a user would plausibly have typed for it. */
function loadTemplates(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(dir, d.name, 'template.json')))
    .map((d) => {
      const t = JSON.parse(readFileSync(join(dir, d.name, 'template.json'), 'utf-8'));
      const src = t.props?.synth?.source?.options ?? {};
      const stages = (t.props?.stages ?? []).map((s) => ({
        name: s.stageName,
        plugins: (s.steps ?? []).map((st) => st.plugin?.filter?.name ?? st.plugin?.name).filter(Boolean),
      }));
      const prompt = [
        `Create a CI/CD pipeline. ${t.description}`,
        `Source: the GitHub repository ${src.repo} on branch ${src.branch}.`,
        stages.length ? `Stages: ${stages.map((s) => `${s.name} (${s.plugins.join(', ')})`).join('; ')}.` : '',
        `Project "${t.name}", organization "acme".`,
      ].filter(Boolean).join(' ');
      return { name: t.name, prompt, repo: src.repo, plugins: stages.flatMap((s) => s.plugins) };
    });
}

/** Child-process body: one backend, every template. Prints one JSON line. */
async function worker(opts, backend) {
  const ai = await import(pathToFileURL(AI_CORE).href);
  const { PipelineGenerationSchema } = await import(pathToFileURL(SCHEMA).href);
  // Service mode: the Platform model is registered exactly as in pipeline,
  // plugin and ask-agent (the CLI keeps its env-key behaviour otherwise).
  ai.readEveryAiCoreSetting();
  const results = [];
  for (const t of loadTemplates(opts.templates)) {
    const started = Date.now();
    const row = { template: t.name, backend, ok: false };
    try {
      const sel = ai.resolveModelSelection({});
      row.provider = sel.provider; row.model = sel.modelId; row.keySource = sel.keySource;
      const r = await ai.generateText({
        model: sel.model,
        output: ai.Output.object({ schema: PipelineGenerationSchema }),
        system: 'You draft Pipeline Builder pipelines as JSON matching the given schema. Use the plugin names the user gives as plugin filter names.',
        prompt: t.prompt,
        maxRetries: 0,
      });
      const draft = r.output ?? r.experimental_output;
      const parsed = PipelineGenerationSchema.safeParse(draft);
      row.ok = parsed.success;
      row.issues = parsed.success ? [] : parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
      const text = JSON.stringify(draft ?? {});
      row.repoMatch = Boolean(t.repo) && text.includes(t.repo);
      row.pluginsFound = t.plugins.filter((p) => text.includes(`"${p}"`)).length;
      row.pluginsWanted = t.plugins.length;
      row.stages = Array.isArray(draft?.stages) ? draft.stages.length : 0;
      row.tokens = { input: r.usage?.inputTokens ?? null, output: r.usage?.outputTokens ?? null };
    } catch (e) {
      row.error = String(e?.message ?? e).replace(/\s+/g, ' ').slice(0, 300);
    }
    row.ms = Date.now() - started;
    results.push(row);
  }
  process.stdout.write(`${JSON.stringify(results)}\n`);
}

/** The environment one backend's child sees: that backend's settings and nothing of the other's. */
function backendEnv(opts, backend) {
  const env = { ...process.env, PLATFORM_MODEL_ENABLED: 'true', PLATFORM_MODEL_BACKEND: backend, PLATFORM_MODEL_SCHEDULE_ENABLED: 'false' };
  for (const k of Object.keys(env)) {
    if (/^(AI_BEDROCK_PROFILES|OPENAI_COMPATIBLE_|PLATFORM_MODEL_SCHEDULE_(TIMEZONE|UP|DOWN))/.test(k)) delete env[k];
  }
  // The platform env cloud keys refuse a service's start; keep them out here too.
  for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'XAI_API_KEY', 'AWS_BEARER_TOKEN_BEDROCK']) delete env[k];
  if (backend === 'bedrock') {
    env.AWS_REGION = opts.region;
    if (opts.bedrockProfiles) env.AI_BEDROCK_PROFILES = opts.bedrockProfiles;
  } else {
    env.OPENAI_COMPATIBLE_BASE_URL = opts.selfHostedUrl;
    env.OPENAI_COMPATIBLE_MODELS = opts.selfHostedModel;
    env.OPENAI_COMPATIBLE_CONTEXT_TOKENS = '16384';
    env.AI_REQUEST_TIMEOUT_MS = env.AI_REQUEST_TIMEOUT_MS || '600000';
  }
  return env;
}

function cell(r) {
  if (!r) return 'not run';
  if (r.error) return `ERROR: ${r.error}`;
  const v = r.ok ? 'valid' : `INVALID (${(r.issues ?? []).join('; ')})`;
  return `${v}; repo ${r.repoMatch ? 'yes' : 'no'}; plugins ${r.pluginsFound}/${r.pluginsWanted}; ${r.stages} stage(s); ${(r.ms / 1000).toFixed(1)}s; tokens ${r.tokens?.input ?? '?'}/${r.tokens?.output ?? '?'}`;
}

function report(templates, byBackend) {
  const lines = ['# Platform model: Bedrock vs self-hosted', '', `Generated ${new Date().toISOString()} from ${templates.length} sample template(s).`, ''];
  for (const b of BACKENDS) {
    const rows = byBackend[b];
    if (!rows) continue;
    const first = rows.find((r) => r.provider);
    const valid = rows.filter((r) => r.ok).length;
    lines.push(`- **${b}**: ${first ? `${first.provider} / ${first.model} (keySource ${first.keySource})` : 'no model resolved'}; ${valid}/${rows.length} schema-valid`);
  }
  lines.push('', '| Template | Bedrock | Self-hosted |', '|---|---|---|');
  for (const t of templates) {
    const pick = (b) => byBackend[b]?.find((r) => r.template === t.name);
    lines.push(`| ${t.name} | ${cell(pick('bedrock')).replace(/\|/g, '\\|')} | ${cell(pick('self-hosted')).replace(/\|/g, '\\|')} |`);
  }
  lines.push('', 'Prompts:', '');
  for (const t of templates) lines.push(`- **${t.name}**: ${t.prompt}`);
  return `${lines.join('\n')}\n`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.worker) return worker(opts, opts.worker);
  for (const f of [AI_CORE, SCHEMA]) {
    if (!existsSync(f)) throw new Error(`${f} is not built — compile ai-core and the pipeline service first`);
  }
  const templates = loadTemplates(opts.templates);
  if (templates.length === 0) throw new Error(`no template.json under ${opts.templates}`);
  const byBackend = {};
  let allValid = true;
  for (const b of opts.only ? [opts.only] : BACKENDS) {
    process.stderr.write(`running ${templates.length} prompt(s) on ${b}...\n`);
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...process.argv.slice(2), '--worker', b],
      { env: backendEnv(opts, b), encoding: 'utf-8', maxBuffer: 64 << 20 });
    const last = (r.stdout || '').trim().split('\n').pop();
    try {
      byBackend[b] = JSON.parse(last);
    } catch {
      const why = (r.stderr || r.stdout || `exit ${r.status}`).replace(/\s+/g, ' ').slice(0, 300);
      byBackend[b] = templates.map((t) => ({ template: t.name, backend: b, ok: false, error: why, ms: 0 }));
    }
    if (byBackend[b].some((x) => !x.ok)) allValid = false;
  }
  writeFileSync(opts.out, report(templates, byBackend));
  process.stderr.write(`report: ${opts.out}\n`);
  process.exitCode = allValid ? 0 : 1;
}

main().catch((e) => {
  process.stderr.write(`compare-platform-backends: ${e?.message ?? e}\n`);
  process.exitCode = 1;
});
