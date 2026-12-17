// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `inspect_pipeline_step`'s internals: what one step runs and with which env,
 * read through pipeline-core's step plan (the build's own merge and order) and
 * the step builder's own additions (createCodeBuildStep, stage-builder,
 * pipeline-builder's synth step).
 */

import { isFailOnlyCategory, managedToolchainRefName, stepExemptionPluginMismatch } from '@pipeline-builder/api-core';
import {
  buildStepCommands, buildStepEnv, explainBuiltStepEnv, pipelineScopeMetadata, PluginType, resolveFailureBehavior,
  SECURITY_REPORT_KEY_ENV, SECURITY_REPORT_UPLOAD_ENV, stepUploadsReports,
} from '@pipeline-builder/pipeline-core';
import type { MetaDataType, PluginStepRef, StepExemptionGate } from '@pipeline-builder/pipeline-core';

import { CAP, commandLists, isSecretName, isTemplated, MAX, stringList } from './shape.js';
import { asArray, asRecord, asUntrusted, unwrap } from '../../tool-helpers.js';
import type { Unavailable } from '../../tool-helpers.js';

/** pipeline-core's reserved metadata namespace (CDK construct props, never env). */
const CDK_PREFIX = 'aws:cdk:';

/** Metadata keys that replace a step's programmatic commands (pipeline-core metadata-builder, lower-case as it reads them). */
const COMMAND_OVERRIDE_KEYS = [
  'aws:cdk:pipelines:codebuildstep:installcommands',
  'aws:cdk:pipelines:codebuildstep:commands',
  'aws:cdk:pipelines:shellstep:installcommands',
  'aws:cdk:pipelines:shellstep:commands',
] as const;

/** The metadata key that replaces a step's timeout. */
const TIMEOUT_OVERRIDE_KEY = 'aws:cdk:pipelines:codebuildstep:timeout';

/** A positive whole number of minutes (pipeline-core `asInt`), else undefined. */
function minutes(v: unknown): number | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const n = typeof v === 'number' ? v : Number(String(v).trim());
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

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
  return {
    key: ref.label,
    stage: typeof stageName === 'string' ? stageName : null,
    plugin: { name: ref.name, ...(ref.publisher ? { publisher: ref.publisher } : {}), ...(ref.alias ? { alias: ref.alias } : {}) },
    ...(managedToolchainRefName(ref) ? { managedToolchain: true } : {}),
    ...(typeof cfg.position === 'string' ? { position: cfg.position } : {}),
    ...(typeof cfg.failureBehavior === 'string' ? { failureBehavior: cfg.failureBehavior } : {}),
  };
}

/** Record of string values only (a step's `env`). */
function stringRecord(v: unknown): Record<string, string> {
  return Object.fromEntries(Object.entries(asRecord(v)).filter((e): e is [string, string] => typeof e[1] === 'string'));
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

/** One env row as the model reads it. */
interface EnvRow { name: string; value: string; setBy: string[]; valueFrom: 'plugin' | 'pipeline' | 'build' | 'secret' }

/**
 * What one step runs: the commands in run order and every env variable with
 * where it was set. A value the PIPELINE set (step env, or pipeline metadata)
 * and any secret-named value are withheld; a plugin default is shown, masked.
 */
export function explainStep(
  rec: Record<string, unknown>, props: Record<string, unknown>, ref: PluginStepRef, stepConfig: Record<string, unknown>, exemptions: ExemptionsRead,
): Record<string, unknown> {
  if (rec.pluginType === PluginType.MANUAL_APPROVAL_STEP) {
    // The builder returns a bare ManualApprovalStep: no commands, env, secrets or compute.
    return {
      runs: { note: 'A manual approval step: it runs no commands; the pipeline waits for an approver.' },
      env: [],
      secretEnv: [],
      timeoutMinutes: null,
    };
  }

  const synth = ref.path === 'synth';
  // The pipeline's own metadata layer for this step: synth: global ←
  // defaults.metadata ← synth.metadata (pipeline-builder); a stage step:
  // global ← defaults.metadata ← plugin-ref metadata ← step metadata
  // (stage-builder). The plugin's own metadata goes under it (createCodeBuildStep).
  const pipelineMeta: MetaDataType = synth
    ? pipelineScopeMetadata(props)
    : {
      ...pipelineScopeMetadata({ global: props.global, defaults: props.defaults }),
      ...asRecord(asRecord(stepConfig.plugin).metadata),
      ...asRecord(stepConfig.metadata),
    } as MetaDataType;
  const merged = { ...asRecord(rec.metadata), ...pipelineMeta } as MetaDataType;

  // Env in build order, as pipeline-core's step builder assembles it: plugin ←
  // metadata ← step, then its Secrets Manager variables and the action env. A
  // secret that only the builder sets is listed under secretEnv, not here.
  const pluginEnv = stringRecord(rec.env);
  const customEnv = stringRecord(stepConfig.env);
  const secrets = asArray(rec.secrets).map(asRecord)
    .filter((s): s is { name: string; required?: boolean } => typeof s.name === 'string')
    .map((s) => ({ name: s.name, required: s.required === true }));
  const rows: EnvRow[] = explainBuiltStepEnv({ env: pluginEnv, secrets }, merged, customEnv)
    .filter((e) => !(e.setBy.length === 1 && e.setBy[0] === 'secret'))
    .map((e) => {
      const last = e.setBy[e.setBy.length - 1]!;
      const pipelineSet = last === 'step' || (last === 'metadata' && Object.hasOwn(pipelineMeta, e.name));
      return { name: e.name, value: e.value, setBy: [...e.setBy], valueFrom: last === 'secret' || last === 'build' ? last : pipelineSet ? 'pipeline' : 'plugin' };
    });
  const reportUpload = stepUploadsReports(buildStepEnv({ env: pluginEnv }, merged, customEnv));

  const env = rows.slice(0, MAX.stepEnv).map((e) => {
    const secretNamed = isSecretName(e.name);
    const withheld = e.valueFrom === 'secret' ? 'injected from Secrets Manager'
      : secretNamed ? 'secret-named'
        : e.valueFrom === 'pipeline' ? 'set by the pipeline — read it with inspect_pipeline' : null;
    return {
      name: e.name,
      setBy: e.setBy,
      valueFrom: e.valueFrom,
      value: withheld ? null : asUntrusted(e.value, CAP.envValue),
      ...(withheld ? { withheld } : {}),
      ...(e.valueFrom !== 'secret' && isTemplated(e.value) ? { resolvedAt: 'build' } : {}),
    };
  });

  const failureBehavior = synth
    ? undefined
    : resolveFailureBehavior(
      typeof rec.category === 'string' ? rec.category : undefined,
      (stepConfig.failureBehavior ?? rec.failureBehavior) as 'fail' | 'warn' | 'ignore' | undefined,
    );
  const exemption = exemptionOf(exemptions, ref, rec);
  const plan = buildStepCommands(
    {
      installCommands: stringList(rec.installCommands),
      commands: stringList(rec.commands),
      primaryOutputDirectory: typeof rec.primaryOutputDirectory === 'string' ? rec.primaryOutputDirectory : null,
    },
    {
      preInstallCommands: stringList(stepConfig.preInstallCommands),
      postInstallCommands: stringList(stepConfig.postInstallCommands),
      preCommands: stringList(stepConfig.preCommands),
      postCommands: stringList(stepConfig.postCommands),
    },
    failureBehavior,
    exemption.gate,
  );
  const overrides = Object.keys(merged).filter((k) => k.startsWith(CDK_PREFIX)).slice(0, MAX.entries);
  const replacedBy = COMMAND_OVERRIDE_KEYS.filter((k) => merged[k] !== undefined);
  // The synth step is built without a programmatic timeout; a stage step's is
  // the step's, else the plugin's. A metadata timeout replaces either.
  const timeout = minutes(merged[TIMEOUT_OVERRIDE_KEY]) ?? (synth ? undefined : minutes(stepConfig.timeout ?? rec.timeout));

  return {
    runs: {
      ...commandLists(plan.installCommands, plan.commands, MAX.stepCommands),
      ...(failureBehavior ? { failureBehavior } : {}),
      ...(replacedBy.length ? { replacedByMetadata: replacedBy } : {}),
      note: replacedBy.length
        ? 'Install and build commands as the build renders them — but the metadata keys in replacedByMetadata replace them in the built step.'
        : 'Install and build commands in run order, as the build renders them.',
    },
    ...(exemption.shown ? { exemption: exemption.shown } : {}),
    env,
    secretEnv: [
      ...asArray(rec.secrets).map(asRecord).filter((s) => typeof s.name === 'string').slice(0, MAX.entries).map((s) => ({
        name: String(s.name).slice(0, CAP.name),
        required: s.required === true,
        injected: s.required === true,
        value: null,
        from: s.required === true ? 'the organization\'s Secrets Manager secret, injected at build' : 'not injected (optional): only where an operator provisioned it',
      })),
      ...(reportUpload
        ? [{ name: SECURITY_REPORT_KEY_ENV, required: true, injected: true, value: null, from: `the organization's report-upload key (Secrets Manager), injected because ${SECURITY_REPORT_UPLOAD_ENV} is true` }]
        : []),
    ],
    ...(overrides.length ? { metadataOverrides: overrides, metadataOverridesNote: 'These aws:cdk:* metadata keys override the build step\'s CodeBuild settings (and can replace its commands or env).' } : {}),
    timeoutMinutes: timeout ?? null,
  };
}
