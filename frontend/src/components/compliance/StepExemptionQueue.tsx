'use client';

// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Compliance → Scan-step exemptions: the approver queue for the break-glass on
 * a failing security step, org-wide (`GET /pipelines/step-exemptions`).
 *
 *  - Pending: every request waiting for a decision, with Approve / Reject
 *    (`compliance:write`, an MFA session and a step-up — the same dialog as the
 *    pipeline page). The requester can't approve their own; the server says so
 *    (STEP_EXEMPTION_SELF_APPROVE) except for the sole member of a single-seat
 *    account.
 *  - Active: what is exempted right now and until when.
 *
 * Each row links to its pipeline's Plugin security tab, where a request is
 * made, withdrawn or revoked (`pipelines:write`).
 */

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Badge } from '@/components/ui/Badge';
import { TextEmptyState } from '@/components/ui/EmptyState';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { LoadingSpinner } from '@/components/ui/Loading';
import { RelativeTime } from '@/components/ui/RelativeTime';
import { RetryError } from '@/components/ui/RetryError';
import { useToast } from '@/components/ui/Toast';
import {
  ReviewButtons, ReviewNeedsMfa, StepExemptionReviewDialog, useReviewBlock, type ReviewDecision,
} from '@/components/step-exemptions/StepExemptionReview';
import { useFetch } from '@/hooks/useFetch';
import { useQuery } from '@/hooks/useQuery';
import api from '@/lib/api';
import { queries } from '@/lib/api-cache';
import { formatError } from '@/lib/constants';
import { formatDate } from '@/lib/format';
import type { OrgStepExemptionView } from '@/types/step-exemptions';

type View = 'pending' | 'active';

const VIEWS: ReadonlyArray<{ id: View; label: string }> = [
  { id: 'pending', label: 'Pending' },
  { id: 'active', label: 'Active' },
];

interface StepExemptionQueueProps {
  /** `compliance:write`: Approve / Reject. */
  canReview?: boolean;
  currentUserId?: string;
  organizationId?: string;
}

const pipelineLabel = (e: OrgStepExemptionView) => e.pipelineName || e.project || e.pipelineId;

export default function StepExemptionQueue({ canReview = false, currentUserId, organizationId }: StepExemptionQueueProps) {
  const toast = useToast();
  const [view, setView] = useState<View>('pending');
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState<{ exemption: OrgStepExemptionView; decision: ReviewDecision } | null>(null);
  const block = useReviewBlock(canReview);

  const read = useFetch<OrgStepExemptionView[]>(async (signal) => {
    const res = await api.listOrgStepExemptions({ status: view }, { signal });
    // A refused read is an error, not "nothing to approve".
    if (!res.success || !res.data) throw new Error(res.message || 'Failed to load scan-step exemptions');
    return res.data.exemptions ?? [];
  }, [view]);
  const rows = read.data ?? [];

  // Names for the requester / approver ids; falls back to the id.
  const roster = useQuery(organizationId ? queries.allOrgMembers(organizationId) : null);
  const names = useMemo(() => Object.fromEntries((roster.data ?? []).map((m) => [m.id, m.username])), [roster.data]);
  const who = (id: string | null) => (!id ? '—' : id === currentUserId ? 'you' : (names[id] ?? id));

  return (
    <div className="space-y-4" data-testid="step-exemption-queue">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-fg-muted">
          A security scan step always stops its pipeline when it fails. An exemption lets one step of one pipeline run without
          stopping it for up to 14 days; it needs a second person&apos;s approval. Requests are made on the pipeline&apos;s Plugin security tab.
        </p>
        <div className="flex gap-1" role="group" aria-label="Show">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              aria-pressed={view === v.id}
              onClick={() => { setError(null); setView(v.id); }}
              className={`rounded-full px-2.5 py-1 text-xs font-medium ${view === v.id ? 'bg-info-bg text-info' : 'text-fg-muted hover:bg-surface-muted'}`}
            >
              {v.label}
            </button>
          ))}
        </div>
      </div>

      <ErrorAlert message={error} onDismiss={() => setError(null)} />
      {view === 'pending' && rows.length > 0 && block.needsMfa && <ReviewNeedsMfa />}
      {read.loading && !read.data && <div className="flex justify-center py-8"><LoadingSpinner /></div>}
      {read.error && <RetryError message={formatError(read.error, 'Failed to load scan-step exemptions')} onRetry={read.refetch} />}
      {read.data && rows.length === 0 && (
        <TextEmptyState>{view === 'pending' ? 'No scan-step exemption requests are waiting for a decision.' : 'No scan steps are exempted right now.'}</TextEmptyState>
      )}

      {rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" aria-label={view === 'pending' ? 'Pending scan-step exemptions' : 'Active scan-step exemptions'}>
            <thead>
              <tr className="border-b border-default text-left text-xs uppercase tracking-wide text-fg-subtle">
                <th scope="col" className="py-2 pr-3 font-medium">Pipeline</th>
                <th scope="col" className="py-2 pr-3 font-medium">Step</th>
                <th scope="col" className="py-2 pr-3 font-medium">Reason</th>
                <th scope="col" className="py-2 pr-3 font-medium">Requested</th>
                <th scope="col" className="py-2 pr-3 font-medium">{view === 'pending' ? 'Would run until' : 'Exempt until'}</th>
                {view === 'pending' ? <th scope="col" className="py-2 font-medium"><span className="sr-only">Actions</span></th> : <th scope="col" className="py-2 font-medium">Approved</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id} className="border-b border-default align-top last:border-0" data-testid={`queue-exemption-${e.id}`}>
                  <td className="py-2 pr-3">
                    <Link href={`/dashboard/pipelines/${encodeURIComponent(e.pipelineId)}?tab=security`} className="action-link">{pipelineLabel(e)}</Link>
                  </td>
                  <td className="py-2 pr-3">
                    <span className="block font-mono text-xs text-fg">{e.stepKey}</span>
                    <span className="block font-mono text-2xs text-fg-muted">{e.plugin}@{e.pluginVersion}</span>
                  </td>
                  <td className="py-2 pr-3 min-w-[14rem] text-xs text-fg-muted">“{e.reason}”</td>
                  <td className="py-2 pr-3 text-xs text-fg-muted">{who(e.requestedBy)}, <RelativeTime value={e.requestedAt} /></td>
                  <td className="py-2 pr-3 text-xs">
                    {view === 'active' ? <Badge color="yellow">Exempt until {formatDate(e.expiresAt)}</Badge> : formatDate(e.expiresAt)}
                  </td>
                  {view === 'pending' ? (
                    <td className="py-2">
                      <div className="flex flex-wrap gap-2">
                        {canReview
                          ? <ReviewButtons exemption={e} blockedReason={block.reason} onReview={(decision) => { setError(null); setReview({ exemption: e, decision }); }} />
                          : <span className="text-xs text-fg-subtle">Requires compliance:write to decide</span>}
                      </div>
                    </td>
                  ) : (
                    <td className="py-2 text-xs text-fg-muted">
                      {who(e.decidedBy)}
                      {e.approval === 'sole_member' && <span className="block"><Badge color="purple">Self-approved (sole member)</Badge></span>}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {review && (
        <StepExemptionReviewDialog
          exemption={review.exemption}
          decision={review.decision}
          pipelineLabel={pipelineLabel(review.exemption)}
          onClose={() => setReview(null)}
          onDone={async (decision) => {
            toast.success(decision === 'approved'
              ? `Exemption for ${review.exemption.stepKey} on ${pipelineLabel(review.exemption)} approved`
              : 'Exemption request rejected');
            await read.refetch();
          }}
          onError={(message) => { setError(message); void read.refetch(); }}
        />
      )}
    </div>
  );
}
