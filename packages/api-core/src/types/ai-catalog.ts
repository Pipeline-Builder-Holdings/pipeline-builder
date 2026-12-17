// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The AI provider + model catalog, as DATA ONLY.
 *
 * Dependency-free and env-free so the browser imports it directly
 * (`@pipeline-builder/api-core/ai-catalog`) — the frontend's model picker and the
 * backend's provider registry read the one list, instead of the frontend keeping a
 * hand-maintained mirror that drifted every time a model shipped. Anything that
 * reads the environment (provider key env vars) stays in
 * `constants/ai-providers.ts`, which re-exports this.
 */

/** Metadata for a single AI model. */
export interface AIModelInfo {
  /** Model identifier used in API calls (e.g. "claude-sonnet-5-5"). */
  id: string;
  /** Human-readable display name (e.g. "Claude Sonnet 5.5"). */
  name: string;
  /**
   * Amazon Bedrock only: the inference profile to call in each AWS region,
   * `{ <region>: <profileId> }`. Only listed (model, region) pairs are offered;
   * the id above stays the BASE model id everywhere (selection, audit, weights)
   * and the profile is applied inside the model factory. `global.` profiles are
   * never listed: they may route a tenant's data to any region on earth.
   */
  profiles?: Readonly<Record<string, string>>;
}

/** Metadata for an AI provider with its available models. */
export interface AIProviderInfo {
  /** Provider identifier (e.g. "anthropic", "openai", "google"). */
  id: string;
  /** Human-readable display name (e.g. "Anthropic"). */
  name: string;
  /** Models available for this provider. */
  models: AIModelInfo[];
}

/** BYOK Amazon Bedrock: a customer's long-term Bedrock API key plus a region. Never the deployment's role. */
export const AMAZON_BEDROCK_PROVIDER_ID = 'amazon-bedrock';

/**
 * The Platform model on Amazon Bedrock: the DEPLOYMENT's IAM role, models exactly
 * `AI_BEDROCK_PROFILES`. Deployment-defined: not in the catalog, never accepts a
 * key, and never the same id as BYOK Bedrock.
 */
export const PLATFORM_BEDROCK_PROVIDER_ID = 'platform-bedrock';

/** The Platform model's provider ids. */
export const PLATFORM_PROVIDER_IDS = [PLATFORM_BEDROCK_PROVIDER_ID] as const;
export type PlatformProviderId = (typeof PLATFORM_PROVIDER_IDS)[number];

/** True for a Platform model provider id (served on the deployment's own credentials, metered as `platform`). */
export function isPlatformProviderId(providerId: string): providerId is PlatformProviderId {
  return (PLATFORM_PROVIDER_IDS as readonly string[]).includes(providerId);
}

/** A Bedrock model's profiles in the three geographies this platform offers (never `global.`). */
function geoProfiles(base: string, geos: ReadonlyArray<'us' | 'eu' | 'apac'>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const geo of geos) for (const region of BEDROCK_GEOGRAPHY_REGIONS[geo]) out[region] = `${geo}.${base}`;
  return out;
}

/**
 * The regions a BYOK Bedrock call may be made from, per cross-region inference
 * geography. A `us.` profile called from a US region routes within the US, and
 * so on: the catalog lists only these pairs.
 */
const BEDROCK_GEOGRAPHY_REGIONS = {
  us: ['us-east-1', 'us-east-2', 'us-west-2'],
  eu: ['eu-central-1', 'eu-north-1', 'eu-west-1', 'eu-west-3'],
  apac: ['ap-northeast-1', 'ap-south-1', 'ap-southeast-1', 'ap-southeast-2'],
} as const;

/**
 * Standard AI provider catalog — the BYOK providers (a customer's own key), the
 * single source of truth for their models. The FIRST model of a provider is its
 * default (what a provider-only request resolves to), so order matters. The
 * Platform model is NOT here: it is deployment-defined (see
 * {@link PLATFORM_PROVIDER_IDS}).
 */
const BYOK_PROVIDERS = {
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic',
    models: [
      { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
      { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
      { id: 'claude-fable-5-2', name: 'Claude Fable 5.2' },
      { id: 'claude-fable-5-1', name: 'Claude Fable 5.1' },
      { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5' },
    ],
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    models: [
      { id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol' },
      { id: 'gpt-5.6-terra', name: 'GPT-5.6 Terra' },
      { id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna' },
    ],
  },
  google: {
    id: 'google',
    name: 'Google',
    models: [
      { id: 'gemini-3.7-flash', name: 'Gemini 3.7 Flash' },
      { id: 'gemini-3.1-pro-preview', name: 'Gemini 3.1 Pro' },
    ],
  },
  xai: {
    id: 'xai',
    name: 'xAI (Grok)',
    models: [
      { id: 'grok-4.6', name: 'Grok 4.6' },
      { id: 'grok-4.5', name: 'Grok 4.5' },
      { id: 'grok-4.3', name: 'Grok 4.3' },
    ],
  },
  [AMAZON_BEDROCK_PROVIDER_ID]: {
    id: AMAZON_BEDROCK_PROVIDER_ID,
    name: 'Amazon Bedrock',
    // Base model ids; the inference profile per region is applied in the factory.
    // ORDER MATTERS: the first model is what "Bedrock" means when a caller names
    // the provider but no model. Haiku 5.5 leads, the lowest-cost current Claude,
    // so naming Bedrock never silently means the expensive model.
    models: [
      { id: 'anthropic.claude-haiku-5-5', name: 'Claude Haiku 5.5', profiles: geoProfiles('anthropic.claude-haiku-5-5', ['us', 'eu', 'apac']) },
      { id: 'anthropic.claude-sonnet-5-5', name: 'Claude Sonnet 5.5', profiles: geoProfiles('anthropic.claude-sonnet-5-5', ['us', 'eu', 'apac']) },
      { id: 'anthropic.claude-opus-5-5', name: 'Claude Opus 5.5', profiles: geoProfiles('anthropic.claude-opus-5-5', ['us', 'eu', 'apac']) },
      { id: 'amazon.nova-pro-v1:0', name: 'Amazon Nova Pro', profiles: geoProfiles('amazon.nova-pro-v1:0', ['us']) },
    ],
  },
} satisfies Record<string, AIProviderInfo>;

/** A provider id an organization (or a user) can bring its own key for: a {@link AI_PROVIDER_CATALOG} key. */
export type AIKeyProviderId = keyof typeof BYOK_PROVIDERS;

/** {@link BYOK_PROVIDERS}, readable by any provider id a request names (an unknown one reads undefined). */
export const AI_PROVIDER_CATALOG: Readonly<Record<string, AIProviderInfo>> = BYOK_PROVIDERS;

/**
 * Provider ids an organization (or a user) can bring its own key for: the whole
 * catalog, Amazon Bedrock included. The Platform model ids are never here. The
 * single list behind every org-key surface: the settings picker, the platform's
 * storage and re-encryption, `GET /internal/ai/keys/:orgId/:provider`, and
 * org-aware model selection.
 */
export const AI_KEY_PROVIDER_IDS = Object.keys(BYOK_PROVIDERS) as readonly AIKeyProviderId[];

/** True for a provider id an organization can bring its own key for ({@link AI_KEY_PROVIDER_IDS}). */
export function isAIKeyProviderId(id: string): id is AIKeyProviderId {
  return Object.hasOwn(BYOK_PROVIDERS, id);
}

/** The BYOK Bedrock catalog entry of `modelId`, or undefined. */
function bedrockModel(modelId: string) {
  return AI_PROVIDER_CATALOG[AMAZON_BEDROCK_PROVIDER_ID]!.models.find((m) => m.id === modelId);
}

/** The inference profile of BYOK Bedrock `modelId` in `region`, or undefined when the catalog does not offer that pair. */
export function bedrockProfileFor(modelId: string, region: string): string | undefined {
  const model = bedrockModel(modelId);
  return model?.profiles && Object.hasOwn(model.profiles, region) ? model.profiles[region] : undefined;
}

/** The regions BYOK Bedrock `modelId` is offered in (sorted); empty for an unknown model. */
export function bedrockModelRegions(modelId: string): string[] {
  return Object.keys(bedrockModel(modelId)?.profiles ?? {}).sort();
}

/** Every region BYOK Bedrock is offered in, derived from the catalog (sorted, unique). */
export const BEDROCK_BYOK_REGIONS: readonly string[] = [
  ...new Set(AI_PROVIDER_CATALOG[AMAZON_BEDROCK_PROVIDER_ID]!.models.flatMap((m) => Object.keys(m.profiles ?? {}))),
].sort();

/** The cross-region inference geography of an AWS region (`us`, `eu`, `apac`), or null for any other. */
export function bedrockGeographyOf(region: string): 'us' | 'eu' | 'apac' | null {
  if (/^us-(?:east|west)-\d+$/.test(region)) return 'us';
  if (/^eu-[a-z]+-\d+$/.test(region)) return 'eu';
  if (/^ap-[a-z]+-\d+$/.test(region)) return 'apac';
  return null;
}

/**
 * The Platform model's profiles when `AI_BEDROCK_PROFILES` is empty: Haiku 5.5
 * then Sonnet 5.5 in `region`'s geography (Haiku first: the first profile is the
 * default model). Null for a region outside the us/eu/apac geographies, where the
 * operator must name the profiles.
 */
export function bedrockDefaultProfiles(region: string): string[] | null {
  const geo = bedrockGeographyOf(region);
  return geo ? [`${geo}.anthropic.claude-haiku-5-5`, `${geo}.anthropic.claude-sonnet-5-5`] : null;
}

/**
 * A long-term Bedrock API key: `ABSK` and base64 (padding only at the end), nothing
 * around it — exactly the shape the `bedrock_long_term_key` log mask hides whole.
 */
export const BEDROCK_LONG_TERM_KEY_PATTERN = /^ABSK[A-Za-z0-9+/]{20,}={0,2}$/;

/**
 * Why `key` cannot be used as a BYOK Amazon Bedrock key, or null when it can.
 * Only a LONG-TERM key (`ABSK…`) is accepted: a short-term key
 * (`bedrock-api-key-…`) expires within hours, and a blank one must never reach
 * the SDK, which would fall back to the deployment's own AWS credentials. Checked
 * on org save, on the request body and again in the model factory.
 */
export function bedrockKeyProblem(key: string): string | null {
  if (key.trim() === '') return 'An Amazon Bedrock API key is required.';
  if (key.trim().startsWith('bedrock-api-key-')) {
    return 'Short-term Amazon Bedrock API keys (bedrock-api-key-…) expire within hours and are not accepted; create a long-term Bedrock API key (it starts with ABSK).';
  }
  if (!BEDROCK_LONG_TERM_KEY_PATTERN.test(key)) return 'This is not a long-term Amazon Bedrock API key: it must start with ABSK, with nothing around it.';
  return null;
}

/** Display names by provider id — the catalog's names, for UI surfaces that list providers. */
export const AI_PROVIDER_NAMES: Record<string, string> = Object.fromEntries(
  Object.values(AI_PROVIDER_CATALOG).map((p) => [p.id, p.name]),
);

/** Model lists by provider id — the catalog's models, for UI surfaces that need only those. */
export const AI_PROVIDER_MODELS: Record<string, AIModelInfo[]> = Object.fromEntries(
  Object.values(AI_PROVIDER_CATALOG).map((p) => [p.id, p.models]),
);

// ---------------------------------------------------------------------------
// AI drafts and the AI usage report — browser-safe, so the frontend's draft
// reporting and usage panel read these catalogs instead of mirroring them.
// Shared by the generators and the Ask agent (which issue a draft id per draft,
// naming its feature), ask-agent's `POST /ask-agent/draft-outcome` (which
// validates a reported outcome against both catalogs) and the quota service
// (which validates the forwarded count again and reports it).
// ---------------------------------------------------------------------------

/**
 * What happened to one AI-generated draft:
 *  - `accepted`        — created / applied exactly as drafted;
 *  - `edited_accepted` — the user changed it, then created / applied it;
 *  - `discarded`       — closed, dismissed or replaced without being used.
 */
export const AI_DRAFT_OUTCOMES = ['accepted', 'edited_accepted', 'discarded'] as const;
export type AiDraftOutcome = (typeof AI_DRAFT_OUTCOMES)[number];

/**
 * The AI features that produce a draft a user accepts or discards — the subset
 * of the AI usage ledger's `feature` values (api-server `AiFeature`) a draft
 * outcome may name. `ask` answers questions and `report-summary` writes into a
 * report: neither offers a draft to accept.
 */
export const AI_DRAFT_FEATURES = ['agent', 'pipeline-generate', 'plugin-generate'] as const;
export type AiDraftFeature = (typeof AI_DRAFT_FEATURES)[number];

/**
 * The prompt-version family each draft feature's generator stamps on its drafts
 * (`<family>@<n>`: ask-agent `AGENT_PROMPT_VERSION`, pipeline
 * `PIPELINE_PROMPT_VERSION`, plugin `PLUGIN_PROMPT_VERSION`). The draft store
 * keeps a draft's `promptVersion` only when it belongs to its feature's family,
 * so the `prompt_version` label of `ai_draft_outcomes_total` stays bounded to
 * the versions the generators actually ship.
 */
export const AI_DRAFT_PROMPT_FAMILIES: Readonly<Record<AiDraftFeature, string>> = {
  'agent': 'ask-agent',
  'pipeline-generate': 'pipeline-generate',
  'plugin-generate': 'plugin-generate',
};

/**
 * Lifetime of a draft id (1 h): long enough for a user to review and edit a
 * draft before creating it, short enough that a harvested id is soon worthless.
 */
export const AI_DRAFT_ID_TTL_MS = 60 * 60 * 1000;

/** Shape of a draft id: 24 random bytes, base64url (32 characters). */
export const AI_DRAFT_ID_PATTERN = /^[A-Za-z0-9_-]{32}$/;

/** Time-bucket sizes the AI usage report offers. */
export const AI_USAGE_INTERVALS = ['day', 'week'] as const;
export type AiUsageInterval = (typeof AI_USAGE_INTERVALS)[number];

/**
 * The report's FEATURE dimension, keyed, with its label. Every ledger
 * `feature` folds onto one key ({@link reportFeatureOf}): the agent's per-tool
 * generations (`agent-tool:<name>`) collapse to `agent-tool`, and anything not
 * listed (or unattributed) is `other` — so the dimension stays bounded however
 * many tools the agent grows.
 */
export const AI_REPORT_FEATURES = {
  'ask': 'Ask (how-to answers)',
  'agent': 'Ask agent',
  'agent-tool': 'Ask agent tools',
  'pipeline-generate': 'Pipeline generation',
  'plugin-generate': 'Plugin generation',
  'report-summary': 'Report summary',
  'other': 'Other',
} as const satisfies Record<string, string>;
export type AiReportFeature = keyof typeof AI_REPORT_FEATURES;

/** Fold a raw ledger `feature` onto the report catalog. */
export function reportFeatureOf(raw: string | null | undefined): AiReportFeature {
  if (!raw) return 'other';
  if (raw.startsWith('agent-tool:')) return 'agent-tool';
  return Object.hasOwn(AI_REPORT_FEATURES, raw) ? (raw as AiReportFeature) : 'other';
}

/**
 * Who made the call, at TYPE level only (never which person): a signed-in
 * user's session, an org service account, or the system (an internal service
 * or scheduled work — the ledger's `service` principal, or none).
 */
export const AI_CALLER_TYPES = ['user', 'service_account', 'system'] as const;
export type AiCallerType = (typeof AI_CALLER_TYPES)[number];

/** Labels for {@link AI_CALLER_TYPES} (the CSV and the panel use the same words). */
export const AI_CALLER_TYPE_LABELS: Record<AiCallerType, string> = {
  user: 'User sessions',
  service_account: 'Service accounts',
  system: 'System',
};

/**
 * Why the Ask assistant cannot answer (`GET /ask-agent/availability`'s
 * `reason`). Ask answers ONLY with the Platform model, so no reason is ever got
 * around with a provider or key: help topics stay in every case.
 * `temporary`: the reason passes by itself at a window edge (`resumesAt`), so
 * the panel shows a clock; the others last until someone changes a setting.
 *  - `disabled-by-deployment` — the deployment turned Ask off (`ASK_AGENT_ENABLED=false`);
 *  - `platform-model-disabled` — the deployment has no Platform model (`PLATFORM_MODEL_ENABLED`);
 *  - `disabled` — the organization's administrators switched AI off;
 *  - `ask-scheduled-off` — outside Ask's own window (`ASK_AGENT_SCHEDULE_*`);
 *  - `scheduled-off` — outside the Platform model's window (`PLATFORM_MODEL_SCHEDULE_*`).
 */
export const ASK_UNAVAILABLE_REASONS = {
  'disabled-by-deployment': { temporary: false },
  'platform-model-disabled': { temporary: false },
  'disabled': { temporary: false },
  'ask-scheduled-off': { temporary: true },
  'scheduled-off': { temporary: true },
} as const satisfies Record<string, { temporary: boolean }>;
export type AskUnavailableReason = keyof typeof ASK_UNAVAILABLE_REASONS;

/** Whether `reason` passes by itself (see {@link ASK_UNAVAILABLE_REASONS}); false for one this build does not know. */
export function askUnavailableTemporary(reason: string): boolean {
  return Object.hasOwn(ASK_UNAVAILABLE_REASONS, reason) && ASK_UNAVAILABLE_REASONS[reason as AskUnavailableReason].temporary;
}

/** The answer `GET /ask-agent/availability` serves. */
export type AskAvailability =
  | {
    readonly available: true;
    /** When Ask stops answering (ISO): the earlier of Ask's close and the Platform model's. Absent when neither closes. */
    readonly closesAt?: string;
  }
  | {
    readonly available: false;
    readonly reason: AskUnavailableReason;
    /** A sentence for the user, already naming times in the schedule's zone. */
    readonly message: string;
    /** The first instant both windows are open again (ISO); absent when they do not overlap in the coming week. */
    readonly resumesAt?: string;
  };

/**
 * Why a reader marked an Ask answer "not helpful" (`POST /ask-agent/feedback`,
 * kind `answer-reason`): an allowlist, so no free text is ever sent.
 * `unanswered` = "Didn't answer".
 */
export const ASK_FEEDBACK_REASONS = ['wrong', 'outdated', 'unanswered'] as const;
export type AskFeedbackReason = (typeof ASK_FEEDBACK_REASONS)[number];

/**
 * The console page an Ask question was asked from (`POST /ask-agent/agent/stream`
 * body `context.page`), keyed, with the noun the agent is told ("the user is
 * viewing pipeline run …") and the tools most relevant there. The ONE shared
 * copy: the service validates against it and the panel derives it from the
 * current route. It only tells the agent what "this pipeline" means — it is
 * never trusted for access (every tool read rides the caller's own token, so a
 * foreign id just reads as not found).
 *
 * `tools` is a HINT, most relevant first: the agent is told the ones its caller
 * is offered ("Most relevant on this page: …"). It never changes which tools
 * are offered — every usable tool stays offered on every page, so the cached
 * prompt prefix (tool definitions, then the static prompt) is one per
 * permission set, not one per page. answer_how_to, explain_capability and
 * explain_error fit a question on any page, so no page lists them.
 */
export const ASK_PAGES = {
  'pipeline': {
    noun: 'pipeline',
    tools: [
      'inspect_pipeline', 'inspect_pipeline_run', 'inspect_pipeline_step', 'inspect_pipeline_security', 'inspect_pipeline_deploy',
      'propose_pipeline_edit', 'list_pipelines', 'propose_pipeline', 'propose_pipeline_from_repo',
    ],
  },
  'pipeline-run': { noun: 'pipeline run', tools: ['inspect_pipeline_run', 'inspect_pipeline_step', 'recent_changes', 'inspect_dora_drivers', 'inspect_pipeline'] },
  'plugin': {
    noun: 'plugin',
    tools: ['inspect_plugin', 'list_plugins', 'compare_plugin_versions', 'propose_plugin_edit', 'propose_plugin', 'propose_plugin_from_repo', 'diagnose_installs'],
  },
  'template': { noun: 'template', tools: ['list_templates', 'propose_template_edit', 'propose_template', 'propose_pipeline_from_template'] },
  'installs': { noun: 'installs', tools: ['diagnose_installs', 'propose_install_change', 'compare_plugin_versions', 'my_requests'] },
  'compliance': { noun: 'compliance', tools: ['list_compliance_rules', 'check_compliance', 'propose_compliance_exemption', 'my_requests'] },
  'settings': { noun: 'settings', tools: ['propose_org_settings', 'roles_with_permission', 'check_quota_headroom'] },
  'billing': { noun: 'billing', tools: ['usage_spend', 'check_quota_headroom'] },
  'toolchain': { noun: 'toolchain', tools: ['toolchain_releases'] },
  'audit': { noun: 'audit log', tools: ['recent_changes'] },
  'reports': { noun: 'reports', tools: ['list_reports', 'explain_report_run', 'propose_report', 'propose_report_edit', 'inspect_dora_drivers'] },
  'plugin-build': { noun: 'plugin builds', tools: ['inspect_plugin_build', 'list_plugins'] },
  'notifications': { noun: 'notifications and alerts', tools: ['diagnose_notifications', 'list_org_alerts'] },
  'publisher': { noun: 'publisher', tools: ['inspect_plugin', 'propose_plugin_edit', 'inspect_plugin_build', 'my_requests'] },
  'deployments': { noun: 'deployments and account connectors', tools: ['inspect_pipeline_deploy'] },
} as const satisfies Record<string, { readonly noun: string; readonly tools: readonly AskToolName[] }>;
export type AskPageContext = keyof typeof ASK_PAGES;
/** Every {@link AskPageContext}, for a validator's enum. */
export const ASK_PAGE_CONTEXTS = Object.keys(ASK_PAGES) as [AskPageContext, ...AskPageContext[]];

/**
 * The agent body's `context` (`POST /ask-agent/agent/stream`): the page, and the
 * entity it shows when it shows one (a UUID). The ONE definition: the panel
 * builds it, the api client sends it, and ask-agent's request schema is held to
 * it.
 */
export interface AskPageContextBody {
  readonly page: AskPageContext;
  /** The entity the page shows, when it shows one (a UUID). */
  readonly entityId?: string;
}

/**
 * One Ask agent tool, as more than one surface needs to know it:
 *  - `role`: `propose` returns a reviewable DRAFT (a `proposal` stream event,
 *    the appliability note); `read` reads and answers;
 *  - `activity`: what the panel's bubble says while it runs, when it has its own
 *    line (else {@link askToolActivity}'s per-role default);
 *  - `emitsSources`: its result carries doc citations (`sources`), sent to the
 *    panel as a `sources` event.
 */
export interface AskToolSpec {
  readonly role: 'read' | 'propose';
  readonly activity?: string;
  readonly emitsSources?: boolean;
}

/**
 * EVERY tool the Ask agent has, keyed by name — the one list behind ask-agent's
 * stream events and its bounded `tool` metric label, and the panel's activity
 * line. ask-agent's conformance suite holds it equal to the tools the agent
 * builds (and to their access declarations), so a tool cannot ship without an
 * entry here.
 */
export const ASK_TOOLS = {
  // Docs, platform capabilities and error codes.
  answer_how_to: { role: 'read', activity: 'Searching the docs…', emitsSources: true },
  explain_capability: { role: 'read', activity: 'Checking your plan and permissions…', emitsSources: true },
  explain_error: { role: 'read', activity: 'Looking up the error…', emitsSources: true },
  // Diagnosis and catalog reads.
  list_pipelines: { role: 'read' },
  inspect_pipeline: { role: 'read' },
  list_templates: { role: 'read' },
  inspect_pipeline_run: { role: 'read' },
  inspect_plugin_build: { role: 'read' },
  diagnose_notifications: { role: 'read' },
  diagnose_installs: { role: 'read' },
  check_quota_headroom: { role: 'read' },
  inspect_dora_drivers: { role: 'read' },
  check_compliance: { role: 'read' },
  // The org's rules, requests, toolchain, recent changes, usage and spend.
  list_compliance_rules: { role: 'read', activity: 'Reading compliance rules…' },
  my_requests: { role: 'read', activity: 'Checking your requests…' },
  toolchain_releases: { role: 'read', activity: 'Reading toolchain releases…' },
  recent_changes: { role: 'read', activity: 'Reading recent changes…' },
  usage_spend: { role: 'read', activity: 'Reading usage and spend…' },
  // Plugins, their versions and the steps that run them.
  list_plugins: { role: 'read', activity: 'Looking through plugins…' },
  inspect_plugin: { role: 'read', activity: 'Reading the plugin…' },
  compare_plugin_versions: { role: 'read', activity: 'Comparing plugin versions…' },
  inspect_pipeline_step: { role: 'read', activity: 'Reading the pipeline step…' },
  // A pipeline's security, its deploys and connector; the org's alerts and roles.
  inspect_pipeline_security: { role: 'read', activity: 'Reading the pipeline\'s security…' },
  inspect_pipeline_deploy: { role: 'read', activity: 'Checking deploys and connectors…' },
  list_org_alerts: { role: 'read', activity: 'Checking alerts…' },
  roles_with_permission: { role: 'read', activity: 'Checking which roles hold it…' },
  // Stakeholder reports: find one (and its runs, one click from the PDF), and say what a run reported.
  list_reports: { role: 'read', activity: 'Looking at your reports…' },
  explain_report_run: { role: 'read', activity: 'Reading the report run…' },
  // Drafts. A delegated draft can take minutes: a blank bubble that long reads as hung.
  propose_pipeline: { role: 'propose', activity: 'Drafting a pipeline…' },
  propose_pipeline_from_repo: { role: 'propose', activity: 'Drafting a pipeline…' },
  propose_pipeline_from_template: { role: 'propose', activity: 'Drafting a pipeline…' },
  propose_plugin: { role: 'propose', activity: 'Drafting a plugin…' },
  propose_plugin_from_repo: { role: 'propose', activity: 'Drafting a plugin…' },
  propose_template: { role: 'propose', activity: 'Drafting a template…' },
  propose_pipeline_edit: { role: 'propose' },
  propose_plugin_edit: { role: 'propose' },
  propose_template_edit: { role: 'propose' },
  propose_install_change: { role: 'propose' },
  propose_compliance_exemption: { role: 'propose' },
  propose_org_settings: { role: 'propose' },
  propose_report: { role: 'propose', activity: 'Drafting a report for you to review…' },
  propose_report_edit: { role: 'propose', activity: 'Drafting a change to the report for you to review…' },
} as const satisfies Record<string, AskToolSpec>;
export type AskToolName = keyof typeof ASK_TOOLS;

/** True for a tool {@link ASK_TOOLS} names (own keys only: never `constructor`). */
export function isAskToolName(name: string): name is AskToolName {
  return Object.hasOwn(ASK_TOOLS, name);
}

/** `name`'s {@link AskToolSpec}, or undefined for a name the catalog does not hold (a model-invented call). */
export function askTool(name: string): AskToolSpec | undefined {
  return isAskToolName(name) ? ASK_TOOLS[name] : undefined;
}

/** The bubble's line while a tool runs, by role when the tool has none of its own. */
const ASK_TOOL_ACTIVITY_DEFAULT: Readonly<Record<AskToolSpec['role'], string>> = {
  read: 'Looking into it…',
  propose: 'Drafting a change for you to review…',
};

/**
 * What the panel says while `name` runs (the `tool-call` event). A name this
 * build does not know reads by its prefix: a `propose_*` drafts, anything else reads.
 */
export function askToolActivity(name: string): string {
  const spec = askTool(name);
  return spec?.activity ?? ASK_TOOL_ACTIVITY_DEFAULT[spec?.role ?? (name.startsWith('propose_') ? 'propose' : 'read')];
}
