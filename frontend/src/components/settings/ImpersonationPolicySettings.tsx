// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useState } from 'react';
import { EyeOff } from 'lucide-react';
import { SectionCard } from '@/components/ui/SectionCard';
import { Callout } from '@/components/ui/Callout';
import { Button } from '@/components/ui/Button';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { InlineLoading } from '@/components/ui/Loading';
import { RetryError } from '@/components/ui/RetryError';
import { ToggleRow } from '@/components/ui/SettingRow';
import { StepUpModal } from '@/components/admin/StepUpModal';
import { useFetch } from '@/hooks/useFetch';
import api from '@/lib/api';
import { formatError } from '@/lib/constants';
import type { EffectiveImpersonationPolicyDto, ImpersonationPolicy } from '@/lib/api/domains/organizations-policies';
import { useResetOnChange } from '@/hooks/useResetOnChange';
import { useStepUpSave } from './useStepUpSave';

/** Each policy in plain language, from most to least permissive (the picker's order). */
const POLICIES = {
  open: {
    label: 'Open',
    description: 'Platform administrators can view a member\'s account without asking. Every view is still logged.',
  },
  consent: {
    label: 'Ask first',
    description: 'Someone must approve each request before an administrator can view an account.',
  },
  denied: {
    label: 'Emergencies only',
    description: 'No normal access. Emergency access needs a second platform administrator and notifies every admin here.',
  },
} as const satisfies Record<ImpersonationPolicy, { label: string; description: string }>;
const POLICY_IDS = Object.keys(POLICIES) as ImpersonationPolicy[];

/**
 * Whether platform administrators may view this organization's accounts.
 *
 * Shows both the organization's OWN setting and the one that actually APPLIES.
 * A parent organization can require something stricter (strictest wins), and
 * without saying so an admin who picks "Open" would never learn why it isn't.
 *
 * Saving requires re-entering the password: loosening this widens who can see
 * the organization's data.
 */
export function ImpersonationPolicySettings({ orgId, readOnly }: { orgId: string; readOnly: boolean }) {
  const [policy, setPolicy] = useState<EffectiveImpersonationPolicyDto | null>(null);
  const [draft, setDraft] = useState<{ impersonationPolicy: ImpersonationPolicy; allowSelfApproval: boolean } | null>(null);
  // The page stays mounted across an org switch, so a new `orgId` arrives in
  // place: drop the previous org's policy and draft at once, rather than show
  // (and offer to save) them as this org's until — or, if its read fails,
  // instead of — the new read.
  useResetOnChange(orgId, () => {
    setPolicy(null);
    setDraft(null);
  });

  const read = useFetch(
    async (signal): Promise<EffectiveImpersonationPolicyDto | null> => (await api.getImpersonationPolicy(orgId, { signal })).data ?? null,
    [orgId],
  );
  const loading = read.loading && !policy;
  // The read seeds the policy; a save then replaces it with the write's answer.
  useEffect(() => {
    if (!read.data) return;
    setPolicy(read.data);
    // Edit the org's OWN setting — that is what saving changes.
    setDraft({ impersonationPolicy: read.data.own.policy, allowSelfApproval: read.data.own.allowSelfApproval });
  }, [read.data]);

  const dirty = !!policy && !!draft && (
    draft.impersonationPolicy !== policy.own.policy || draft.allowSelfApproval !== policy.own.allowSelfApproval
  );

  const saving = useStepUpSave({
    orgId,
    save: (stepUpToken) => {
      if (!draft) throw new Error('Could not save the access policy');
      return api.updateImpersonationPolicy(orgId, draft, stepUpToken);
    },
    // e.g. "Emergencies only" on a deployment with a single platform administrator.
    errorFallback: 'Could not save the access policy',
    // The server's message says when a parent overrides the new setting.
    successMessage: 'Access policy saved',
    onSaved: (res) => {
      if (!res.data) return;
      setPolicy(res.data);
      setDraft({ impersonationPolicy: res.data.own.policy, allowSelfApproval: res.data.own.allowSelfApproval });
    },
  });

  return (
    <SectionCard
      icon={EyeOff}
      title="Administrator access"
      description="Whether platform administrators can view your members' accounts, for support and incidents. Every view is read-only and appears in the audit log."
    >
      {saving.error && <div className="mb-3"><ErrorAlert message={saving.error} /></div>}

      {read.error && !policy ? (
        <RetryError message={formatError(read.error, 'Could not load the access policy')} onRetry={read.refetch} />
      ) : loading || !policy || !draft ? (
        <InlineLoading className="py-4 text-sm text-fg-muted" />
      ) : (
        <div className="space-y-4">
          {!policy.resolved && (
            <Callout variant="warning">
              The parent organization&apos;s setting couldn&apos;t be read, so the strictest policy applies until it can.
            </Callout>
          )}
          {policy.resolved && policy.inheritedFrom && (
            <Callout variant="neutral">
              {policy.inheritedFromName
                ? <>The parent organization <strong>{policy.inheritedFromName}</strong> requires</>
                : 'Your parent organization requires'}{' '}
              a stricter policy, so <strong>{POLICIES[policy.policy].label}</strong> applies here
              {policy.policy !== policy.own.policy ? ` even though this organization is set to ${POLICIES[policy.own.policy].label}` : ''}.
            </Callout>
          )}

          <fieldset disabled={readOnly} className="space-y-2">
            <legend className="sr-only">Access policy</legend>
            {POLICY_IDS.map((id) => (
              <label
                key={id}
                className="flex cursor-pointer items-start gap-3 rounded-lg border border-default p-3 has-[:checked]:border-accent"
              >
                <input
                  type="radio"
                  name="impersonation-policy"
                  value={id}
                  className="mt-1"
                  checked={draft.impersonationPolicy === id}
                  onChange={() => setDraft({ ...draft, impersonationPolicy: id })}
                />
                <span>
                  <span className="block text-sm font-medium">{POLICIES[id].label}</span>
                  <span className="block text-xs text-fg-muted">{POLICIES[id].description}</span>
                </span>
              </label>
            ))}
          </fieldset>

          <ToggleRow
            label="Let members approve access to their own account"
            description="When off, requests go to this organization's admins instead of the member."
            checked={draft.allowSelfApproval}
            disabled={readOnly || draft.impersonationPolicy === 'open'}
            onChange={(v) => setDraft({ ...draft, allowSelfApproval: v })}
          />

          <div className="flex justify-end">
            <Button type="button" readOnly={readOnly} disabled={!dirty} loading={saving.pending} onClick={saving.request}>
              Save
            </Button>
          </div>
        </div>
      )}

      {saving.confirming && (
        <StepUpModal
          action="Change who can view this organization's accounts"
          onConfirmed={saving.confirm}
          onClose={saving.cancel}
        />
      )}
    </SectionCard>
  );
}
