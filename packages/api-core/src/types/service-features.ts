// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The instance's optional services, as platform's PUBLIC `GET /config` answers
 * them (`serviceFeatures`). The ONE definition: platform builds the answer
 * against it (`satisfies ServiceFeatures`) and readers (the Ask caller profile)
 * parse it, so a switch can't be renamed or dropped on one side only.
 *
 * Compliance is deliberately absent: the compliance service always runs and
 * pipeline/plugin always enforce its rules. Platform's `COMPLIANCE_ENABLED`
 * gates only platform's own registration-time check, so it is no instance switch.
 */
export type ServiceFeature = 'billing' | 'email' | 'oauth';

/** `GET /config`'s `serviceFeatures`: whether each optional service is on. */
export type ServiceFeatures = Record<ServiceFeature, boolean>;
