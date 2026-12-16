// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Pure helpers for scan-step exemptions (see `@/types/step-exemptions`): the
 * words a refusal is shown in, a status as a badge, the request form's checks,
 * and which steps an exemption currently covers.
 */

import { ApiError, MfaRequiredError } from '@/lib/api/errors';
import { formatError } from '@/lib/constants';
import {
  STEP_EXEMPTION_MAX_DAYS, STEP_EXEMPTION_REASON_MAX, STEP_EXEMPTION_REASON_MIN,
  type StepExemptionStatus, type StepExemptionView,
} from '@/types/step-exemptions';
import type { BadgeColor } from '@/components/ui/Badge';

/** Each stored status as its badge (an `active` exemption shows `Active` instead). */
const STATUS_BADGE = {
  pending: { color: 'blue', label: 'Pending approval' },
  // Approved but no longer active: its expiry passed (the server reads it `expired` once superseded).
  approved: { color: 'gray', label: 'Expired' },
  rejected: { color: 'red', label: 'Rejected' },
  revoked: { color: 'gray', label: 'Revoked' },
  expired: { color: 'gray', label: 'Expired' },
} as const satisfies Record<StepExemptionStatus, { color: BadgeColor; label: string }>;

/** A status as the badge shows it. `active` wins over the stored `approved`. */
export function stepExemptionBadge(e: Pick<StepExemptionView, 'status' | 'active'>): { color: BadgeColor; label: string } {
  if (e.active) return { color: 'yellow', label: 'Active' };
  return STATUS_BADGE[e.status] ?? { color: 'gray', label: e.status };
}

/** A step-exemption refusal in words, by the server's code (given the server's own message). */
const STEP_EXEMPTION_ERROR_TEXT: Readonly<Partial<Record<string, (message: string) => string>>> = {
  STEP_EXEMPTION_NOT_ALLOWED: (m) => `Only a security scan step of this pipeline can be exempted. ${m}`,
  STEP_EXEMPTION_EXISTS: () => 'This step already has a pending or active exemption. Withdraw or revoke that one before requesting another.',
  STEP_EXEMPTION_HUMAN_REQUIRED: () => 'Exemptions are requested and decided by a person signed in to the dashboard, not by an access key or service account.',
  STEP_EXEMPTION_SELF_APPROVE: (m) => `You requested this exemption, so someone else with compliance approval rights must approve it. ${m}`,
  STEP_EXEMPTION_NOT_PENDING: () => 'This request is no longer pending: it was already decided, withdrawn, or it expired. The list has been refreshed.',
  STEP_EXEMPTION_STALE: () => 'The step changed since this was requested: it was removed, is no longer a security step, or now runs a different plugin or version. '
    + 'It can no longer be approved. The requester must withdraw it and request a new exemption.',
  VALIDATION_ERROR: (m) => `The request was not accepted: ${m}`,
};

/**
 * The refusal of a step-exemption call in words a person can act on, keyed by
 * the server's code. `null` for an MFA refusal: the dashboard shell already
 * shows its own dialog for that (enrol a factor / sign in again).
 */
export function stepExemptionErrorText(err: unknown, fallback: string): string | null {
  if (err instanceof MfaRequiredError) return null;
  if (!(err instanceof ApiError)) return formatError(err, fallback);
  const text = err.code && Object.hasOwn(STEP_EXEMPTION_ERROR_TEXT, err.code) ? STEP_EXEMPTION_ERROR_TEXT[err.code] : undefined;
  if (text) return text(err.message);
  if (err.statusCode === 404) return 'This exemption is no longer pending or active, so there is nothing to revoke. The list has been refreshed.';
  return formatError(err, fallback);
}

/** Why the request form can't be sent yet, or null when it can. */
export function stepExemptionFormProblem(form: { stepKey: string; reason: string; days: string }): string | null {
  if (!form.stepKey.trim()) return 'Choose the step to exempt.';
  const reason = form.reason.trim();
  if (reason.length < STEP_EXEMPTION_REASON_MIN) return `Give a reason of at least ${STEP_EXEMPTION_REASON_MIN} characters.`;
  if (reason.length > STEP_EXEMPTION_REASON_MAX) return `Keep the reason to ${STEP_EXEMPTION_REASON_MAX} characters.`;
  const days = Number(form.days);
  if (!/^\d+$/.test(form.days.trim()) || days < 1 || days > STEP_EXEMPTION_MAX_DAYS) {
    return `Choose between 1 and ${STEP_EXEMPTION_MAX_DAYS} days.`;
  }
  return null;
}

/** Per step label: its active exemption, else its pending request (the badge on a steps list). */
export function exemptionsByStep(exemptions: readonly StepExemptionView[]): Map<string, StepExemptionView> {
  const out = new Map<string, StepExemptionView>();
  for (const e of exemptions) {
    if (e.active) out.set(e.stepKey, e);
    else if (e.status === 'pending' && !out.get(e.stepKey)?.active) out.set(e.stepKey, e);
  }
  return out;
}

/** `publisher/name` → its parts (a bare name has no publisher). */
export function splitPluginRef(plugin: string): { name: string; publisher?: string } {
  const slash = plugin.indexOf('/');
  return slash > 0 ? { publisher: plugin.slice(0, slash), name: plugin.slice(slash + 1) } : { name: plugin };
}
