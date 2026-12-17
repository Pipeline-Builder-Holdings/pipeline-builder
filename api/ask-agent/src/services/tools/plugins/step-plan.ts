// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `inspect_pipeline_step`'s internals: what one step runs and with which env,
 * read through pipeline-core's step plan (the build's own merge and order) and
 * the step builder's own additions (createCodeBuildStep, stage-builder,
 * pipeline-builder's synth step).
 */

import { isFailOnlyCategory, managedToolchainRefName, PLUGIN_FAILURE_BEHAVIORS, stepExemptionPluginMismatch } from '@pipeline-builder/api-core';
import {
  buildStepCommands, builtStepKind, builtStepTimeoutMinutes, explainBuiltStepEnv, pipelineScopeMetadata, SECURITY_REPORT_UPLOAD_ENV,
  stepCommandOverrideKeys, stepMetadataOverrideKeys, stepPlanInputs,
} from '@pipeline-builder/pipeline-core';
import type { BuiltStepInput, ExplainedEnvVar, PluginStepRef, StepExemptionGate, StepPlanInputs } from '@pipeline-builder/pipeline-core';

import { commandLists, isSecretName, isTemplated, MAX, stringList } from './shape.js';
import { asArray, asRecord, asUntrusted, unwrap } from '../../tool-helpers.js';
import type { Unavailable } from '../../tool-helpers.js';
import { CAP } from '../shapes.js';

/** The step's own config object (`props.synth`, or `props.stages[i].steps[j]`). */
export function stepConfigOf(props: Record<string, unknown>, ref: PluginStepRef): Record<string, unknown> {
  if (ref.path === 'synth') return asRecord(props.synth);
  const m = /^stages\[(\d+)\]\.steps\[(\d+)\]$/.exec(ref.path);
  if (!m) return {};
  return asRecord(asArray(asRecord(asArray(props.stages)[Number(m[1])]).steps)[Number(m[2])]);
}

/** A step-list row. */
export function stepSummary(ref: PluginStepRef, props: Record<string, unknown>): Record<string, unknown> & { key: string } {
  const cfg = stepConfigOf(props, ref);
  const stage = /^stages\[(\d+)\]/.exec(ref.path);
  const stageName = stage ? asRecord(asArray(props.stages)[Number(stage[1])]).stageName : null;
  // Names the pipeline author wrote: capped like every other tenant string (a key
  // past CAP.stepKey could not be asked for anyway).
  return {
    key: ref.label.slice(0, CAP.stepKey),
    stage: typeof stageName === 'string' ? asUntrusted(stageName, CAP.name) : null,
    plugin: {
      name: asUntrusted(ref.name, CAP.name),
      ...(ref.publisher ? { publisher: ref.publisher } : {}),
      ...(ref.alias ? { alias: asUntrusted(ref.alias, CAP.name) } : {}),
    },
    ...(managedToolchainRefName(ref) ? { managedToolchain: true } : {}),
    // Only the values the build reads: anything else is the pipeline author's free text.
    ...(cfg.position === 'pre' || cfg.position === 'post' ? { position: cfg.position } : {}),
    ...((PLUGIN_FAILURE_BEHAVIORS as readonly unknown[]).includes(cfg.failureBehavior) ? { failureBehavior: cfg.failureBehavior } : {}),
  };
}

/** `GET /pipelines/:id/step-exemptions?active=true`, settled; null when not read (the synth step). */
export type ExemptionsRead = { ok: true; value: unknown } | { ok: false; unavailable: Unavailable } | null;

/**
 * The exemption synth applies to this step (stage-builder `activeExemption`):
 * the approved, unexpired one for its key, when its plugin is a security
 * plugin and still the name, version and image it was granted for.
 */
function exemptionOf(read: ExemptionsRead, ref: PluginStepRef, rec: Record<string, unknown>): { gate?: StepExemptionGate; shown?: Record<string, unknown> } {
  if (read === null) return {};
  const security = isFailOnlyCategory(typeof rec.category === 'string' ? rec.category : null);
  if (!read.ok) return security ? { shown: { unavailable: read.unavailable } } : {};
  const e = asArray(asRecord(unwrap(read.value)).exemptions).map(asRecord).find((x) => x.stepKey === ref.label);
  if (!e || typeof e.id !== 'string' || typeof e.expiresAt !== 'string') return {};
  const notApplied = (reason: string) => ({ shown: { id: e.id, applies: false, reason } });
  if (!security) return notApplied('Only a security step can be exempted, and this step\'s plugin is not one.');
  if (!(Date.parse(e.expiresAt) > Date.now())) return notApplied(`It expired at ${e.expiresAt}.`);
  const mismatch = stepExemptionPluginMismatch(
    { pluginName: String(e.pluginName), pluginVersion: String(e.pluginVersion), pluginDigest: typeof e.pluginDigest === 'string' ? e.pluginDigest : null },
    { name: String(rec.name), version: String(rec.version), imageDigest: typeof rec.imageDigest === 'string' ? rec.imageDigest : null },
  );
  if (mismatch) return notApplied(`It was granted for another plugin build: ${mismatch}. Request a new exemption for the step as it is now.`);
  return {
    gate: { id: e.id, expiresAt: e.expiresAt },
    shown: { id: e.id, applies: true, expiresAt: e.expiresAt, note: 'Its scan runs, but a failure does not stop the pipeline before the expiry.' },
  };
}

/**
 * The build refuses the step (stepPlanInputs / metadataEnvDoors throw, as synth
 * does). The refusal's own text quotes tenant values, so the model gets this.
 */
const BUILD_REFUSES: Unavailable = {
  kind: 'error',
  message: 'The build would refuse this step: a step setting has a type it cannot run with (env, commands, timeout or failureBehavior), '
    + 'or a metadata env setting is not a JSON object. Read the step with inspect_pipeline.',
};

/** Where the model is told a value came from. */
type ValueFrom = 'platform' | 'plugin' | 'pipeline' | 'build' | 'secret';

/** A Secrets Manager row of secretEnv, by whose reference it is. */
const SECRET_FROM: Record<NonNullable<ExplainedEnvVar['secret']>, (row: ExplainedEnvVar) => string> = {
  'plugin-secret': () => 'the organization\'s Secrets Manager secret, injected at build',
  'report-key': () => `the organization's report-upload key (Secrets Manager), injected because ${SECURITY_REPORT_UPLOAD_ENV} is true`,
  'metadata-reference': (row) => `a Secrets Manager or Parameter Store reference set by the metadata key ${row.metadataKey ?? ''}`,
};

/** The model's copy of a list cut at `max`, with how many were left out. */
function cut<T>(rows: readonly T[], max: number, key: string): { shown: T[]; extra: Record<string, number> } {
  return { shown: rows.slice(0, max), extra: rows.length > max ? { [key]: rows.length - max } : {} };
}

/**
 * What one step runs: the commands in run order and every env variable with
 * where it was set, all read through pipeline-core's step plan (the build's own
 * inputs, merge and order). A value the PIPELINE set (step env, pipeline
 * metadata, a metadata env door), a platform-wide value and any secret-named
 * value are withheld; a plugin default is shown, masked.
 */
export function explainStep(
  rec: Record<string, unknown>, props: Record<string, unknown>, ref: PluginStepRef, stepConfig: Record<string, unknown>, exemptions: ExemptionsRead,
): Record<string, unknown> {
  const synth = ref.path === 'synth';
  const category = typeof rec.category === 'string' ? rec.category : null;
  // The pipeline's inputs for this step, as synth derives them.
  let plan: StepPlanInputs;
  try {
    plan = stepPlanInputs(
      pipelineScopeMetadata({ global: props.global, defaults: props.defaults }),
      synth ? { synth: stepConfig } : { stage: stepConfig },
      { category, failureBehavior: typeof rec.failureBehavior === 'string' ? rec.failureBehavior : null, timeout: typeof rec.timeout === 'number' ? rec.timeout : null },
      ref.label,
    );
  } catch {
    return { unavailable: BUILD_REFUSES };
  }
  const step: BuiltStepInput = {
    plugin: {
      name: typeof rec.name === 'string' ? rec.name : null,
      version: typeof rec.version === 'string' ? rec.version : null,
      pluginType: typeof rec.pluginType === 'string' ? rec.pluginType : null,
      buildType: typeof rec.buildType === 'string' ? rec.buildType : null,
      env: Object.fromEntries(Object.entries(asRecord(rec.env)).filter((e): e is [string, string] => typeof e[1] === 'string')),
      metadata: asRecord(rec.metadata) as BuiltStepInput['plugin']['metadata'],
      secrets: asArray(rec.secrets).map(asRecord)
        .filter((s): s is { name: string; required?: boolean } => typeof s.name === 'string')
        .map((s) => ({ name: s.name, required: s.required === true })),
    },
    metadata: plan.metadata,
    env: plan.customization.env,
    timeout: plan.timeout,
    network: plan.network,
  };

  const kind = builtStepKind(step);
  if (kind === 'manual-approval') {
    // The builder returns a bare ManualApprovalStep: no commands, env, secrets or compute.
    return {
      runs: { note: 'A manual approval step: it runs no commands; the pipeline waits for an approver.' },
      env: [],
      secretEnv: [],
      timeoutMinutes: null,
    };
  }

  let explained: ExplainedEnvVar[];
  try {
    explained = explainBuiltStepEnv(step, ref.label);
  } catch {
    return { unavailable: BUILD_REFUSES };
  }

  // Env rows: every variable whose winning value is not a secret reference set
  // only by the builder (those are secretEnv).
  const valueFrom = (e: ExplainedEnvVar): ValueFrom => {
    const last = e.setBy[e.setBy.length - 1]!;
    if (e.secret) return 'secret';
    if (last === 'build' || last === 'platform') return last;
    if (last === 'step') return 'pipeline';
    if (last === 'metadata' || last === 'metadata-env') return e.metadataKey !== undefined && Object.hasOwn(plan.metadata, e.metadataKey) ? 'pipeline' : 'plugin';
    return 'plugin';
  };
  const envRows = explained.filter((e) => !(e.secret && e.setBy.every((s) => s === 'secret' || s === 'metadata-env')));
  const env = cut(envRows, MAX.stepEnv, 'envNotShown');
  const envShown = env.shown.map((e) => {
    const from = valueFrom(e);
    const withheld = from === 'secret' ? 'injected from Secrets Manager'
      : from === 'platform' ? 'set by the platform for every CodeBuild step of the pipeline'
        : isSecretName(e.name) ? 'secret-named'
          : from === 'pipeline' ? 'set by the pipeline — read it with inspect_pipeline' : null;
    return {
      name: e.name,
      setBy: [...e.setBy],
      valueFrom: from,
      value: withheld ? null : asUntrusted(e.value, CAP.envValue),
      ...(withheld ? { withheld } : {}),
      ...(e.when ? { when: e.when } : {}),
      ...(from !== 'secret' && isTemplated(e.value) ? { resolvedAt: 'build' } : {}),
    };
  });

  // secretEnv: the Secrets Manager variables the built step carries, then the
  // plugin's optional secrets, which the build does not inject.
  const injected = explained.filter((e) => e.secret).map((e) => ({
    name: e.name.slice(0, CAP.name),
    ...(e.secret !== 'metadata-reference' ? { required: true } : {}),
    injected: true,
    value: null,
    from: SECRET_FROM[e.secret!](e),
  }));
  const optional = (step.plugin.secrets ?? []).filter((s) => !s.required && !explained.some((e) => e.name === s.name && e.secret)).map((s) => ({
    name: s.name.slice(0, CAP.name),
    required: false,
    injected: false,
    value: null,
    from: 'not injected (optional): only where an operator provisioned it',
  }));
  const secretEnv = cut([...injected, ...optional], MAX.entries, 'secretEnvNotShown');

  const exemption = exemptionOf(exemptions, ref, rec);
  const commands = buildStepCommands(
    {
      installCommands: stringList(rec.installCommands),
      commands: stringList(rec.commands),
      primaryOutputDirectory: typeof rec.primaryOutputDirectory === 'string' ? rec.primaryOutputDirectory : null,
    },
    plan.customization,
    plan.failureBehavior,
    exemption.gate,
  );
  const overrides = cut(stepMetadataOverrideKeys(step), MAX.entries, 'metadataOverridesNotShown');
  const replacedBy = stepCommandOverrideKeys(step);

  return {
    builtAs: kind === 'shell' ? 'ShellStep' : 'CodeBuildStep',
    runs: {
      ...commandLists(commands.installCommands, commands.commands, MAX.stepCommands),
      ...(plan.failureBehavior ? { failureBehavior: plan.failureBehavior } : {}),
      ...(replacedBy.length ? { replacedByMetadata: replacedBy } : {}),
      note: replacedBy.length
        ? 'Install and build commands as the build renders them — but the metadata keys in replacedByMetadata replace them in the built step.'
        : 'Install and build commands in run order, as the build renders them.',
    },
    ...(exemption.shown ? { exemption: exemption.shown } : {}),
    env: envShown,
    ...env.extra,
    secretEnv: secretEnv.shown,
    ...secretEnv.extra,
    ...(overrides.shown.length
      ? { metadataOverrides: overrides.shown, ...overrides.extra, metadataOverridesNote: 'These aws:cdk:* metadata keys override the build step\'s CodeBuild settings (and can replace its commands or env).' }
      : {}),
    // The synth step is built without a programmatic timeout; a metadata timeout replaces any.
    timeoutMinutes: builtStepTimeoutMinutes(step) ?? null,
  };
}
