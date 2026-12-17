// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Where every bound on a tool's input comes from (the conformance `inputs`
 * check). The check walks each tool's input schema and collects every string,
 * array and number bound and every enum; each one must be listed here, keyed
 * `<tool>.<path> <keyword>` (`[]` is an array's items, `{}` a record's values):
 *
 *  - a CATALOG bound: the api-core value the platform's own route holds the
 *    field to. A tool may be stricter, never looser (a max no greater, a min no
 *    smaller), so a draft never offers what the apply route refuses;
 *  - an Ask-local cap (`askLocal`), with a one-line reason: a bound that only
 *    limits what the model may send (a read filter, card text), mirroring no
 *    stored field;
 *  - an enum's catalog tuple, compared BY VALUE (zod 4 rebuilds the tuple):
 *    set-equal, or a subset declared with its reason.
 *
 * An unlisted bound fails the check, and so does an entry whose bound no
 * longer exists, so a literal nobody declared cannot hide and a removed bound
 * cannot leave a stale promise behind.
 */

import {
  AIGenerateBodySchema, AIGenerateFromUrlBodySchema, ALL_PERMISSIONS, COMPLIANCE_EXEMPTION_LIMITS, InstantiateTemplateSchema,
  ORG_SETTING_PROPOSAL_ALLOWLIST, PUBLISHER_HANDLE_MAX, PUBLISHER_HANDLE_MIN, REPORT_CADENCES, REPORT_DEFINITION_LIMITS,
  REPORT_SCOPE_KINDS, REPORT_SECTION_IDS, REPORT_TEMPLATE_IDS, WEEK_STARTS,
} from '@pipeline-builder/api-core';
import { INSTALL_CHANGE_NOTE_MAX, INSTALL_VERSION_POLICIES, RULE_TARGETS } from '@pipeline-builder/api-core/wire-vocabulary';
import { z } from 'zod';

/** A length / size / number keyword the walk collects; `max*` and `maximum` are upper bounds. */
export const BOUND_KEYWORDS = ['minLength', 'maxLength', 'minItems', 'maxItems', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'] as const;
export type BoundKeyword = (typeof BOUND_KEYWORDS)[number];
export const isUpper = (k: BoundKeyword): boolean => k.startsWith('max') || k === 'exclusiveMaximum';

/** One collected input constraint: `<tool>.<path> <keyword>` → its value. */
export interface InputConstraint { key: string; tool: string; keyword: BoundKeyword | 'enum'; value: number | readonly unknown[] }

export type InputRule =
  | { catalog: string; bound: number }
  | { askLocal: string }
  | { catalog: string; values: readonly unknown[]; subset?: string };

type Json = Record<string, unknown>;

/** Every bound and enum in `tool`'s input schema (zod 4 → JSON schema, as the model sees it). */
export function inputConstraints(tool: string, schema: z.ZodType): InputConstraint[] {
  const out: InputConstraint[] = [];
  const walk = (node: unknown, path: string): void => {
    if (!node || typeof node !== 'object') return;
    const n = node as Json;
    for (const keyword of BOUND_KEYWORDS) {
      if (typeof n[keyword] === 'number') out.push({ key: `${path} ${keyword}`, tool, keyword, value: n[keyword] as number });
    }
    if (Array.isArray(n.enum)) out.push({ key: `${path} enum`, tool, keyword: 'enum', value: n.enum });
    if ('const' in n) out.push({ key: `${path} enum`, tool, keyword: 'enum', value: [n.const] });
    if (n.properties && typeof n.properties === 'object') {
      for (const [p, v] of Object.entries(n.properties as Json)) walk(v, `${path}.${p}`);
    }
    if (n.items) walk(n.items, `${path}[]`);
    if (n.additionalProperties && typeof n.additionalProperties === 'object') walk(n.additionalProperties, `${path}{}`);
    for (const k of ['anyOf', 'oneOf', 'allOf']) if (Array.isArray(n[k])) for (const v of n[k] as unknown[]) walk(v, path);
  };
  walk(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }), tool);
  return out;
}

/** A bound an api-core zod schema holds a field to (the field schema's own `keyword`). */
function schemaBound(name: string, schema: z.ZodType, keyword: BoundKeyword): InputRule {
  const bound = (z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Json)[keyword];
  if (typeof bound !== 'number') throw new Error(`tool-input-bounds: ${name} has no ${keyword}`);
  return { catalog: `${name} ${keyword}`, bound };
}

const limit = (catalog: string, bound: number): InputRule => ({ catalog, bound });
const local = (askLocal: string): InputRule => ({ askLocal });
const oneOf = (catalog: string, values: readonly unknown[], subset?: string): InputRule => ({ catalog, values, ...(subset ? { subset } : {}) });

const NON_EMPTY = local('non-empty: a blank value is refused at the tool call rather than sent');
const READ_FILTER = local('a read filter, never stored: a longer value matches nothing, so it only stops a runaway value');
const CARD_TEXT = local('card text explaining the draft to the user; it is never sent to the apply route');

/** The sources the derived vocabularies are recomputed from (ask-agent's own tables, passed in so this module loads no tool). */
export interface DerivedSources {
  AUDIT_TARGETS: Readonly<Record<string, { readonly filter?: true; readonly link?: unknown }>>;
  REQUEST_DECIDERS: Readonly<Record<string, string>>;
}

/** The rule for every bound and enum of every tool's input. */
export function inputRules({ AUDIT_TARGETS, REQUEST_DECIDERS }: DerivedSources): Readonly<Record<string, InputRule>> {
  const pluginName = local('a lookup by name on a read: a longer name matches no plugin');
  const pluginVersion = local('a lookup by version on a read: a longer version matches none');
  const publisherMin = limit('PUBLISHER_HANDLE_MIN', PUBLISHER_HANDLE_MIN);
  const publisherMax = limit('PUBLISHER_HANDLE_MAX', PUBLISHER_HANDLE_MAX);
  const prompt = AIGenerateBodySchema.shape.prompt;
  const gitUrl = AIGenerateFromUrlBodySchema.shape.gitUrl;

  // The org-settings draft's `changes` are built from the shared allowlist, so
  // each setting's bounds are its spec's shape.
  const orgSettings: Record<string, InputRule> = {};
  for (const spec of ORG_SETTING_PROPOSAL_ALLOWLIST) {
    const path = `propose_org_settings.changes.${spec.surface}.${spec.field}`;
    const name = `ORG_SETTING_PROPOSAL_ALLOWLIST[${spec.key}].shape`;
    if (spec.shape.kind === 'integer') {
      orgSettings[`${path} minimum`] = limit(`${name}.min`, spec.shape.min);
      orgSettings[`${path} maximum`] = limit(`${name}.max`, spec.shape.max);
    } else if (spec.shape.kind === 'enum') {
      orgSettings[`${path} enum`] = oneOf(`${name}.values`, spec.shape.values);
    }
  }

  return {
    // knowledge
    'answer_how_to.queries minItems': NON_EMPTY,
    'answer_how_to.queries maxItems': local('MAX_QUERIES: how many phrasings one retrieval runs'),
    'answer_how_to.queries[] minLength': NON_EMPTY,
    'answer_how_to.queries[] maxLength': local('one search phrasing over the docs index, never stored'),
    'explain_capability.topic minLength': NON_EMPTY,
    'explain_capability.topic maxLength': local('a plan, feature, limit or permission name matched against the catalog, never stored'),
    'explain_error.message minLength': NON_EMPTY,
    'explain_error.message maxLength': local('the error text the user saw, matched against error codes, never stored'),

    // diagnose / pipelines
    'inspect_pipeline_run.executionId maxLength': READ_FILTER,
    'inspect_pipeline_run.limit minimum': local('at least one execution is read'),
    'inspect_pipeline_run.limit maximum': local('MAX_ROWS: the most rows one tool result shows the model'),
    'inspect_dora_drivers.environment maxLength': READ_FILTER,
    'list_pipelines.name minLength': NON_EMPTY,
    'list_pipelines.name maxLength': READ_FILTER,
    'list_pipelines.project minLength': NON_EMPTY,
    'list_pipelines.project maxLength': READ_FILTER,
    'list_pipelines.keyword minLength': NON_EMPTY,
    'list_pipelines.keyword maxLength': READ_FILTER,
    'inspect_pipeline_step.step minLength': NON_EMPTY,
    'inspect_pipeline_step.step maxLength': READ_FILTER,

    // compliance
    'check_compliance.target enum': oneOf('RULE_TARGETS', RULE_TARGETS),
    'list_compliance_rules.search minLength': NON_EMPTY,
    'list_compliance_rules.search maxLength': READ_FILTER,

    // create (delegated generation: the generator route's own body schema)
    'propose_pipeline.prompt minLength': schemaBound('AIGenerateBodySchema.prompt', prompt, 'minLength'),
    'propose_pipeline.prompt maxLength': schemaBound('AIGenerateBodySchema.prompt', prompt, 'maxLength'),
    'propose_plugin.prompt minLength': schemaBound('AIGenerateBodySchema.prompt', prompt, 'minLength'),
    'propose_plugin.prompt maxLength': schemaBound('AIGenerateBodySchema.prompt', prompt, 'maxLength'),
    'propose_template.prompt minLength': schemaBound('AIGenerateBodySchema.prompt', prompt, 'minLength'),
    'propose_template.prompt maxLength': schemaBound('AIGenerateBodySchema.prompt', prompt, 'maxLength'),
    'propose_pipeline_from_repo.gitUrl minLength': schemaBound('AIGenerateFromUrlBodySchema.gitUrl', gitUrl, 'minLength'),
    'propose_pipeline_from_repo.gitUrl maxLength': schemaBound('AIGenerateFromUrlBodySchema.gitUrl', gitUrl, 'maxLength'),
    'propose_plugin_from_repo.gitUrl minLength': schemaBound('AIGenerateFromUrlBodySchema.gitUrl', gitUrl, 'minLength'),
    'propose_plugin_from_repo.gitUrl maxLength': schemaBound('AIGenerateFromUrlBodySchema.gitUrl', gitUrl, 'maxLength'),
    'list_templates.name minLength': NON_EMPTY,
    'list_templates.name maxLength': READ_FILTER,
    'list_templates.keyword minLength': NON_EMPTY,
    'list_templates.keyword maxLength': READ_FILTER,
    'propose_pipeline_from_template.project minLength': schemaBound('InstantiateTemplateSchema.project', InstantiateTemplateSchema.shape.project, 'minLength'),
    'propose_pipeline_from_template.pipelineName minLength': schemaBound('InstantiateTemplateSchema.pipelineName', InstantiateTemplateSchema.shape.pipelineName, 'minLength'),

    // edits and org settings
    'propose_pipeline_edit.reason maxLength': CARD_TEXT,
    'propose_plugin_edit.reason maxLength': CARD_TEXT,
    'propose_template_edit.reason maxLength': CARD_TEXT,
    'propose_org_settings.reason maxLength': CARD_TEXT,
    ...orgSettings,

    // remediation
    'propose_install_change.versionPolicy enum': oneOf('INSTALL_VERSION_POLICIES', INSTALL_VERSION_POLICIES),
    'propose_install_change.note maxLength': limit('INSTALL_CHANGE_NOTE_MAX', INSTALL_CHANGE_NOTE_MAX),
    'propose_compliance_exemption.entityType enum': oneOf('RULE_TARGETS', RULE_TARGETS),
    'propose_compliance_exemption.reason minLength': NON_EMPTY,
    'propose_compliance_exemption.reason maxLength': limit('COMPLIANCE_EXEMPTION_LIMITS.reason', COMPLIANCE_EXEMPTION_LIMITS.reason),
    'propose_compliance_exemption.entityName maxLength': limit('COMPLIANCE_EXEMPTION_LIMITS.entityName', COMPLIANCE_EXEMPTION_LIMITS.entityName),

    // reports
    'propose_report.name minLength': NON_EMPTY,
    'propose_report.name maxLength': limit('REPORT_DEFINITION_LIMITS.name', REPORT_DEFINITION_LIMITS.name),
    'propose_report.template enum': oneOf('REPORT_TEMPLATE_IDS', REPORT_TEMPLATE_IDS),
    'propose_report.cadence enum': oneOf('REPORT_CADENCES', REPORT_CADENCES),
    'propose_report.sections minItems': NON_EMPTY,
    'propose_report.sections maxItems': limit('REPORT_DEFINITION_LIMITS.sections', REPORT_DEFINITION_LIMITS.sections),
    'propose_report.sections[] enum': oneOf('REPORT_SECTION_IDS', REPORT_SECTION_IDS),
    'propose_report.scope.kind enum': oneOf('REPORT_SCOPE_KINDS', REPORT_SCOPE_KINDS),
    'propose_report.scope.names minItems': NON_EMPTY,
    'propose_report.scope.names maxItems': limit('REPORT_DEFINITION_LIMITS.projects', REPORT_DEFINITION_LIMITS.projects),
    'propose_report.scope.names[] minLength': NON_EMPTY,
    'propose_report.scope.names[] maxLength': limit('REPORT_DEFINITION_LIMITS.projectName', REPORT_DEFINITION_LIMITS.projectName),
    'propose_report.recipients minItems': NON_EMPTY,
    'propose_report.recipients maxItems': limit('REPORT_DEFINITION_LIMITS.recipients', REPORT_DEFINITION_LIMITS.recipients),
    'propose_report.recipients[] minLength': NON_EMPTY,
    // The definition stores recipient IDS (REPORT_DEFINITION_LIMITS.recipientId); the tool resolves these to ids first.
    'propose_report.recipients[] maxLength': local('a display name or email address (320, the longest address) the tool resolves to a recipient id'),
    'propose_report.timezone minLength': NON_EMPTY,
    'propose_report.timezone maxLength': limit('REPORT_DEFINITION_LIMITS.timezone', REPORT_DEFINITION_LIMITS.timezone),
    'propose_report.weekStart enum': oneOf('WEEK_STARTS', WEEK_STARTS),
    'propose_report_edit.report minLength': NON_EMPTY,
    'propose_report_edit.report maxLength': limit('REPORT_DEFINITION_LIMITS.name', REPORT_DEFINITION_LIMITS.name),
    'propose_report_edit.changes.name minLength': NON_EMPTY,
    'propose_report_edit.changes.name maxLength': limit('REPORT_DEFINITION_LIMITS.name', REPORT_DEFINITION_LIMITS.name),
    'propose_report_edit.changes.template enum': oneOf('REPORT_TEMPLATE_IDS', REPORT_TEMPLATE_IDS),
    'propose_report_edit.changes.cadence enum': oneOf('REPORT_CADENCES', REPORT_CADENCES),
    'propose_report_edit.changes.sections minItems': NON_EMPTY,
    'propose_report_edit.changes.sections maxItems': limit('REPORT_DEFINITION_LIMITS.sections', REPORT_DEFINITION_LIMITS.sections),
    'propose_report_edit.changes.sections[] enum': oneOf('REPORT_SECTION_IDS', REPORT_SECTION_IDS),
    'propose_report_edit.changes.scope.kind enum': oneOf('REPORT_SCOPE_KINDS', REPORT_SCOPE_KINDS),
    'propose_report_edit.changes.scope.names minItems': NON_EMPTY,
    'propose_report_edit.changes.scope.names maxItems': limit('REPORT_DEFINITION_LIMITS.projects', REPORT_DEFINITION_LIMITS.projects),
    'propose_report_edit.changes.scope.names[] minLength': NON_EMPTY,
    'propose_report_edit.changes.scope.names[] maxLength': limit('REPORT_DEFINITION_LIMITS.projectName', REPORT_DEFINITION_LIMITS.projectName),
    'propose_report_edit.changes.recipients.add minItems': NON_EMPTY,
    'propose_report_edit.changes.recipients.add maxItems': limit('REPORT_DEFINITION_LIMITS.recipients', REPORT_DEFINITION_LIMITS.recipients),
    'propose_report_edit.changes.recipients.add[] minLength': NON_EMPTY,
    // As propose_report's: a name or address the tool resolves to a stored recipient id.
    'propose_report_edit.changes.recipients.add[] maxLength': local('a display name or email address (320, the longest address) the tool resolves to a recipient id'),
    'propose_report_edit.changes.recipients.remove minItems': NON_EMPTY,
    'propose_report_edit.changes.recipients.remove maxItems': limit('REPORT_DEFINITION_LIMITS.recipients', REPORT_DEFINITION_LIMITS.recipients),
    'propose_report_edit.changes.recipients.remove[] minLength': NON_EMPTY,
    'propose_report_edit.changes.recipients.remove[] maxLength': local('a display name or email address (320) matched against the report\'s own recipients, never sent'),
    'propose_report_edit.changes.timezone minLength': NON_EMPTY,
    'propose_report_edit.changes.timezone maxLength': limit('REPORT_DEFINITION_LIMITS.timezone', REPORT_DEFINITION_LIMITS.timezone),
    'propose_report_edit.changes.weekStart enum': oneOf('WEEK_STARTS', WEEK_STARTS),
    'list_reports.report minLength': NON_EMPTY,
    'list_reports.report maxLength': limit('REPORT_DEFINITION_LIMITS.name', REPORT_DEFINITION_LIMITS.name),
    'explain_report_run.report minLength': NON_EMPTY,
    'explain_report_run.report maxLength': limit('REPORT_DEFINITION_LIMITS.name', REPORT_DEFINITION_LIMITS.name),

    // platform reads: vocabularies derived from the tables that give them meaning
    'my_requests.kind enum': oneOf('keys of REQUEST_DECIDERS', Object.keys(REQUEST_DECIDERS)),
    'recent_changes.entity enum': oneOf('AUDIT_TARGETS marked filter', Object.keys(AUDIT_TARGETS).filter((t) => AUDIT_TARGETS[t]!.filter === true)),
    'roles_with_permission.permission enum': oneOf('ALL_PERMISSIONS', ALL_PERMISSIONS),

    // plugins
    'list_plugins.search minLength': NON_EMPTY,
    'list_plugins.search maxLength': READ_FILTER,
    'list_plugins.category minLength': NON_EMPTY,
    'list_plugins.category maxLength': READ_FILTER,
    'inspect_plugin.name minLength': NON_EMPTY,
    'inspect_plugin.name maxLength': pluginName,
    'inspect_plugin.publisher minLength': publisherMin,
    'inspect_plugin.publisher maxLength': publisherMax,
    'inspect_plugin.version minLength': NON_EMPTY,
    'inspect_plugin.version maxLength': pluginVersion,
    'compare_plugin_versions.name minLength': NON_EMPTY,
    'compare_plugin_versions.name maxLength': pluginName,
    'compare_plugin_versions.publisher minLength': publisherMin,
    'compare_plugin_versions.publisher maxLength': publisherMax,
    'compare_plugin_versions.from minLength': NON_EMPTY,
    'compare_plugin_versions.from maxLength': pluginVersion,
    'compare_plugin_versions.to minLength': NON_EMPTY,
    'compare_plugin_versions.to maxLength': pluginVersion,
  };
}

/** Why `c` breaks its rule, or null when it keeps it. */
export function inputProblem(c: InputConstraint, rule: InputRule | undefined): string | null {
  if (!rule) return `${c.key} = ${JSON.stringify(c.value)}: not mapped to a catalog bound or an Ask-local cap`;
  if (c.keyword === 'enum') {
    if (!('values' in rule)) return `${c.key}: an enum mapped to a bound`;
    const tool = new Set(c.value as readonly unknown[]);
    const catalog = new Set(rule.values);
    const outside = [...tool].filter((v) => !catalog.has(v));
    if (outside.length > 0) return `${c.key}: ${JSON.stringify(outside)} not in ${rule.catalog}`;
    const missing = [...catalog].filter((v) => !tool.has(v));
    if (missing.length > 0 && !rule.subset) return `${c.key}: lacks ${JSON.stringify(missing)} of ${rule.catalog} (a subset needs its reason)`;
    if (missing.length === 0 && rule.subset) return `${c.key}: declared a subset of ${rule.catalog}, but offers all of it`;
    return null;
  }
  if ('values' in rule) return `${c.key}: a bound mapped to an enum`;
  if ('askLocal' in rule) return rule.askLocal.length > 10 ? null : `${c.key}: an Ask-local cap needs its reason`;
  const value = c.value as number;
  if (isUpper(c.keyword) ? value > rule.bound : value < rule.bound) {
    return `${c.key} = ${value}: looser than ${rule.catalog} (${rule.bound})`;
  }
  return null;
}
