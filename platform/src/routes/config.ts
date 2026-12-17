// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { sendSuccess, getPrimarySupportAlias, getAllSupportAliases, PLAN_TIERS, VALID_TIERS, type PlanTier, type ServiceFeatures } from '@pipeline-builder/api-core';
import { Router } from 'express';
import { config } from '../config/index.js';
import { OAUTH_PROVIDER_NAMES } from '../types/oauth-provider.js';

const router: Router = Router();

/**
 * The EFFECTIVE per-tier preset limits for the four displayed quota dimensions,
 * sourced from api-core `PLAN_TIERS` so `PLAN_TIER_*` env overrides are honored.
 * Served so the quota-admin editor prefills from the deployment's real limits
 * instead of a hardcoded frontend copy that would drift under env overrides. Only
 * the user-facing flow dimensions are exposed (not seats/storage/retention,
 * which the editor doesn't set); the frontend keeps a hardcoded table as a
 * fail-soft fallback if this is absent.
 *
 * `cpuCredits` belongs here for the same reason the rest do: it takes a
 * `PLAN_TIER_<TIER>_CPU_CREDITS` override like every other dimension, and an
 * omitted key leaves the editor prefilling a number the deployment does not
 * actually enforce.
 */
type TierPreset = {
  plugins: number;
  pipelines: number;
  cpuCredits: number;
  apiCalls: number;
  automationCalls: number;
  aiCalls: number;
};

const tierPresets: Record<PlanTier, TierPreset> =
  Object.fromEntries(
    (VALID_TIERS as readonly PlanTier[]).map((tier) => {
      const l = PLAN_TIERS[tier].limits;
      return [tier, {
        plugins: l.plugins,
        pipelines: l.pipelines,
        cpuCredits: l.cpuCredits,
        apiCalls: l.apiCalls,
        automationCalls: l.automationCalls,
        aiCalls: l.aiCalls,
      }];
    }),
  ) as Record<PlanTier, TierPreset>;

/** GET /config - Public endpoint returning service feature flags.
 *  `sendSuccess` uses res.status().json() and never touches Cache-Control,
 *  so the explicit `res.set('Cache-Control', ...)` above survives. */
router.get('/', (_req, res) => {
  res.set('Cache-Control', 'public, max-age=300');
  sendSuccess(res, 200, {
    serviceFeatures: {
      billing: config.billing.enabled,
      // Read by Ask's caller profile: compliance tools are offered only when on.
      compliance: config.compliance.enabled,
      email: config.email.enabled,
      // Social sign-in is available when ANY provider is configured.
      oauth: OAUTH_PROVIDER_NAMES.some((name) => config.oauth[name].enabled),
    } satisfies ServiceFeatures,
    // Primary support alias (from SUPPORT_ALIASES) so the UI's compose "To"
    // field prefills the configured value instead of a hardcoded string.
    supportAlias: getPrimarySupportAlias(),
    // ALL configured support aliases, so the compose recipient picker can list
    // every support inbox (support@, help@, …) as a distinct suggestion.
    supportAliases: getAllSupportAliases(),
    // Deployment target (DEPLOY_TARGET runtime env) so the client can adapt
    // target-specific UI — e.g. the onboarding CLI-setup step only shows the
    // AWS-only store-token/setup-account section on the aws-ec2/aws-eks targets.
    // Runtime (not a NEXT_PUBLIC_* build-time inline): the frontend ships as one
    // shared prebuilt image across all targets.
    deployTarget: config.deployTarget,
    // Whether the operator consoles are served (ADMIN_CONSOLES_ENABLED). The
    // dashboard's Operator consoles card hides itself when they are not, rather
    // than offering five tiles that each 404.
    adminConsolesEnabled: config.adminConsolesEnabled,
    // Whether the dashboard offers the Ask agent or help topics only. Ask
    // answers only with the Platform model, so it is offered only when BOTH
    // ASK_AGENT_ENABLED and PLATFORM_MODEL_ENABLED are true: without the
    // Platform model it is help topics only, the same as Ask turned off. Runtime
    // for the same reason as deployTarget: one prebuilt frontend image serves
    // every target. Ask's schedule is separate and lives on the ask-agent
    // service (GET /ask-agent/availability).
    askAgentEnabled: config.askAgentEnabled && config.platformModelEnabled,
    // Effective per-tier quota presets (honors PLAN_TIER_* env overrides) so the
    // quota-admin editor prefills from real limits, not a drifting hardcoded copy.
    tierPresets,
    // The CLI package name + docs link (CLI_NPM_PACKAGE / CLI_NPM_URL) so the
    // onboarding step's install command and link follow a republished or
    // white-labelled CLI instead of hardcoding the public npm one.
    cli: config.cli,
    // Whether the sign-in page arms its conditional-UI (autofill) passkey
    // request (WEBAUTHN_AUTOFILL_ENABLED). A runtime kill switch for a browser
    // release that breaks conditional UI; the explicit passkey button works
    // either way.
    passkeyAutofill: config.auth.webauthn.autofillEnabled,
  });
});

export default router;
