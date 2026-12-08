// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Read every api-core setting once, now.
 *
 * Most of api-core's knobs are read lazily: `apiCoreConfig`'s leaves on first
 * use, and the accessor functions below per call (because tests set
 * `process.env` between cases). A bad value of such a knob would be recorded
 * only AFTER a service's start-up `assertEnvValid`, so the service booted on the
 * default and merely warned on first use. api-server's `startServer` (and
 * platform's boot) call {@link readEveryApiCoreSetting} right before
 * `assertEnvValid`, so every malformed or out-of-range api-core knob refuses the
 * boot naming its variable, as docs/environment-variables.md promises.
 *
 * Not here: `S3_FORCE_PATH_STYLE` (the `./s3` subpath, which loads the AWS SDK;
 * the services that use it read `s3ForcePathStyle()` in their own read-all).
 */

import { apiCoreConfig } from './config.js';
import { businessCalendar } from './helpers/support-calendar.js';
import { deadmanConfig, slackAlertsConfig } from './services/alert-delivery.js';
import { apiKeyExchangeTimeoutMs } from './services/api-key-exchange.js';
import { jwksFetchTimeoutMs } from './services/jwks-cache.js';
import { onCallInboundConfig } from './services/pagerduty-inbound.js';
import { pagerDutyConfig } from './services/pagerduty.js';
import { envSseTicketCaps } from './services/sse-ticket-store.js';
import { scanStaleHours } from './services/version-vuln-policy.js';
import {
  isAnonymousSubmissionsEnabled, isOfficialAutoApprovalEnabled, isPluginPublishingEnabled, isPluginReviewsEnabled,
} from './types/ecosystem.js';
import { isBillingEnabled } from './types/plan-tiers.js';
import { pluginVulnFailOn, pluginVulnGateKev, pluginVulnMaxFindings } from './types/plugin-scan.js';
import { readConfigTree } from './utils/env.js';
import { INTERNAL_SERVICES, serviceEndpoint } from './utils/service-registry.js';

/** Read every lazily read api-core knob, so each bad value is recorded before `assertEnvValid`. */
export function readEveryApiCoreSetting(): void {
  readConfigTree(apiCoreConfig);
  for (const service of INTERNAL_SERVICES) serviceEndpoint(service);
  isBillingEnabled();
  isOfficialAutoApprovalEnabled();
  isPluginPublishingEnabled();
  isAnonymousSubmissionsEnabled();
  isPluginReviewsEnabled();
  pluginVulnMaxFindings();
  pluginVulnFailOn();
  pluginVulnGateKev();
  scanStaleHours();
  pagerDutyConfig();
  onCallInboundConfig();
  slackAlertsConfig();
  deadmanConfig();
  businessCalendar();
  envSseTicketCaps();
  jwksFetchTimeoutMs();
  apiKeyExchangeTimeoutMs();
}
