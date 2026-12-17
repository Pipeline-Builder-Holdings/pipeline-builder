// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * What the bubble says while a tool runs, by tool name (the `tool-call` event).
 * A delegated draft can take minutes; a blank bubble for that long reads as hung.
 * Any other `propose_*` tool drafts a change; any other tool reads.
 */
export const TOOL_ACTIVITY: Readonly<Record<string, string>> = {
  propose_pipeline: 'Drafting a pipeline…',
  propose_pipeline_from_repo: 'Drafting a pipeline…',
  propose_pipeline_from_template: 'Drafting a pipeline…',
  propose_plugin: 'Drafting a plugin…',
  propose_plugin_from_repo: 'Drafting a plugin…',
  propose_template: 'Drafting a template…',
  answer_how_to: 'Searching the docs…',
  list_plugins: 'Looking through plugins…',
  inspect_plugin: 'Reading the plugin…',
  compare_plugin_versions: 'Comparing plugin versions…',
  inspect_pipeline_step: 'Reading the pipeline step…',
  explain_capability: 'Checking your plan and permissions…',
  explain_error: 'Looking up the error…',
  list_compliance_rules: 'Reading compliance rules…',
  my_requests: 'Checking your requests…',
  toolchain_releases: 'Reading toolchain releases…',
  recent_changes: 'Reading recent changes…',
  usage_spend: 'Reading usage and spend…',
};

export function toolActivity(toolName: string): string {
  const known = Object.hasOwn(TOOL_ACTIVITY, toolName) ? TOOL_ACTIVITY[toolName] : undefined;
  return known ?? (toolName.startsWith('propose_') ? 'Drafting a change for you to review…' : 'Looking into it…');
}

/** What the bubble says when a tool failed (`tool-error`): the turn goes on. */
export const TOOL_FAILED = 'That step failed — the assistant is carrying on without it.';
