// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A pipeline's scan-step exemptions (the break-glass for a failing security
 * step), on its Plugin security tab: what is exempted now, what is waiting for
 * approval, and the history.
 *
 *  - Request exemption (`pipelines:write`): one security step, a reason and
 *    1–14 days. The step picker offers the pipeline's security-category steps
 *    (each step's plugin is looked up for its category); a step whose category
 *    could not be read is offered separately, and the server has the last word.
 *  - Withdraw (own pending request) / Revoke (`pipelines:write`).
 *  - Approve / Reject a pending request (`compliance:write`, an MFA session and
 *    a step-up) — the same dialog the Compliance queue uses.
 *
 * A revoke takes effect at the next synth or run; an exempted step's build
 * refuses to pass once the expiry has passed, even in a retried execution.
 */

import { useId, useMemo, useState, type ReactNode } from 'react';
import { ShieldOff } from 'lucide-react';
import { SectionCard } from '@/components/ui/SectionCard';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Callout } from '@/components/ui/Callout';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { FormField } from '@/components/ui/FormField';
import { Input } from '@/components/ui/Input';
import { LoadingSpinner } from '@/components/ui/Loading';
import { Modal } from '@/components/ui/Modal';
import { ModalFooter } from '@/components/ui/ModalFooter';
import { RelativeTime } from '@/components/ui/RelativeTime';
import { RetryError } from '@/components/ui/RetryError';
import { Select } from '@/components/ui/Select';
import { Textarea } from '@/components/ui/Textarea';
import { useToast } from '@/components/ui/Toast';
import {
  ReviewButtons, ReviewNeedsMfa, StepExemptionReviewDialog, useReviewBlock, type ReviewDecision,
} from '@/components/step-exemptions/StepExemptionReview';
import { useFetch } from '@/hooks/useFetch';
import { useMutation } from '@/hooks/useMutation';
import { useIsDirty } from '@/hooks/useIsDirty';
import { StepExemptionBadge, type PipelineStepExemptionsRead } from './step-exemption-read';
import api from '@/lib/api';
import { isFailOnlyCategory } from '@pipeline-builder/api-core/plugin-catalog';
import type { PipelineSecurityStep } from '@/lib/api/pipeline-security-types';
import { formatError } from '@/lib/constants';
import { formatDate } from '@/lib/format';
import {
  splitPluginRef, stepExemptionBadge, stepExemptionErrorText, stepExemptionFormProblem,
} from '@/lib/step-exemptions';
import {
  STEP_EXEMPTION_MAX_DAYS, STEP_EXEMPTION_REASON_MAX, STEP_EXEMPTION_REASON_MIN, type StepExemptionView,
} from '@/types/step-exemptions';

const WRITE_LOCK = 'Requires pipelines:write';

// -- the step picker ------------------------------------------------------------

interface StepOption { stepKey: string; plugin: string; version: string | null }
interface StepOptions { security: StepOption[]; unknown: StepOption[] }

/** `plugin@version` — one category lookup per distinct ref. */
const refOf = (o: Pick<StepOption, 'plugin' | 'version'>) => `${o.plugin}@${o.version ?? ''}`;

/**
 * The pipeline's steps split by their plugin's category: `security` (the only
 * ones the server accepts) and `unknown` (the lookup failed — offered, and the
 * server decides). Steps of any other category are left out.
 */
function useStepOptions(steps: PipelineSecurityStep[]) {
  const candidates = useMemo(
    () => steps
      .filter((s) => s.stepKey !== 'synth' && !!s.plugin)
      .map((s) => ({ stepKey: s.stepKey, plugin: s.plugin as string, version: s.version ?? s.declaredVersion })),
    [steps],
  );
  const signature = candidates.map((c) => `${c.stepKey}=${refOf(c)}`).join('|');
  return useFetch<StepOptions>(async (signal) => {
    // One lookup per distinct plugin version, as the server resolves the step.
    const refs = new Map(candidates.map((c) => [refOf(c), c]));
    const categories = new Map<string, string | null>();
    await Promise.all([...refs].map(async ([ref, { plugin, version }]) => {
      try {
        const res = await api.lookupPlugin({ ...splitPluginRef(plugin), ...(version ? { version } : {}) }, { signal });
        const category = res.data?.plugin?.category;
        categories.set(ref, typeof category === 'string' ? category : null);
      } catch {
        categories.set(ref, null);
      }
    }));
    const out: StepOptions = { security: [], unknown: [] };
    for (const c of candidates) {
      const category = categories.get(refOf(c)) ?? null;
      if (category === null) out.unknown.push(c);
      else if (isFailOnlyCategory(category)) out.security.push(c);
    }
    return out;
  }, [signature]);
}

/** `stage/step — plugin@version` */
const optionLabel = (o: StepOption) => `${o.stepKey} — ${o.plugin}${o.version ? `@${o.version}` : ''}`;

function RequestStepExemptionModal({ pipelineId, steps, onClose, onRequested }: {
  pipelineId: string;
  /** The steps the Plugin security read knows; empty → a free-text step label. */
  steps: PipelineSecurityStep[];
  onClose: () => void;
  onRequested: (exemption: StepExemptionView) => void;
}) {
  const stepId = useId();
  const reasonId = useId();
  const daysId = useId();
  const freeText = steps.filter((s) => s.stepKey !== 'synth' && !!s.plugin).length === 0;
  const options = useStepOptions(steps);
  const [form, setForm] = useState({ stepKey: '', reason: '', days: '7' });
  const dirty = useIsDirty(form);
  const send = useMutation({
    fn: async (body: { stepKey: string; reason: string; days: number }) => {
      const res = await api.requestPipelineStepExemption(pipelineId, body);
      if (!res.success || !res.data) throw new Error(res.message || 'Could not request the exemption');
      return res.data.exemption;
    },
    formatError: (err) => stepExemptionErrorText(err, 'Could not request the exemption') ?? '',
    onSuccess: (exemption) => onRequested(exemption),
  });
  const { pending, error } = send;

  const choices = options.data;
  const noSecuritySteps = !freeText && !!choices && choices.security.length === 0 && choices.unknown.length === 0;
  const problem = stepExemptionFormProblem(form);

  const submit = async () => {
    if (problem || pending) return;
    await send.run({ stepKey: form.stepKey.trim(), reason: form.reason.trim(), days: Number(form.days) });
  };

  const reasonLength = form.reason.trim().length;
  return (
    <Modal
      title="Request a scan-step exemption"
      onClose={onClose}
      dirty={dirty}
      busy={pending}
      maxWidth="max-w-lg"
      footer={(requestClose) => (
        <ModalFooter
          onCancel={requestClose}
          onConfirm={() => { void submit(); }}
          confirmLabel="Request exemption"
          loading={pending}
          confirmDisabled={!!problem || noSecuritySteps}
        />
      )}
    >
      <div className="space-y-3 text-sm">
        <p className="text-fg-muted">
          While the exemption is approved and unexpired, a failing scan in this step no longer stops the pipeline. The scan still runs
          and reports its findings. Someone else with compliance approval rights must approve it.
        </p>
        {freeText ? (
          <FormField
            label="Step"
            id={stepId}
            required
            hint="The step's label, <stage>/<step> (its alias, or [publisher/]plugin name). It must be a security scan step of this pipeline."
          >
            <Input id={stepId} value={form.stepKey} placeholder="build/trivy-scan" onChange={(e) => setForm({ ...form, stepKey: e.target.value })} />
          </FormField>
        ) : options.loading && !choices ? (
          <LoadingSpinner size="sm" label="Finding the security steps" />
        ) : noSecuritySteps ? (
          <Callout variant="info">
            <span data-testid="no-security-steps">This pipeline has no security scan steps, so there is nothing to exempt.</span>
          </Callout>
        ) : (
          <FormField label="Step" id={stepId} required hint="Only a security scan step can be exempted.">
            <Select id={stepId} value={form.stepKey} onChange={(e) => setForm({ ...form, stepKey: e.target.value })}>
              <option value="">Choose a security step…</option>
              {(choices?.security ?? []).map((o) => <option key={o.stepKey} value={o.stepKey}>{optionLabel(o)}</option>)}
              {(choices?.unknown.length ?? 0) > 0 && (
                <optgroup label="Category not known (the server checks)">
                  {choices?.unknown.map((o) => <option key={o.stepKey} value={o.stepKey}>{optionLabel(o)}</option>)}
                </optgroup>
              )}
            </Select>
          </FormField>
        )}
        <FormField
          label="Reason"
          id={reasonId}
          required
          hint={`${reasonLength}/${STEP_EXEMPTION_REASON_MAX} characters, at least ${STEP_EXEMPTION_REASON_MIN}. Say what the finding is and why it can't wait for a fix.`}
        >
          <Textarea id={reasonId} rows={4} maxLength={STEP_EXEMPTION_REASON_MAX} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
        </FormField>
        <FormField label="Days" id={daysId} required hint={`1 to ${STEP_EXEMPTION_MAX_DAYS} days from now.`}>
          <Input id={daysId} type="number" min={1} max={STEP_EXEMPTION_MAX_DAYS} step={1} value={form.days} onChange={(e) => setForm({ ...form, days: e.target.value })} className="w-28" />
        </FormField>
        {problem && (form.stepKey || form.reason) && <p className="text-xs text-fg-muted" data-testid="step-exemption-form-problem">{problem}</p>}
        <ErrorAlert message={error || null} onDismiss={send.reset} />
      </div>
    </Modal>
  );
}

// -- the rows --------------------------------------------------------------------

function ExemptionRow({ exemption: e, who, actions }: {
  exemption: StepExemptionView;
  who: (userId: string | null) => string;
  actions?: ReactNode;
}) {
  const badge = stepExemptionBadge(e);
  return (
    <li className="space-y-1 rounded-lg border border-default p-3" data-testid={`step-exemption-${e.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-sm text-fg">{e.stepKey}</span>
        <span className="font-mono text-xs text-fg-muted">{e.plugin}@{e.pluginVersion}</span>
        <Badge color={badge.color}>{badge.label}</Badge>
        {e.active && <StepExemptionBadge exemption={e} />}
        {e.approval === 'sole_member' && <Badge color="purple">Self-approved (sole member)</Badge>}
      </div>
      <p className="text-xs text-fg-muted">“{e.reason}”</p>
      <p className="text-xs text-fg-subtle">
        Requested by {who(e.requestedBy)} <RelativeTime value={e.requestedAt} />
        {e.status === 'pending' && <> · would run until {formatDate(e.expiresAt)}</>}
        {e.decidedBy && e.decidedAt && <> · {e.status === 'rejected' ? 'rejected' : 'approved'} by {who(e.decidedBy)} <RelativeTime value={e.decidedAt} /></>}
        {e.revokedAt && <> · {e.decidedBy ? 'revoked' : 'withdrawn'} by {who(e.revokedBy)} <RelativeTime value={e.revokedAt} /></>}
        {e.status === 'expired' && <> · expired {formatDate(e.expiresAt)}</>}
      </p>
      {e.rejectionReason && <p className="text-xs text-danger-strong">Rejected: “{e.rejectionReason}”</p>}
      {actions && <div className="flex flex-wrap gap-2 pt-1">{actions}</div>}
    </li>
  );
}

// -- the panel -------------------------------------------------------------------

export function StepExemptionsPanel({
  pipelineId, read, steps, canWrite, canReview, currentUserId, memberNames = {}, onChanged,
}: {
  pipelineId: string;
  read: PipelineStepExemptionsRead;
  /** The steps from the Plugin security read, for the request's step picker (null while loading). */
  steps: PipelineSecurityStep[] | null;
  /** `pipelines:write` on this pipeline (canWritePipeline): request, withdraw, revoke. */
  canWrite: boolean;
  /** `compliance:write`: approve / reject. */
  canReview: boolean;
  currentUserId?: string;
  memberNames?: Record<string, string>;
  onChanged?: () => void;
}) {
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [review, setReview] = useState<{ exemption: StepExemptionView; decision: ReviewDecision } | null>(null);
  const [revoke, setRevoke] = useState<StepExemptionView | null>(null);
  const block = useReviewBlock(canReview);

  const all = read.data ?? [];
  const active = all.filter((e) => e.active);
  const pending = all.filter((e) => e.status === 'pending');
  const history = all.filter((e) => !e.active && e.status !== 'pending');

  const who = (id: string | null) => (!id ? 'someone' : id === currentUserId ? 'you' : (memberNames[id] ?? id));
  const changed = async () => { await read.refetch(); onChanged?.(); };

  const revokeM = useMutation({
    fn: async (e: StepExemptionView) => {
      await api.revokePipelineStepExemption(pipelineId, e.id);
    },
    onSuccess: (_r, e) => {
      toast.success(e.status === 'pending' ? 'Exemption request withdrawn' : `Exemption for ${e.stepKey} revoked`);
    },
    onError: (err, _message, e) => {
      setError(stepExemptionErrorText(err, e.status === 'pending' ? 'Could not withdraw the request' : 'Could not revoke the exemption'));
    },
  });
  const confirmRevoke = async () => {
    if (!revoke) return;
    setError(null);
    await revokeM.run(revoke);
    setRevoke(null);
    await changed();
  };

  const revokeButton = (e: StepExemptionView) => {
    const own = e.status === 'pending' && e.requestedBy === currentUserId;
    const label = e.status === 'pending' ? (own ? 'Withdraw' : 'Cancel request') : 'Revoke';
    return (
      <Button size="sm" variant="secondary" disabledReason={canWrite ? null : WRITE_LOCK} onClick={() => setRevoke(e)} data-testid={`revoke-${e.id}`}>
        {label}
      </Button>
    );
  };

  return (
    <SectionCard
      title="Scan-step exemptions"
      icon={ShieldOff}
      description="A security scan step always stops the pipeline when it fails. To ship past a finding, exempt one step for up to 14 days, with a reason and a second person's approval."
      actions={(
        <Button size="sm" disabledReason={canWrite ? null : WRITE_LOCK} onClick={() => { setError(null); setRequesting(true); }}>
          Request exemption
        </Button>
      )}
    >
      <div className="space-y-4" data-testid="step-exemptions-panel">
        {read.loading && !read.data && <LoadingSpinner />}
        {read.error && <RetryError message={formatError(read.error, 'Failed to load scan-step exemptions')} onRetry={read.refetch} />}
        <ErrorAlert message={error} onDismiss={() => setError(null)} />
        {pending.length > 0 && block.needsMfa && <ReviewNeedsMfa />}

        {read.data && all.length === 0 && (
          <p className="text-sm text-fg-muted">No exemptions. Every security scan step stops the pipeline when it fails.</p>
        )}

        {active.length > 0 && (
          <section aria-label="Active exemptions" className="space-y-2">
            <h4 className="text-sm font-medium text-fg">Active</h4>
            <ul className="space-y-2">
              {active.map((e) => <ExemptionRow key={e.id} exemption={e} who={who} actions={revokeButton(e)} />)}
            </ul>
          </section>
        )}

        {pending.length > 0 && (
          <section aria-label="Pending exemption requests" className="space-y-2">
            <h4 className="text-sm font-medium text-fg">Waiting for approval</h4>
            <ul className="space-y-2">
              {pending.map((e) => (
                <ExemptionRow
                  key={e.id}
                  exemption={e}
                  who={who}
                  actions={(
                    <>
                      {canReview && <ReviewButtons exemption={e} blockedReason={block.reason} onReview={(decision) => { setError(null); setReview({ exemption: e, decision }); }} />}
                      {revokeButton(e)}
                    </>
                  )}
                />
              ))}
            </ul>
          </section>
        )}

        {history.length > 0 && (
          <details className="space-y-2" data-testid="step-exemption-history">
            <summary className="cursor-pointer text-sm font-medium text-fg">History ({history.length})</summary>
            <ul className="mt-2 space-y-2">
              {history.map((e) => <ExemptionRow key={e.id} exemption={e} who={who} />)}
            </ul>
          </details>
        )}
      </div>

      {requesting && (
        <RequestStepExemptionModal
          pipelineId={pipelineId}
          steps={steps ?? []}
          onClose={() => setRequesting(false)}
          onRequested={(e) => {
            setRequesting(false);
            toast.success(`Exemption requested for ${e.stepKey}. It applies once someone else approves it.`);
            void changed();
          }}
        />
      )}

      {review && (
        <StepExemptionReviewDialog
          exemption={review.exemption}
          decision={review.decision}
          onClose={() => setReview(null)}
          onDone={async (decision) => {
            toast.success(decision === 'approved' ? `Exemption for ${review.exemption.stepKey} approved` : 'Exemption request rejected');
            await changed();
          }}
          onError={(message) => { setError(message); void changed(); }}
        />
      )}

      {revoke && (
        <ConfirmDialog
          title={revoke.status === 'pending' ? 'Withdraw this exemption request?' : `Revoke the exemption for ${revoke.stepKey}?`}
          confirmLabel={revoke.status === 'pending' ? 'Withdraw request' : 'Revoke exemption'}
          tone="danger"
          loading={revokeM.pending}
          onConfirm={() => { void confirmRevoke(); }}
          onCancel={() => setRevoke(null)}
        >
          <p className="text-sm text-fg-muted">
            {revoke.status === 'pending'
              ? 'The request is withdrawn and nothing is exempted. A new request can be made afterwards.'
              : `From the next synth or run, a failing ${revoke.plugin} scan in ${revoke.stepKey} stops the pipeline again.`}
          </p>
        </ConfirmDialog>
      )}
    </SectionCard>
  );
}
