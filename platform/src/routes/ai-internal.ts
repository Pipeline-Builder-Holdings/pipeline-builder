// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { PLATFORM_INTERNAL, contractRoute } from '@pipeline-builder/api-core';
import { Router } from 'express';
import { getOrgAIAccess, getOrgAIKey, getOrgAISwitch } from '../controllers/ai-internal.js';
import { internalServiceOnly } from '../middleware/index.js';

/**
 * `/internal/ai/*` — an org's AI switch, which providers it holds its own key for, and
 * (audited) the decrypted key itself (controllers/ai-internal.ts). INTERNAL: the access
 * and key reads are for the three services that make AI calls on an org's key —
 * `pipeline` and `plugin` (generation), `reporting` (report summaries). The SWITCH read
 * (`/switch`, the switch alone) also admits `ask-agent`, which answers only with the
 * Platform model (so it never reads a key or the provider list) but honours the org's
 * `aiEnabled`, and `message`, whose offers sentiment read honours the org's `aiEnabled`
 * before reading any support text. The mesh policy on the Istio targets names the same
 * callers; compose relies on this gate alone.
 */
/** Where `mount.ts` mounts this router — the contracts' paths are under it. */
export const AI_INTERNAL_MOUNT = '/internal/ai';

const { orgAIAccess: ACCESS, orgAIKey: KEY, orgAISwitch: SWITCH } = PLATFORM_INTERNAL;


const router: Router = Router();

/** The org's effective AI switch, alone. */
router.get(contractRoute(SWITCH, AI_INTERNAL_MOUNT), ...internalServiceOnly(SWITCH.callers), getOrgAISwitch);

/** The org's AI switch + configured provider NAMES. */
router.get(contractRoute(ACCESS, AI_INTERNAL_MOUNT), ...internalServiceOnly(ACCESS.callers), getOrgAIAccess);

/** The org's decrypted key for one provider. Audited as `org.ai-key.read`. */
router.get(contractRoute(KEY, AI_INTERNAL_MOUNT), ...internalServiceOnly(KEY.callers), getOrgAIKey);

export default router;
