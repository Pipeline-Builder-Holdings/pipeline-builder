// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The stakeholder-report catalog: what a report can be made of, as METADATA ONLY.
 *
 * One keyed list behind four consumers, which used to keep four:
 *  - the reporting service validates a definition against it
 *    (`reportDefinitionBody`, validation/report-definition-schemas.ts);
 *  - pipeline-data's section registry (the compute code) is keyed by
 *    {@link ReportSectionId} with `satisfies`, so a section here without compute,
 *    or compute without a section here, fails to COMPILE;
 *  - the Reports page form reads template → cadence and default sections from it;
 *  - the Ask agent drafts a definition from it, and the card it returns commits
 *    {@link buildReportDefinitionRequest} — the same object the form would send.
 *
 * Dependency-free on purpose: no runtime imports at all (the one import below is
 * `import type`, which the compiler erases), so the browser imports it directly
 * through the `@pipeline-builder/api-core/report-catalog` subpath and the server
 * graph (express / zod / ioredis) never reaches the bundle.
 */

import type { FeatureFlag } from './feature-flags.js';

// -----------------------------------------------------------------------------
// Closed vocabularies
// -----------------------------------------------------------------------------

/** How often a definition produces a report. */
export const REPORT_CADENCES = ['weekly', 'monthly', 'quarterly'] as const;
export type ReportCadence = (typeof REPORT_CADENCES)[number];

export const REPORT_CADENCE_LABELS = {
  weekly: 'Weekly',
  monthly: 'Monthly',
  quarterly: 'Quarterly',
} as const satisfies Record<ReportCadence, string>;

/** What a definition reports on. `projects` names them; `rollup` adds the org's descendant teams. */
export const REPORT_SCOPE_KINDS = ['org', 'projects', 'rollup'] as const;
export type ReportScopeKind = (typeof REPORT_SCOPE_KINDS)[number];

export const REPORT_SCOPE_KIND_LABELS = {
  org: 'The whole organization',
  projects: 'Selected projects',
  rollup: 'This organization and its teams',
} as const satisfies Record<ReportScopeKind, string>;

/**
 * Where a report's week starts. Postgres `DATE_TRUNC('week', …)` is ISO-8601 and
 * ALWAYS starts Monday, with no option — so a Sunday-week org needs the boundary
 * shifted explicitly rather than configured in the database.
 */
export const WEEK_STARTS = ['monday', 'sunday'] as const;
export type WeekStart = (typeof WEEK_STARTS)[number];

export const WEEK_START_LABELS = {
  monday: 'Monday',
  sunday: 'Sunday',
} as const satisfies Record<WeekStart, string>;

/**
 * Why a definition stopped running. Recorded rather than inferred, because the
 * three causes need different fixes: the add-on lapsed, the owner was deactivated,
 * or the owner lost the permission that let them author it.
 */
export const REPORT_PAUSE_REASONS = ['entitlement', 'owner_inactive', 'permission_lost'] as const;
export type ReportPauseReason = (typeof REPORT_PAUSE_REASONS)[number];

export const REPORT_PAUSE_REASON_LABELS = {
  entitlement: 'The Stakeholder Reports add-on is no longer active',
  owner_inactive: 'Its owner is no longer an active member',
  permission_lost: 'Its owner no longer has the permission it needs',
} as const satisfies Record<ReportPauseReason, string>;

/**
 * A run's lifecycle. `drafting` → `ready_for_review` → `published`, with `failed`
 * as a terminal side branch. Nothing reaches a manager before `published`, which
 * is what makes the lead's approval the gate.
 */
export const REPORT_RUN_STATUSES = ['drafting', 'ready_for_review', 'published', 'failed'] as const;
export type ReportRunStatus = (typeof REPORT_RUN_STATUSES)[number];

export const REPORT_RUN_STATUS_LABELS = {
  drafting: 'Drafting',
  ready_for_review: 'Ready for review',
  published: 'Published',
  failed: 'Failed',
} as const satisfies Record<ReportRunStatus, string>;

// -----------------------------------------------------------------------------
// Sections
// -----------------------------------------------------------------------------

/**
 * Every section a definition may carry, in registry order. The compute for each
 * lives in pipeline-data (`api/reporting/stakeholder/sections.ts`), keyed by this.
 */
export const REPORT_SECTION_IDS = [
  // Delivery
  'execution_count',
  'success_rate',
  'duration',
  // What is blocking us
  'stage_failures',
  'stage_bottlenecks',
  'action_failures',
  'errors',
  // Plugin / supply-chain posture
  'plugin_summary',
  'plugin_distribution',
  'plugin_versions',
  // Build health
  'build_success_rate',
  'build_duration',
  'build_failures',
  // Deploy / DORA (paid)
  'dora',
  'dora_trend',
  'environments',
  // The analytics sections
  'pipeline_breakdown',
  'needs_attention',
  'failure_analysis',
  'stage_performance',
  'promotion',
  'resource_consumption',
  'outdated_plugins',
  'plugin_vulnerabilities',
  'adoption',
  'compliance_posture',
  // Advanced security (paid)
  'vulnerability_exposure',
  'compliance_trend',
] as const;
export type ReportSectionId = (typeof REPORT_SECTION_IDS)[number];

/** One section, as a reader and an author need to know it. */
export interface ReportSectionMeta {
  /** Manager-facing title. Not a metric name — "Deploys", not "deployment_frequency". */
  readonly label: string;
  /** One line on what the panel shows. */
  readonly description: string;
  /**
   * The feature the org must hold, or absent for a free section. Without it the
   * section renders LOCKED and the rest of the report still delivers.
   */
  readonly requiresFeature?: FeatureFlag;
}

export const REPORT_SECTIONS: Readonly<Record<ReportSectionId, ReportSectionMeta>> = {
  execution_count: { label: 'Pipeline runs', description: 'How many pipeline runs the period had, against the period before.' },
  success_rate: { label: 'Success rate', description: 'The share of pipeline runs that succeeded, week by week.' },
  duration: { label: 'Run duration', description: 'How long a pipeline run took on average.' },
  stage_failures: { label: 'Top failing stages', description: 'The stages that failed most often.' },
  stage_bottlenecks: { label: 'Slowest stages', description: 'The stages that took longest to run.' },
  action_failures: { label: 'Top failing steps', description: 'The individual steps that failed most often.' },
  errors: { label: 'Recent failures', description: 'The ten most recent failed runs.' },
  plugin_summary: { label: 'Plugins in use', description: 'How many plugins the organization\'s pipelines use.' },
  plugin_distribution: { label: 'Plugin mix', description: 'Which kinds of plugins the pipelines use.' },
  plugin_versions: { label: 'Outdated plugins', description: 'How many plugins in use are behind their latest version.' },
  build_success_rate: { label: 'Plugin build success', description: 'The share of plugin builds that succeeded, week by week.' },
  build_duration: { label: 'Plugin build duration', description: 'How long a plugin build took on average.' },
  build_failures: { label: 'Plugin build failures', description: 'The ten most recent failed plugin builds.' },
  dora: {
    label: 'Delivery metrics (DORA)',
    description: 'Deploy frequency, lead time, change failure rate and time to restore, with their performance bands.',
    requiresFeature: 'advanced_reporting',
  },
  dora_trend: { label: 'Delivery trend', description: 'The DORA metrics week by week.', requiresFeature: 'advanced_reporting' },
  environments: { label: 'Deploy environments', description: 'Deploys per environment.', requiresFeature: 'advanced_reporting' },
  pipeline_breakdown: { label: 'Pipelines needing the most attention', description: 'The pipelines with the most failures and the slowest runs.' },
  needs_attention: { label: 'Needs attention', description: 'What somebody should look at this period, each with the number behind it.' },
  failure_analysis: { label: 'What is breaking', description: 'Failures by kind, against the period before.' },
  stage_performance: { label: 'Slowest stages', description: 'Stage timings for the pipeline that needs the most attention.' },
  promotion: {
    label: 'What reached production, and what did not',
    description: 'Which changes were promoted to production and which are stuck.',
    requiresFeature: 'advanced_reporting',
  },
  resource_consumption: { label: 'Where the build time went', description: 'Build minutes by pipeline.' },
  outdated_plugins: { label: 'Plugins behind their latest version', description: 'Each plugin in use that has a newer version.' },
  plugin_vulnerabilities: { label: 'Plugin vulnerabilities', description: 'Known vulnerabilities in the plugins the pipelines use.' },
  adoption: { label: 'Adoption and coverage', description: 'How many projects and pipelines use the platform, and how much of it.' },
  compliance_posture: { label: 'Compliance and access posture', description: 'Compliance results and access-control posture.' },
  vulnerability_exposure: {
    label: 'Vulnerability exposure and time to fix',
    description: 'Open findings by severity and how long fixes took.',
    requiresFeature: 'advanced_reporting',
  },
  compliance_trend: {
    label: 'Compliance trend',
    description: 'Compliance checks passed, warned and blocked, week by week.',
    requiresFeature: 'advanced_reporting',
  },
};

/**
 * Features that, inside a REPORT, stand in for another.
 *
 * Buying Stakeholder Reports buys the DORA SECTIONS of a report. It does not buy
 * the live DORA dashboard, which stays behind `advanced_reporting` on its own
 * routes, so the substitution applies to report composition (and the Ask card
 * that predicts it) and nowhere else. It is one-way: `advanced_reporting` does
 * not hand out the reports add-on. Stated as data rather than an `if`, so a
 * section gated on a different feature cannot silently inherit the carve-out.
 */
export const REPORT_FEATURE_SUBSTITUTES: Readonly<Partial<Record<FeatureFlag, readonly FeatureFlag[]>>> = Object.freeze({
  advanced_reporting: ['stakeholder_reports'],
});

/** Does an org with `hasFeature` see a section gated on `required` in a report? */
export function reportFeatureHeld(required: FeatureFlag, hasFeature: (feature: FeatureFlag) => boolean): boolean {
  return hasFeature(required) || (REPORT_FEATURE_SUBSTITUTES[required] ?? []).some((alt) => hasFeature(alt));
}

/**
 * The sections of `sections` the org cannot see without a feature it lacks, in
 * the order given. They stay in a definition: a locked section renders locked and
 * the report still delivers.
 */
export function lockedReportSections(
  sections: readonly ReportSectionId[],
  hasFeature: (feature: FeatureFlag) => boolean,
): ReportSectionId[] {
  return sections.filter((id) => {
    const feature = REPORT_SECTIONS[id].requiresFeature;
    return feature !== undefined && !reportFeatureHeld(feature, hasFeature);
  });
}

// -----------------------------------------------------------------------------
// Templates
// -----------------------------------------------------------------------------

/** The manager-facing templates. Each is a curated, ordered section list. */
export const REPORT_TEMPLATE_IDS = ['weekly_delivery', 'monthly_health', 'quarterly_review'] as const;
export type ReportTemplateId = (typeof REPORT_TEMPLATE_IDS)[number];

/** A named, ordered section list with the cadence it is designed for. */
export interface ReportTemplateMeta {
  /** What a lead picks in the UI. */
  readonly label: string;
  /** What it is FOR, rather than what it contains — shown next to the label. */
  readonly description: string;
  /** The cadence this template assumes, and a new definition's default. A weekly DORA report is mostly noise. */
  readonly cadence: ReportCadence;
  /** The default sections. ORDER is the reading order, and it is deliberate. */
  readonly sections: readonly ReportSectionId[];
}

/**
 * A template is a curated section list, not a free-form picker, because the
 * failure mode of this feature is a report nobody reads. Managers act on answers
 * to four questions — are we shipping, is it getting better or worse, what is
 * blocking us, is anything risky — and each template answers them in that order,
 * so the first thing on the page is a decision or a number with a direction.
 */
export const REPORT_TEMPLATES: Readonly<Record<ReportTemplateId, ReportTemplateMeta>> = {
  weekly_delivery: {
    label: 'Weekly delivery',
    description: 'What shipped and what broke, for a manager who wants one screen on Monday.',
    cadence: 'weekly',
    // NEEDS ATTENTION LEADS: a weekly report's job is to answer "what should I look
    // at". Then: are we shipping, what is breaking, and which pipelines are worst.
    // No DORA here: weekly DORA on a normal team is too small a sample to mean
    // anything, and the locked-section path would dominate the page for orgs
    // without the add-on.
    sections: [
      'needs_attention',
      'execution_count',
      'success_rate',
      'failure_analysis',
      'pipeline_breakdown',
      'promotion',
    ],
  },
  monthly_health: {
    label: 'Monthly health',
    description: 'Delivery plus reliability and plugin health, with the month-over-month move.',
    cadence: 'monthly',
    // A month is the smallest window where DORA bands are meaningful. Adds the
    // supply-chain and posture panels a director is accountable for and a lead
    // rarely volunteers: vulnerable plugins, versions behind, compliance.
    sections: [
      'needs_attention',
      'dora',
      'dora_trend',
      'success_rate',
      'failure_analysis',
      'stage_performance',
      'plugin_vulnerabilities',
      'outdated_plugins',
      'compliance_posture',
    ],
  },
  quarterly_review: {
    label: 'Quarterly review',
    description: 'The full picture for a review conversation, including trends.',
    cadence: 'quarterly',
    // Widest view: delivery, health, supply chain, adoption and cost-of-build.
    // `adoption` and `resource_consumption` are here and nowhere else — both are
    // quarter-scale questions.
    sections: [
      'dora',
      'dora_trend',
      'execution_count',
      'success_rate',
      'failure_analysis',
      'promotion',
      'environments',
      'plugin_vulnerabilities',
      'outdated_plugins',
      'compliance_posture',
      'adoption',
      'resource_consumption',
    ],
  },
};

// -----------------------------------------------------------------------------
// Definition limits
// -----------------------------------------------------------------------------

/** The bounds a definition must fit — the create schema's, and any drafting tool's. */
export const REPORT_DEFINITION_LIMITS = {
  /** Characters in a definition's name. */
  name: 200,
  /** Sections in one definition. */
  sections: 24,
  /** Projects in a `projects` scope. */
  projects: 50,
  /** Characters in one project name. */
  projectName: 200,
  /** Recipients on one definition. */
  recipients: 50,
  /** Characters in one recipient id. */
  recipientId: 255,
  /** Characters in a timezone name. */
  timezone: 64,
} as const;

// -----------------------------------------------------------------------------
// Timezone and week start
// -----------------------------------------------------------------------------

/**
 * Validate an IANA timezone name using the runtime's own tz database, so the
 * allow-list can't drift from what Postgres and `Intl` actually accept.
 *
 * A bare offset like `+05:00` is refused by NAME, not left to Intl (which accepts
 * one on current runtimes): it has no DST rules — which is exactly what a report
 * period must respect. The shape check also keeps injection-shaped input away from
 * `AT TIME ZONE`, where a name Postgres rejects would surface as an opaque query
 * error rather than a 400 naming the field.
 */
export function isValidTimezone(tz: string): boolean {
  if (tz.length > REPORT_DEFINITION_LIMITS.timezone) return false;
  if (!/^[A-Za-z][A-Za-z0-9+_\-]*(\/[A-Za-z0-9+_\-]+)*$/.test(tz)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Parse a `?tz=` (or `timezone`) report timezone, falling back to `orgDefault` and
 * then UTC. Returns the validated name or `{ error }`.
 *
 * Every time-bucketed report takes one: bucketing in the database session's
 * timezone (UTC in every deploy) meant a US team's "Monday" report cut off Sunday
 * evening, so the week a manager read was not the week the team worked.
 */
export function parseReportTimezone(
  query: Record<string, unknown>,
  orgDefault?: string,
): string | { error: string } {
  const raw = query.tz ?? query.timezone;
  const tz = typeof raw === 'string' && raw.length > 0 ? raw : (orgDefault ?? 'UTC');
  if (!isValidTimezone(tz)) return { error: `tz must be a valid IANA timezone name (e.g. America/Chicago), got: ${tz}` };
  return tz;
}

/** Parse a `?weekStart=` value, falling back to `orgDefault` and then Monday. */
export function parseWeekStart(
  query: Record<string, unknown>,
  orgDefault?: string,
): WeekStart | { error: string } {
  const value = String(query.weekStart ?? orgDefault ?? 'monday');
  if (!(WEEK_STARTS as readonly string[]).includes(value)) {
    return { error: `weekStart must be one of: ${WEEK_STARTS.join(', ')}` };
  }
  return value as WeekStart;
}

// -----------------------------------------------------------------------------
// The draft and the request it becomes
// -----------------------------------------------------------------------------

/**
 * A drafted definition: what a drafting tool decided, before it becomes a request.
 * Auto-send and the AI provider are absent BY TYPE — a draft cannot set them.
 */
export interface ReportDefinitionDraft {
  readonly name: string;
  readonly template: ReportTemplateId;
  readonly cadence: ReportCadence;
  /** Empty ⇒ the template's own sections. */
  readonly sections: readonly ReportSectionId[];
  /** `projects` is read only for a `projects` scope. */
  readonly scope: { readonly kind: ReportScopeKind; readonly projects?: readonly string[] };
  /** Ids of the org's existing recipients, never addresses. */
  readonly recipientIds: readonly string[];
  /** Absent ⇒ the organization's default applies on the server. */
  readonly timezone?: string;
  /** Absent ⇒ the organization's default applies on the server. */
  readonly weekStart?: WeekStart;
}

/** The `POST /reports/stakeholder/definitions` body a draft commits. */
export interface ReportDefinitionRequest {
  name: string;
  template: ReportTemplateId;
  cadence: ReportCadence;
  sections: ReportSectionId[];
  scope: { kind: ReportScopeKind; projects?: string[] };
  recipients: string[];
  timezone?: string;
  weekStart?: WeekStart;
  /** Always off: the report lead reviews each run before it is sent. */
  autoSend: false;
  /** Always none: the summary is turned on later, on the Reports page, with the org's own key. */
  aiProvider: null;
}

/**
 * The exact create body for `draft`. The Ask card commits this object and nothing
 * else, so what the user reviewed is what is sent.
 */
export function buildReportDefinitionRequest(draft: ReportDefinitionDraft): ReportDefinitionRequest {
  const sections = draft.sections.length > 0 ? draft.sections : REPORT_TEMPLATES[draft.template].sections;
  return {
    name: draft.name.trim(),
    template: draft.template,
    cadence: draft.cadence,
    sections: [...sections],
    scope: draft.scope.kind === 'projects'
      ? { kind: 'projects', projects: [...new Set(draft.scope.projects ?? [])] }
      : { kind: draft.scope.kind },
    recipients: [...draft.recipientIds],
    ...(draft.timezone !== undefined ? { timezone: draft.timezone } : {}),
    ...(draft.weekStart !== undefined ? { weekStart: draft.weekStart } : {}),
    autoSend: false,
    aiProvider: null,
  };
}
