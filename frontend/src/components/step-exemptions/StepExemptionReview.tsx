// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Approving or rejecting a scan-step exemption — shared by the pipeline page's
 * exemptions panel and the Compliance approver queue.
 *
 * The review route wants `compliance:write`, an MFA (aal2) session and a fresh
 * step-up. A single-factor session is told up front (the buttons explain why
 * they are unavailable, with the way to set a factor up) instead of spending a
 * step-up on a request the server refuses with MFA_REQUIRED. The step-up dialog
 * IS the confirmation (the one-dialog rule, see `StepUpModal`), with the
 * optional rejection reason inside it.
 */

import { useId, useState } from 'react';
import Link from 'next/link';
import { Check, X } from 'lucide-react';
import { StepUpModal } from '@/components/admin/StepUpModal';
import { Button } from '@/components/ui/Button';
import { Callout } from '@/components/ui/Callout';
import { FormField } from '@/components/ui/FormField';
import { Textarea } from '@/components/ui/Textarea';
import { useSessionAssurance } from '@/hooks/useSessionAssurance';
import api from '@/lib/api';
import { StepUpRequiredError } from '@/lib/api/errors';
import { SECURITY_HREF } from '@/lib/security-links';
import { stepExemptionErrorText } from '@/lib/step-exemptions';
import { formatDate } from '@/lib/format';
import { STEP_EXEMPTION_REASON_MAX, type StepExemptionView } from '@/types/step-exemptions';

export type ReviewDecision = 'approved' | 'rejected';

/** The reason Approve / Reject are unavailable, or null when the viewer may review. */
export function useReviewBlock(canReview: boolean): { reason: string | null; needsMfa: boolean } {
  const aal = useSessionAssurance(null);
  if (!canReview) return { reason: 'Requires compliance:write', needsMfa: false };
  if (aal === 1) return { reason: 'Approving needs a two-factor sign-in', needsMfa: true };
  return { reason: null, needsMfa: false };
}

/** Said once above the rows when the session is single-factor. */
export function ReviewNeedsMfa() {
  return (
    <Callout variant="warning" title="Approving needs MFA.">
      <span data-testid="step-exemption-needs-mfa">
        Approving or rejecting an exemption runs behind a two-factor sign-in. Add a passkey or an authenticator app, then sign in again with it —{' '}
        <Link href={SECURITY_HREF} className="action-link">set it up</Link>.
      </span>
    </Callout>
  );
}

/** Approve / Reject for one pending request. */
export function ReviewButtons({ exemption, blockedReason, onReview }: {
  exemption: Pick<StepExemptionView, 'id' | 'stepKey'>;
  blockedReason: string | null;
  onReview: (decision: ReviewDecision) => void;
}) {
  return (
    <>
      <Button size="sm" variant="primary" disabledReason={blockedReason} onClick={() => onReview('approved')} data-testid={`approve-${exemption.id}`}>
        <Check className="mr-1 h-3.5 w-3.5" aria-hidden="true" />Approve
      </Button>
      <Button size="sm" variant="secondary" disabledReason={blockedReason} onClick={() => onReview('rejected')} data-testid={`reject-${exemption.id}`}>
        <X className="mr-1 h-3.5 w-3.5" aria-hidden="true" />Reject
      </Button>
    </>
  );
}

/**
 * The step-up dialog for one decision. `onDone` runs after the server accepted
 * it; `onError` gets the refusal in words (never for an MFA refusal, which the
 * dashboard shell explains in its own dialog).
 */
export function StepExemptionReviewDialog({ exemption, decision, pipelineLabel, onClose, onDone, onError }: {
  exemption: StepExemptionView;
  decision: ReviewDecision;
  /** The pipeline's name, where the surface lists several pipelines. */
  pipelineLabel?: string;
  onClose: () => void;
  onDone: (decision: ReviewDecision) => void | Promise<void>;
  onError: (message: string) => void;
}) {
  const [rejectionReason, setRejectionReason] = useState('');
  const fieldId = useId();
  const approving = decision === 'approved';
  const where = pipelineLabel ? ` on ${pipelineLabel}` : '';

  const submit = async (token: string) => {
    const body = approving
      ? { decision }
      : { decision, ...(rejectionReason.trim() ? { rejectionReason: rejectionReason.trim() } : {}) };
    try {
      try {
        await api.reviewPipelineStepExemption(exemption.pipelineId, exemption.id, body, token);
      } catch (err) {
        // A token refused as stale: the shell re-prompts and replays the same
        // request; it completes (or fails) through that replay.
        if (err instanceof StepUpRequiredError && err.resume) await err.resume;
        else throw err;
      }
      await onDone(decision);
    } catch (err) {
      const text = stepExemptionErrorText(err, approving ? 'Could not approve the exemption' : 'Could not reject the exemption');
      if (text) onError(text);
    }
  };

  return (
    <StepUpModal
      title={approving ? `Approve the exemption for ${exemption.stepKey}?` : `Reject the exemption for ${exemption.stepKey}?`}
      action={approving ? `Approve the scan-step exemption for ${exemption.stepKey}${where}` : `Reject the scan-step exemption for ${exemption.stepKey}${where}`}
      details={(
        <div className="space-y-2 text-sm">
          {approving ? (
            <p>
              Until {formatDate(exemption.expiresAt)}, a failing <span className="font-mono">{exemption.plugin}@{exemption.pluginVersion}</span> scan
              in this step no longer stops the pipeline. The scan still runs and reports its findings.
            </p>
          ) : (
            <p>The step keeps stopping the pipeline when its scan fails. The requester sees your reason.</p>
          )}
          <p className="text-fg-muted">Reason given: “{exemption.reason}”</p>
          {!approving && (
            <FormField label="Reason for rejecting (optional)" id={fieldId}>
              <Textarea id={fieldId} rows={3} maxLength={STEP_EXEMPTION_REASON_MAX} value={rejectionReason} onChange={(e) => setRejectionReason(e.target.value)} />
            </FormField>
          )}
        </div>
      )}
      onConfirmed={submit}
      onClose={onClose}
    />
  );
}
