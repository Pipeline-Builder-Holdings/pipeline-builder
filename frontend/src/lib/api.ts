// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import sessionApi from './api/session-client';
import { organizationsApi } from './api/domains/organizations';
import { adminApi } from './api/domains/admin';
import { billingApi } from './api/domains/billing';
import { pluginsApi } from './api/domains/plugins';
import { pipelinesApi } from './api/domains/pipelines';
import { pipelineTemplatesApi } from './api/domains/pipeline-templates';
import { registryApi } from './api/domains/registry';
import { observabilityApi } from './api/domains/observability';
import { messagesApi } from './api/domains/messages';
import { reportingApi } from './api/domains/reporting';
import { reportingSecurityApi } from './api/domains/reporting-security';
import { reportingInsightsApi } from './api/domains/reporting-insights';
import { reportingFlowApi } from './api/domains/reporting-flow';
import { reportingBenchmarkApi } from './api/domains/reporting-benchmark';
import { reportingDeliveryApi } from './api/domains/reporting-delivery';
import { stakeholderReportsApi } from './api/domains/stakeholder-reports';
import { complianceApi } from './api/domains/compliance';
import { askApi } from './api/domains/ask';
import { ecosystemApi } from './api/domains/ecosystem';
import { pluginInstallsApi } from './api/domains/plugin-installs';
import { pluginReviewsApi } from './api/domains/plugin-reviews';
import { toolchainApi } from './api/domains/toolchain';
import { pluginRetentionApi } from './api/domains/plugin-retention';

/** Every domain the session client does not carry itself: added to it here, and typed from this list. */
const DOMAINS = [
  organizationsApi,
  adminApi,
  billingApi,
  pluginsApi,
  pipelinesApi,
  pipelineTemplatesApi,
  registryApi,
  observabilityApi,
  messagesApi,
  reportingApi,
  reportingSecurityApi,
  reportingInsightsApi,
  reportingFlowApi,
  reportingBenchmarkApi,
  reportingDeliveryApi,
  stakeholderReportsApi,
  complianceApi,
  askApi,
  ecosystemApi,
  pluginInstallsApi,
  pluginReviewsApi,
  toolchainApi,
  pluginRetentionApi,
] as const;

/** `A | B` → `A & B`, so the client is typed with every domain's methods at once. */
type Intersect<U> = (U extends unknown ? (value: U) => void : never) extends (value: infer I) => void ? I : never;

/**
 * The whole api client: the session client (core + auth + the shell's calls)
 * with every other domain added to the SAME instance, so there is one session.
 */
const api = Object.assign(sessionApi, ...DOMAINS.map((domain) => domain(sessionApi))) as
  typeof sessionApi & Intersect<ReturnType<(typeof DOMAINS)[number]>>;

export default api;

export { ApiError, ConflictError } from './api/errors';
