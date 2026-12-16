// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { CheckCircle2, CircleHelp, XCircle } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Callout } from '@/components/ui/Callout';
import { ECOSYSTEM_MANAGER_ROLE_NAME, PUBLISHER_VERIFIER_ROLE_NAME } from '@/lib/ecosystem-access';
import type { ApproverStanding, VerifiedCheckId, VerifiedEligibility } from '@/types/ecosystem';

const VERIFIED_CHECK_LABELS: Record<VerifiedCheckId, string> = {
  plan: 'Plan',
  domain: 'Verified domain',
  owner_mfa: 'Owner MFA',
};

/**
 * Who holds each ecosystem decision permission: the seeded Role (singular, as
 * the roster names it) and the rights it carries. `publishers:verify` is the
 * Publisher Verifier Role, not Ecosystem Manager.
 */
export const APPROVER_ROLE = {
  'plugins:moderate': { holder: ECOSYSTEM_MANAGER_ROLE_NAME, rights: 'moderation' },
  'publishers:verify': { holder: PUBLISHER_VERIFIER_ROLE_NAME, rights: 'publisher-verification' },
} as const satisfies Record<ApproverStanding['permission'], { holder: string; rights: string }>;

/** A check's pass / fail / unknown (`ok: null`) presentation. */
const CHECK_RESULT = {
  pass: { color: 'green', mark: ' ✓', Icon: CheckCircle2, tone: 'text-success-strong' },
  fail: { color: 'red', mark: ' ✗', Icon: XCircle, tone: 'text-danger-strong' },
  unknown: { color: 'gray', mark: ' ?', Icon: CircleHelp, tone: 'text-fg-muted' },
} as const;
const checkResult = (ok: boolean | null) => CHECK_RESULT[ok === true ? 'pass' : ok === false ? 'fail' : 'unknown'];

/**
 * The automatic Verified-eligibility checks — plan, a DNS-verified
 * domain, owner MFA — as a compact badge row (`compact`) or a list with each
 * check's detail. `ok: null` means platform couldn't answer (the server treats
 * that as a refusal).
 */
export function VerifiedEligibilityChecks({ eligibility, compact = false, title }: {
  eligibility: VerifiedEligibility;
  compact?: boolean;
  title?: string;
}) {
  if (compact) {
    return (
      <span className="inline-flex flex-wrap gap-1" data-testid="verified-checks">
        {eligibility.checks.map((c) => (
          <Badge key={c.id} color={checkResult(c.ok).color}>
            <span title={c.detail}>{VERIFIED_CHECK_LABELS[c.id]}{checkResult(c.ok).mark}</span>
          </Badge>
        ))}
      </span>
    );
  }
  return (
    <div className="space-y-1.5 rounded-lg border border-default p-3" data-testid="verified-eligibility">
      <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-fg">
        {title ?? 'Verified eligibility'}
        <Badge color={eligibility.eligible ? 'green' : 'red'}>{eligibility.eligible ? 'Eligible' : 'Not eligible'}</Badge>
      </div>
      <ul className="space-y-1 text-xs">
        {eligibility.checks.map((c) => {
          const { Icon, tone } = checkResult(c.ok);
          return (
            <li key={c.id} className="flex items-start gap-1.5">
              <Icon className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${tone}`} aria-hidden />
              <span>
                <span className="font-medium text-fg">{VERIFIED_CHECK_LABELS[c.id]}:</span>{' '}
                <span className="text-fg-muted">{c.detail}</span>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * The approver headroom warning. For the
 * console as a whole (`scope="console"`): below two Ecosystem Managers a
 * superadmin must be the second approver; below three there is no holiday
 * cover. For one request (`scope="request"`): how many could still decide it
 * after the requester's conflicts. Renders nothing while the count is unknown.
 */
export function ApproverStandingNotice({ standing, minimum = 3, scope, requiresTwoPerson = true }: {
  standing: ApproverStanding | null | undefined;
  minimum?: number;
  scope: 'console' | 'request';
  requiresTwoPerson?: boolean;
}) {
  const count = standing?.count;
  if (!standing || !count) return null;
  // NAMES THE PERMISSION. The console renders one of these per standing, and
  // the two stall different things — `plugins:moderate` the publish queue,
  // `publishers:verify` the Verified and unsuspend decisions.
  const { holder, rights } = APPROVER_ROLE[standing.permission];
  if (scope === 'request') {
    return (
      <p className={`text-xs ${standing.belowTwoPerson && requiresTwoPerson ? 'text-warning-strong' : 'text-fg-muted'}`} data-testid="request-approvers">
        {count.eligible} of {count.holders} {holder}{count.holders === 1 ? '' : 's'} with {rights} rights can decide this
        request (the rest have a conflict of interest){count.superadmins > 0 ? `; ${count.superadmins} superadmin${count.superadmins === 1 ? '' : 's'} can also act` : ''}.
        {standing.belowTwoPerson && requiresTwoPerson && ' Two-person approval will need a superadmin.'}
      </p>
    );
  }
  if (standing.belowTwoPerson) {
    return (
      <Callout variant="warning" title={`Fewer than two approvers with ${rights} rights`}>
        Only {count.holders} system-org member{count.holders === 1 ? ' holds' : 's hold'} {rights} rights, so
        two-person approvals need a superadmin as the other approver. Keep at least {minimum}: add {holder}s on the
        Ecosystem Managers tab.
      </Callout>
    );
  }
  if (standing.belowMinimum) {
    return (
      <Callout variant="warning" title={`Below ${minimum} approvers with ${rights} rights`}>
        {count.holders} can cover two-person approval today, but not an absence. Keep at least
        {' '}{minimum}.
      </Callout>
    );
  }
  return null;
}
