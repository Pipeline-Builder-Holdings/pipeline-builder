// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A plugin step's plan — the env it runs with and the commands it runs, in
 * order — as the CodeBuild step builder (pipeline-helpers.ts) renders it.
 * CDK-free and exported from the package root so anything that EXPLAINS a step
 * (Ask's step inspector) reads the same merge and the same order as the build.
 */

import { STEP_BOOTSTRAP_CMD, extractMetadataEnv, wrapCommandsForExemption, wrapCommandsForFailureBehavior, type StepExemptionGate } from './metadata-helpers.js';
import type { MetaDataType } from './pipeline-types.js';

/** Custom commands and env a pipeline injects around a plugin's own. */
export interface StepCustomization {
  /** Commands to run before the plugin's install commands */
  readonly preInstallCommands?: string[];

  /** Commands to run after the plugin's install commands */
  readonly postInstallCommands?: string[];

  /** Commands to run before the plugin's build commands */
  readonly preCommands?: string[];

  /** Commands to run after the plugin's build commands */
  readonly postCommands?: string[];

  /** Custom environment variables merged on top of the plugin's env */
  readonly env?: Record<string, string>;
}

/** Where a step env variable came from (in merge order; the last one wins). */
export type EnvSource = 'plugin' | 'metadata' | 'step';

/** The env sources of a step, in merge order (lowest priority first). */
function envLayers(
  plugin: { env?: Record<string, string> }, metadata: MetaDataType, customEnv?: Record<string, string>,
): Array<[EnvSource, Record<string, string>]> {
  return [
    ['plugin', plugin.env ?? {}],
    ['metadata', extractMetadataEnv(metadata)],
    ['step', customEnv ?? {}],
  ];
}

/**
 * A step's environment variables.
 *
 * Merge order (last wins):
 *   1. plugin.env — plugin default env vars (lowest priority)
 *   2. non-namespaced metadata keys — e.g. PYTHON_VERSION, WORKDIR
 *   3. customEnv — per-step custom env vars (highest priority)
 */
export function buildStepEnv(plugin: { env?: Record<string, string> }, metadata: MetaDataType, customEnv?: Record<string, string>): Record<string, string> {
  return Object.assign({}, ...envLayers(plugin, metadata, customEnv).map(([, layer]) => layer)) as Record<string, string>;
}

/**
 * {@link buildStepEnv} with provenance: each variable's winning value and
 * every source that set it, in merge order.
 */
export function explainStepEnv(
  plugin: { env?: Record<string, string> }, metadata: MetaDataType, customEnv?: Record<string, string>,
): Array<{ name: string; value: string; setBy: EnvSource[] }> {
  const rows = new Map<string, { name: string; value: string; setBy: EnvSource[] }>();
  for (const [source, layer] of envLayers(plugin, metadata, customEnv)) {
    for (const [name, value] of Object.entries(layer)) {
      const row = rows.get(name);
      if (row) {
        row.value = value;
        row.setBy.push(source);
      } else {
        rows.set(name, { name, value, setBy: [source] });
      }
    }
  }
  return [...rows.values()];
}

/**
 * The directory a step uploads as its output artifact. CodeBuild reads it as the
 * artifact `base-directory`, where a glob (`**\/*`, the language plugins' old
 * "everything") must match a SUBDIRECTORY: a project with every file at the repository
 * root has none, so the step failed in UPLOAD_ARTIFACTS after a successful build
 * ("no matching base directory path found"). A glob means "the whole workspace", so it
 * becomes `.`, which always exists. Normalized here, not in the plugin specs: published
 * plugin versions are immutable, and artifact keys carry the declared directory.
 */
export function stepOutputDirectory(dir: string | null | undefined): string | undefined {
  if (!dir) return undefined;
  return /[*?[]/.test(dir) ? '.' : dir;
}

/**
 * A step's install and build commands. Each list starts with the WORKDIR
 * bootstrap (defaults to './'). A plugin with an output directory (not the
 * whole workspace) creates it next, so the artifact upload always finds it;
 * custom commands go before/after the plugin's. Build commands (never install
 * commands) are wrapped by the exemption gate when there is one, else by
 * failureBehavior.
 */
export function buildStepCommands(
  plugin: { installCommands?: string[]; commands?: string[]; primaryOutputDirectory?: string | null },
  custom?: StepCustomization,
  failureBehavior?: 'fail' | 'warn' | 'ignore',
  exemption?: StepExemptionGate,
): { installCommands: string[]; commands: string[] } {
  const userCommands = [
    ...(custom?.preCommands ?? []),
    ...(plugin.commands ?? []),
    ...(custom?.postCommands ?? []),
  ];

  const outputDir = stepOutputDirectory(plugin.primaryOutputDirectory);

  return {
    installCommands: [
      STEP_BOOTSTRAP_CMD,
      ...(outputDir && outputDir !== '.' ? [`mkdir -p "${outputDir}" && touch "${outputDir}/.gitkeep"`] : []),
      ...(custom?.preInstallCommands ?? []),
      ...(plugin.installCommands ?? []),
      ...(custom?.postInstallCommands ?? []),
    ],
    commands: [
      STEP_BOOTSTRAP_CMD,
      ...(exemption ? wrapCommandsForExemption(userCommands, exemption) : wrapCommandsForFailureBehavior(userCommands, failureBehavior)),
    ],
  };
}
