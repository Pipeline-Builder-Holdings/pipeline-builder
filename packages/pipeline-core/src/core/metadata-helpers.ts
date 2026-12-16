// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Metadata and string helpers that are FREE of `aws-cdk-lib`.
 *
 * Split out of `pipeline-helpers.ts` (which builds CodeBuild steps and therefore
 * pulls in the CDK) so the main `@pipeline-builder/pipeline-core` entry point can
 * export them without putting `aws-cdk-lib` on every consumer's import graph.
 * Anything here that needs a CDK type belongs in `pipeline-helpers.ts` instead.
 */

import { isFailOnlyCategory, STEP_EXEMPTION_UNTIL_ENV, type PluginFailureBehavior } from '@pipeline-builder/api-core';
import { CDK_METADATA_PREFIX, type MetaDataType } from './pipeline-types.js';

/**
 * THE way to read a boolean metadata value. `MetaDataType` admits strings, and
 * pipeline.json / API / CLI bodies routinely carry `"false"`, which plain
 * truthiness reads as enabled, so every boolean key goes through this.
 */
export function isTrue(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') return value.toLowerCase() === 'true';
  return false;
}

/**
 * Merge multiple metadata objects into one. Later sources override earlier ones.
 */
export function merge(...sources: Array<Partial<MetaDataType>>): MetaDataType {
  return Object.assign({}, ...sources) as MetaDataType;
}

/**
 * Extract non-namespaced metadata keys as environment variable strings.
 * Keys starting with 'aws:cdk:' are reserved for CDK construct props
 * (processed by metadata extraction functions) and are excluded here.
 *
 * All values are converted to strings for CodeBuild compatibility: a JSON
 * object becomes its JSON text (`String()` turned it into `[object Object]`),
 * and a null/undefined value sets nothing (not the text `null`/`undefined`).
 */
export function extractMetadataEnv(metadata: MetaDataType): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (key.startsWith(CDK_METADATA_PREFIX)) continue;
    if (value === undefined || value === null) continue;
    env[key] = typeof value === 'object' && !Array.isArray(value) ? JSON.stringify(value) : String(value);
  }
  return env;
}

/**
 * Resolve the effective failureBehavior: a plugin in a fail-only category
 * (api-core `FAIL_ONLY_PLUGIN_CATEGORIES`) always runs as 'fail'; otherwise the
 * authored value (default 'fail').
 *
 * A safety net for props that never went through the API. Every API entry
 * point refuses `warn` / `ignore` on such a step (FAILURE_BEHAVIOR_NOT_ALLOWED);
 * a CDK user synthesizing their own props (`PipelineBuilder` directly, a local
 * props file) is not refused. Synth runs the step as 'fail' and reports it
 * ({@link failureBehaviorPinned}, the `pipeline-builder:failure-behavior-pinned`
 * warning) rather than failing the synth.
 */
export function resolveFailureBehavior(category?: string, authored?: PluginFailureBehavior): PluginFailureBehavior {
  if (isFailOnlyCategory(category)) return 'fail';
  return authored ?? 'fail';
}

/** Did {@link resolveFailureBehavior} replace a declared `warn` / `ignore`? */
export function failureBehaviorPinned(category?: string, authored?: PluginFailureBehavior): boolean {
  return authored !== undefined && authored !== 'fail' && isFailOnlyCategory(category);
}

/**
 * The first command of a step's install and build phases: `cd` into the
 * `WORKDIR` metadata/env value (default `./`, the checked-out source). Quoted,
 * so a path with a space is one path rather than split and globbed.
 */
export const STEP_BOOTSTRAP_CMD = 'export WORKDIR="${WORKDIR:-./}"; cd "${WORKDIR}"';

/**
 * Wrap build commands based on failure behavior.
 * - 'fail' (default): No wrapping — commands fail the pipeline naturally.
 * - 'warn': Run commands with `set +e`, capture failures, log warnings, continue.
 * - 'ignore': Append `|| true` to each command — failures are silently swallowed.
 *
 * Only applied to build commands, not install commands (install failures should always stop the build).
 * CDK-free so `pipeline-manager plugin test` runs a plugin's commands exactly as
 * the CodeBuild step does.
 */
export function wrapCommandsForFailureBehavior(commands: string[], behavior?: 'fail' | 'warn' | 'ignore'): string[] {
  if (!behavior || behavior === 'fail') return commands;

  // Group each command and close the group on its OWN line. Appending the
  // handler as text after the command broke on two ordinary inputs:
  //  - a trailing `# comment` commented the handler out, so
  //    `npm audit # informational || true` exited 1 and failed a step marked
  //    `ignore` (or `warn`);
  //  - a heredoc whose last line is its terminator became `EOF || true`, which
  //    is not a terminator, so the heredoc never closed.
  // The newline ends any comment and leaves a terminator alone on its line;
  // `$?` inside the handler is still the command's own exit status.
  const grouped = (cmd: string): string => `{ ${cmd}\n}`;

  if (behavior === 'ignore') {
    return commands.map(cmd => `${grouped(cmd)} || true`);
  }

  // 'warn': run all commands, capture failures, but don't stop
  return [
    'set +e',
    '_STEP_EXIT=0',
    ...commands.map(cmd => `${grouped(cmd)} || { echo "WARNING: Command failed with exit code $?"; _STEP_EXIT=1; }`),
    'set -e',
    'if [ "$_STEP_EXIT" -ne 0 ]; then echo "WARNING: One or more commands in this step failed"; fi',
  ];
}

/** What an exempted security step's build needs to enforce its exemption itself. */
export interface StepExemptionGate {
  /** The exemption's id (printed). */
  readonly id: string;
  /** ISO expiry. */
  readonly expiresAt: string;
}

/**
 * Wrap an EXEMPTED security step's build commands (a scan-step exemption,
 * api-core `types/step-exemptions.ts`). While the build's clock is before the
 * expiry (`EXEMPT_UNTIL`, epoch seconds, baked in at synth) a failing command
 * is reported and the step carries on, like `warn`. From the expiry on, the
 * FIRST failing command fails the step with its own exit code and the rest
 * don't run, exactly like an unexempted security step, so an execution
 * retried, or held at a manual approval, past the expiry can't pass on it.
 * The clock is read at each failure: a scan that starts in the window and
 * fails after it blocks.
 */
export function wrapCommandsForExemption(commands: string[], gate: StepExemptionGate): string[] {
  const until = Math.floor(Date.parse(gate.expiresAt) / 1000);
  if (!Number.isFinite(until)) throw new Error(`Scan-step exemption ${gate.id} has no valid expiry (${gate.expiresAt}).`);
  const v = STEP_EXEMPTION_UNTIL_ENV;
  const grouped = (cmd: string): string => `{ ${cmd}\n}`;
  const onFailure = '{ _rc=$?; '
    + `if [ "$(date +%s)" -ge "$${v}" ]; then echo "pipeline-builder: scan-step exemption ${gate.id} expired at ${gate.expiresAt}: this security step fails the pipeline (exit $_rc)"; exit $_rc; fi; `
    + 'echo "WARNING: Command failed with exit code $_rc"; _STEP_EXIT=1; }';
  return [
    `export ${v}=${until}`,
    `if [ "$(date +%s)" -lt "$${v}" ]; then echo "pipeline-builder: this security step is EXEMPT until ${gate.expiresAt} (exemption ${gate.id}): a failure does not stop the pipeline"; `
      + `else echo "pipeline-builder: scan-step exemption ${gate.id} expired at ${gate.expiresAt}: a failure stops the pipeline"; fi`,
    'set +e',
    '_STEP_EXIT=0',
    ...commands.map((cmd) => `${grouped(cmd)} || ${onFailure}`),
    'set -e',
    'if [ "$_STEP_EXIT" -ne 0 ]; then echo "WARNING: The exempted security step failed; the pipeline continues until the exemption expires"; fi',
  ];
}

/**
 * Replaces all characters that are not letters or numbers with the specified value
 * @param input - The string to process
 * @param replaceValue - The character(s) to replace non-alphanumeric characters with (default: '_')
 * @returns The string with non-alphanumeric characters replaced
 */
export function replaceNonAlphanumeric(input: string, replaceValue: string = '_'): string {
  return input.replace(/[^a-zA-Z0-9]/g, replaceValue);
}
