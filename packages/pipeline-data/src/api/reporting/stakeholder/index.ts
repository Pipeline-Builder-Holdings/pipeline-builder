// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The stakeholder-report engine: period resolution, the section registry (keyed by
 * api-core's report catalog, which also holds the templates), and the composer that
 * turns them into a frozen snapshot.
 *
 * Enumerated rather than `export *` so the module's internals (the civil-date
 * helpers, the headline heuristics) stay private — the same discipline
 * reporting-service.ts applies to the reporting modules.
 */

export {
  resolvePeriod,
  resolvePeriodByLabel,
  rejectUnreportablePeriod,
  nextPeriodBoundary,
  completePeriodsSince,
  type ResolvedPeriod,
  type PeriodRejection,
} from './period.js';

export {
  registerReportSection,
  getReportSection,
  allSections,
  sectionIds,
  type SectionSpec,
  type SectionContext,
  type SectionDataSource,
} from './sections.js';

export {
  composeSnapshot,
  LOW_SAMPLE_THRESHOLD,
  type ReportSnapshot,
  type ComposedSection,
  type DataQualityNote,
  type ComposeOptions,
  type TrendDirection,
} from './compose.js';

export {
  renderReportHtml,
  reportFileName,
  trendSentence,
  type ReportHtmlInput,
} from './report-html.js';

export {
  StakeholderReportStore,
  stakeholderReportStore,
  hashReportToken,
  mintReportToken,
  MAX_REPORT_BOUNCES,
  RECIPIENT_VERIFICATION_TTL_MS,
  type CreateDefinitionInput,
  type UpdateDefinitionInput,
  type MintedShareLink,
  type ResolvedShareLink,
  type StakeholderStorageUsage,
} from './store.js';
