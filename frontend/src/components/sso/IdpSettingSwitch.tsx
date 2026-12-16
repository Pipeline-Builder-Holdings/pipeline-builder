// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useState, type ReactNode } from 'react';
import { StepUpModal } from '@/components/admin/StepUpModal';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { Switch } from '@/components/ui/Switch';
import { useToast } from '@/components/ui/Toast';
import { useMutation } from '@/hooks/useMutation';
import api from '@/lib/api';
import { formatError } from '@/lib/constants';
import { showIdpSaveWarnings } from '@/lib/idp-save-warnings';
import type { OrgIdpConfigDto } from '@/types';

type IdpPatchResult = Awaited<ReturnType<typeof api.patchOwnOrgIdpConfig>>;

/** What the step-up dialog says for one direction of the switch. */
interface SwitchStepUp {
  title?: string;
  action: string;
  details?: ReactNode;
}

/**
 * One boolean setting of the SSO connection as a switch (`PATCH
 * /organization/:id/idp`, strong step-up): the enable switch and "SSO
 * required". The switch shows the stored value until the PATCH lands, so it is
 * locked meanwhile: a second click would open another step-up and send it again.
 */
export function IdpSettingSwitch({
  orgId, config, field, readOnly, blocker = null, label, description, stepUp, errorFallback, onSaved, testId,
}: {
  orgId: string;
  config: OrgIdpConfigDto;
  field: 'enabled' | 'ssoRequired';
  readOnly: boolean;
  /** Why it can't be switched on yet (shown under it, and it is locked), or null. */
  blocker?: string | null;
  label: string;
  description: ReactNode;
  stepUp: (next: boolean) => SwitchStepUp;
  errorFallback: (next: boolean) => string;
  onSaved: (config: OrgIdpConfigDto) => void;
  /** The wrapper's test id, and the switch's element id. */
  testId: string;
}) {
  const [pending, setPending] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();

  const applied = (res: IdpPatchResult | undefined) => {
    if (!res) return;
    if (res.data?.config) onSaved(res.data.config);
    showIdpSaveWarnings(res, toast);
  };

  const write = useMutation({
    fn: (next: boolean, stepUpToken: string) => api.patchOwnOrgIdpConfig(orgId, { [field]: next }, stepUpToken),
    scopeKey: orgId,
    onSuccess: (res) => applied(res),
    // A token that raced its expiry is refused again and the global dialog
    // replays the PATCH: its config is the switch's new state too.
    onStepUpResumed: (replay) => applied(replay as IdpPatchResult | undefined),
    onError: (err, _message, next) => setError(formatError(err, errorFallback(next))),
  });

  const save = async (stepUpToken: string) => {
    const next = pending;
    setPending(null);
    if (next === null) return;
    setError(null);
    await write.run(next, stepUpToken);
  };

  const dialog = pending === null ? null : stepUp(pending);
  return (
    <div className="space-y-2" data-testid={testId}>
      <div className="flex items-start gap-3">
        <Switch
          id={testId}
          checked={config[field]}
          disabled={readOnly || !!blocker || write.pending}
          onChange={(v) => setPending(v)}
          aria-label={label}
        />
        <div className="text-sm">
          <label htmlFor={testId} className="font-medium">{label}</label>
          <p className="text-xs text-fg-muted">{description}</p>
          {blocker && <p className="mt-1 text-xs text-warning">{blocker}</p>}
        </div>
      </div>
      <ErrorAlert message={error} onDismiss={() => setError(null)} />
      {dialog && (
        <StepUpModal
          title={dialog.title}
          action={dialog.action}
          requireStrongFactor
          details={dialog.details}
          onConfirmed={save}
          onClose={() => setPending(null)}
        />
      )}
    </div>
  );
}
