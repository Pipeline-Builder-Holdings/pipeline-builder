// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useId, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ChevronDown, ChevronRight, History, Lock, Wrench } from 'lucide-react';
import { SectionCard } from '@/components/ui/SectionCard';
import { Badge, SpecBadge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Callout } from '@/components/ui/Callout';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { FormField } from '@/components/ui/FormField';
import { Input } from '@/components/ui/Input';
import { InlineLoading } from '@/components/ui/Loading';
import { RelativeTime } from '@/components/ui/RelativeTime';
import { RetryError } from '@/components/ui/RetryError';
import { StepUpModal } from '@/components/admin/StepUpModal';
import { useToast } from '@/components/ui/Toast';
import { useAuth } from '@/hooks/useAuth';
import { useFetch } from '@/hooks/useFetch';
import { useMutation } from '@/hooks/useMutation';
import { useOrgHierarchy } from '@/hooks/useOrgHierarchy';
import api from '@/lib/api';
import { formatError } from '@/lib/constants';
import { isNavPageVisibleTo } from '@/lib/nav';
import { toolchainReleaseList, type ToolchainReleaseRow } from '@/lib/toolchain-release-list';
import {
  RELEASE_STATUS, RESOLVED_VIA_LABEL, isReleaseSelectable, releaseWarnings,
  scanSummaryText, toolchainErrorMessage, toolchainVersionsText, warningMessages,
} from '@/lib/toolchain';
import type {
  ToolchainEligibleView, ToolchainOrgDefaultHistoryEntry, ToolchainOrgDefaultView,
} from '@/types/toolchain';
import { useResetOnChange } from '@/hooks/useResetOnChange';

/** `''` = no org default of its own (follow the platform default, or inherit the root org's). */
const FOLLOW = '';

/** The system org's Toolchain console, where releases are managed (and deleted, in Cleanup). */
const TOOLCHAIN_CONSOLE = '/dashboard/toolchain';

/** How many older releases the expanded list shows at a time ("Show N more" adds as many again). */
const OLDER_PAGE = 20;

/** Release notes longer than this (or than a few lines) sit behind a disclosure. */
const LONG_NOTES_CHARS = 240;
const LONG_NOTES_LINES = 4;
const isLongNotes = (notes: string) => notes.length > LONG_NOTES_CHARS || notes.split('\n').length > LONG_NOTES_LINES;

interface Loaded {
  view: ToolchainOrgDefaultView;
  eligible: ToolchainEligibleView;
  history: ToolchainOrgDefaultHistoryEntry[];
}

/** A write waiting on the step-up confirmation. `releaseVersion: null` deletes the org default. */
interface PendingWrite {
  releaseVersion: string | null;
  reason?: string;
  /** What the confirmation calls it. */
  action: string;
  /** What the toast says once it is stored. */
  done: string;
}

/**
 * The blast radius of moving the org's unpinned pipelines to `target`, in the
 * console's words. Pinned pipelines never move with the org default.
 */
export function blastRadiusText(view: ToolchainOrgDefaultView, target: string | null): string {
  const { pipelines, pinned } = view.counts;
  const unpinned = Math.max(0, pipelines - pinned);
  if (target !== null && target === view.effective.releaseVersion) {
    return `Your pipelines stay on ${target}; nothing moves.`;
  }
  const moving = `${unpinned} of your ${pipelines} pipeline${pipelines === 1 ? '' : 's'} will move on their next run`;
  return pinned > 0 ? `${moving}; ${pinned} pinned pipeline${pinned === 1 ? '' : 's'} won't.` : `${moving}.`;
}

/** The release an unpinned pipeline would get with no org default of its own. */
function followTarget(view: ToolchainOrgDefaultView): string | null {
  // A team that inherits: the effective release IS the root's (while this team has none of its own).
  if (view.inheritedFrom && !view.orgDefault) return view.effective.releaseVersion;
  if (view.canary.member && view.canary.releaseVersion) return view.canary.releaseVersion;
  return view.platformDefault;
}

/**
 * Settings → Organization → "Pipeline toolchain".
 *
 * Which managed toolchain release (the build image and the `cdk-synth` step,
 * one release) this organization's unpinned pipelines run. "Follow platform
 * default" tracks the system org's promotions; choosing a release holds the
 * org there, ahead of any canary. A team gets the same card and, without a
 * default of its own, inherits its root organization's.
 *
 * Visible with `pipelines:read` and read-only there ("locks, not hides");
 * `canEdit` (`toolchain:manage`) adds the controls, which `readOnly` (a
 * read-only session) disables. Every write re-verifies (step-up).
 */
export function PipelineToolchainSettings({ canEdit, readOnly }: { canEdit: boolean; readOnly: boolean }) {
  const uid = useId();
  const toast = useToast();
  // A team's "no default of its own" inherits its root org's. The server names
  // the root only while it applies (`inheritedFrom`, an org id); the session's
  // org list puts a name on it and says we are a team even when the team has its own.
  const { isChildOrg, parentOrgId, parentOrgName } = useOrgHierarchy();
  const [draft, setDraft] = useState<string>(FOLLOW);
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState<PendingWrite | null>(null);
  const [showOlder, setShowOlder] = useState(false);
  // The selection the list sorts by is frozen while the older releases are open,
  // so a release chosen there stays put instead of jumping up under the pointer.
  const [listedSelection, setListedSelection] = useState<string>(FOLLOW);
  const [olderLimit, setOlderLimit] = useState(OLDER_PAGE);
  // The toolchain is the ACTIVE org's (the token's), and the settings page
  // stays mounted across an org switch: re-read it then, and drop the previous
  // org's held write and messages at once.
  const { user } = useAuth();
  const orgId = user?.organizationId;
  // Releases are platform-wide; managing them is the Toolchain console's, shown where the nav shows it.
  const canManageReleases = isNavPageVisibleTo(TOOLCHAIN_CONSOLE, user ?? null);
  useResetOnChange(orgId, () => {
    setDraft(FOLLOW);
    setReason('');
    setPending(null);
    setShowOlder(false);
    setListedSelection(FOLLOW);
    setOlderLimit(OLDER_PAGE);
  });

  const read = useFetch(async (signal): Promise<Loaded | null> => {
    const [viewRes, eligibleRes, historyRes] = await Promise.all([
      api.getToolchainOrgDefault({ signal }),
      api.getToolchainEligible({ signal }),
      // History is supplementary: a failure leaves the list empty, the card usable.
      api.getToolchainOrgDefaultHistory({ signal }).catch(() => null),
    ]);
    if (!viewRes.data || !eligibleRes.data) return null;
    return { view: viewRes.data, eligible: eligibleRes.data, history: historyRes?.data?.history ?? [] };
  }, [orgId], {
    // Seed the selection in the same render as the data (re-seeded after each write's refetch).
    onSuccess: (v) => { if (v) setDraft(v.view.orgDefault?.releaseVersion ?? FOLLOW); },
  });
  const data = read.data;

  const landed = (write: PendingWrite, warnings: Parameters<typeof warningMessages>[0]) => {
    toast.success(write.done);
    for (const w of warningMessages(warnings)) toast.warning(w);
    setReason('');
    return read.refetch();
  };
  const writeM = useMutation({
    fn: async (write: PendingWrite, stepUpToken: string) => {
      if (write.releaseVersion === null) {
        await api.clearToolchainOrgDefault(stepUpToken);
        return undefined;
      }
      const res = await api.setToolchainOrgDefault(
        { releaseVersion: write.releaseVersion, ...(write.reason ? { reason: write.reason } : {}) },
        stepUpToken,
      );
      return res.data?.warnings;
    },
    scopeKey: orgId,
    formatError: (err) => toolchainErrorMessage(err, 'Could not change the organization default'),
    onSuccess: async (writeWarnings, write) => { await landed(write, writeWarnings); },
    // A token that raced its expiry is refused again and the global dialog
    // replays the write: the default moved all the same.
    onStepUpResumed: (replay, write) => {
      void landed(write, (replay as Awaited<ReturnType<typeof api.setToolchainOrgDefault>>).data?.warnings);
    },
  });
  const { error } = writeM;

  const editable = canEdit && !readOnly;

  if (read.error && !data) {
    return (
      <Card>
        <RetryError message={formatError(read.error, 'Could not load the pipeline toolchain')} onRetry={read.refetch} />
      </Card>
    );
  }
  if (!data) {
    return (
      <Card>
        <InlineLoading className="py-4 text-sm text-fg-muted" />
      </Card>
    );
  }

  const { view, eligible, history } = data;
  const releases = eligible.releases;
  const own = view.orgDefault?.releaseVersion ?? FOLLOW;
  const dirty = draft !== own;
  const followCurrent = followTarget(view);
  const isTeam = !!view.inheritedFrom || isChildOrg;
  const rootName = (view.inheritedFrom && view.inheritedFrom !== parentOrgId ? undefined : parentOrgName) ?? 'your root organization';
  const followLabel = isTeam
    ? `Inherit from ${rootName}${view.orgDefault ? '' : ` (currently ${followCurrent ?? 'none'})`}`
    : `Follow platform default (currently ${view.platformDefault ?? 'none'})`;
  const retiredInUse = eligible.retiredInUse;
  // A retired org default is warned about on its own card, so the callout leaves that out.
  const warnings = view.orgDefault
    ? releaseWarnings(view.orgDefault.releaseVersion, view.platformDefault, releases, retiredInUse, { retired: false })
    : [];
  // A team without its own default runs its root's: listed (and warned about when retired) as "Inherited default".
  const inheritedDefault = view.inheritedFrom && view.effective.resolvedVia === 'org-default' ? view.effective.releaseVersion : null;
  const pinnedCount = new Map(view.pinnedReleases.map((p) => [p.releaseVersion, p.pipelines]));
  const list = toolchainReleaseList({
    releases,
    retiredInUse,
    platformDefault: view.platformDefault,
    orgDefault: view.orgDefault?.releaseVersion ?? null,
    inheritedDefault,
    effective: view.effective.releaseVersion,
    pinned: view.pinnedReleases.map((p) => p.releaseVersion),
    selected: (showOlder ? listedSelection : draft) || null,
  });
  const olderId = `${uid}-older`;
  const toggleOlder = () => {
    if (!showOlder) setListedSelection(draft);
    else setOlderLimit(OLDER_PAGE);
    setShowOlder(!showOlder);
  };
  const olderShown = list.older.slice(0, olderLimit);
  const olderLeft = list.older.length - olderShown.length;

  // "Revert to previous": the newest history row that differs from what is set now.
  const ownOrNull = view.orgDefault?.releaseVersion ?? null;
  const previous = history.find((h) => h.releaseVersion !== ownOrNull);

  const run = async (write: PendingWrite, stepUpToken: string) => {
    try {
      await writeM.run(write, stepUpToken);
    } finally {
      setPending(null);
    }
  };

  const doneText = (releaseVersion: string | null) => {
    if (releaseVersion !== null) return `Organization default set to ${releaseVersion}`;
    return isTeam ? `Now inheriting from ${rootName}` : 'Now following the platform default';
  };

  const save = () => {
    const releaseVersion = draft === FOLLOW ? null : draft;
    setPending({
      releaseVersion,
      reason: reason.trim() || undefined,
      action: releaseVersion === null
        ? (isTeam ? `Inherit the toolchain from ${rootName}` : 'Follow the platform toolchain default')
        : `Set the organization toolchain default to ${releaseVersion}`,
      done: doneText(releaseVersion),
    });
  };

  const revert = () => {
    if (!previous) return;
    setPending({
      releaseVersion: previous.releaseVersion,
      reason: 'Revert to previous',
      action: previous.releaseVersion === null
        ? 'Revert to following the platform toolchain default'
        : `Revert the organization toolchain default to ${previous.releaseVersion}`,
      done: doneText(previous.releaseVersion),
    });
  };

  const pendingTarget = pending ? (pending.releaseVersion ?? followCurrent) : null;

  return (
    <Card>
      {error && <div className="mb-3"><ErrorAlert message={error} /></div>}
      <div className="space-y-5" data-testid="pipeline-toolchain">
        {/* Status: what runs, and why. */}
        <div className="space-y-1 text-sm" data-testid="toolchain-status">
          <p>
            Effective release: <strong className="font-mono">{view.effective.releaseVersion ?? 'none'}</strong>
            {' '}<span className="text-fg-muted">({RESOLVED_VIA_LABEL[view.effective.resolvedVia]}
              {view.effective.resolvedVia === 'org-default' && view.inheritedFrom && !view.orgDefault ? `, inherited from ${rootName}` : ''})</span>
          </p>
          {view.canary.member && (
            <p data-testid="toolchain-canary">
              <Badge color="purple">Canary</Badge>{' '}
              {view.canary.effective
                ? <>Your organization is in the canary for <span className="font-mono">{view.canary.releaseVersion}</span>.</>
                : <>Your organization is in the canary for <span className="font-mono">{view.canary.releaseVersion ?? 'a release'}</span>, which has no effect while your org default is set.</>}
            </p>
          )}
          <p className="text-fg-muted" data-testid="toolchain-counts">
            {view.counts.pipelines} pipeline{view.counts.pipelines === 1 ? '' : 's'} · {view.counts.pinned} pinned · {view.counts.behind} behind default
          </p>
        </div>

        {warnings.length > 0 && (
          <Callout variant="warning" title="Your organization default needs attention">
            <ul className="list-disc pl-5" data-testid="toolchain-warnings">
              {warnings.map((w) => <li key={w}>{w}</li>)}
            </ul>
          </Callout>
        )}

        {!canEdit && (
          <Callout variant="neutral" icon={Lock}>
            Changing the organization default needs the Manage pipeline toolchain permission (Owners and Admins hold it).
          </Callout>
        )}

        <fieldset disabled={!editable} className="space-y-2">
          <legend className="text-sm font-medium text-fg">Organization default</legend>
          <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-default p-3 has-[:checked]:border-accent">
            <input
              type="radio"
              name={`${uid}-release`}
              value={FOLLOW}
              className="mt-1"
              checked={draft === FOLLOW}
              onChange={() => setDraft(FOLLOW)}
            />
            <span className="text-sm font-medium">{followLabel}</span>
          </label>
          {list.shown.map((row) => (
            <ReleaseCard key={row.release.releaseVersion} row={row} name={`${uid}-release`} own={own} draft={draft}
              pinnedPipelines={pinnedCount.get(row.release.releaseVersion) ?? 0} onSelect={setDraft} />
          ))}
          {showOlder && list.older.length > 0 && (
            <div id={olderId} className="space-y-2" data-testid="toolchain-older-releases">
              {olderShown.map((row) => (
                <ReleaseCard key={row.release.releaseVersion} row={row} name={`${uid}-release`} own={own} draft={draft}
                  pinnedPipelines={0} onSelect={setDraft} />
              ))}
            </div>
          )}
        </fieldset>

        {/* Outside the fieldset: a disabled <fieldset> disables every button in it, and
            browsing older releases is for everyone who can read the card. */}
        {list.older.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <button
              type="button"
              className="action-link flex items-center gap-1"
              aria-expanded={showOlder}
              // Points only at a panel that is rendered.
              aria-controls={showOlder ? olderId : undefined}
              onClick={toggleOlder}
            >
              {showOlder ? <ChevronDown className="h-4 w-4" aria-hidden /> : <ChevronRight className="h-4 w-4" aria-hidden />}
              {showOlder ? 'Hide older releases' : `Show ${list.older.length} older release${list.older.length === 1 ? '' : 's'}`}
            </button>
            {showOlder && olderLeft > 0 && (
              <button type="button" className="action-link" aria-controls={olderId} onClick={() => setOlderLimit((n) => n + OLDER_PAGE)}>
                Show {Math.min(olderLeft, OLDER_PAGE)} more
              </button>
            )}
          </div>
        )}

        {canManageReleases && (
          <p className="flex flex-wrap gap-x-4 gap-y-1" data-testid="toolchain-manage-releases">
            <Link href={`${TOOLCHAIN_CONSOLE}?tab=releases`} className="action-link">Manage releases →</Link>
            <Link href={`${TOOLCHAIN_CONSOLE}?tab=cleanup`} className="action-link">Clean up old releases →</Link>
          </p>
        )}

        {canEdit && (
          <div className="space-y-3">
            <FormField label="Reason" hint="Optional. Recorded in the history and the audit log.">
              <Input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. hold at 1.4.1 until our CDK upgrade lands"
                disabled={!editable || draft === FOLLOW}
              />
            </FormField>
            <div className="flex justify-end">
              <Button type="button" readOnly={readOnly} disabled={!dirty} onClick={save}>
                Save toolchain default
              </Button>
            </div>
          </div>
        )}

        <div className="space-y-2 border-t border-default pt-4">
          <div className="flex items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 text-sm font-medium text-fg"><History className="h-4 w-4" /> History</p>
            {canEdit && previous && (
              <Button type="button" variant="secondary" size="sm" readOnly={readOnly} onClick={revert}>
                Revert to previous
              </Button>
            )}
          </div>
          {history.length === 0 ? (
            <p className="text-sm text-fg-muted">No changes yet.</p>
          ) : (
            <ul className="divide-y divide-default text-sm" data-testid="toolchain-history">
              {history.map((h, i) => (
                <li key={`${h.setAt}-${i}`} className="flex flex-wrap items-baseline gap-x-2 py-1.5">
                  <span className="font-mono">{h.releaseVersion ?? (isTeam ? `Inherited from ${rootName}` : 'Followed the platform default')}</span>
                  <span className="text-fg-muted">by {h.setBy}</span>
                  <RelativeTime value={h.setAt} className="text-fg-muted" />
                  {h.reason && <span className="text-fg-muted">— {h.reason}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {pending && (
        <StepUpModal
          action={pending.action}
          details={<p data-testid="toolchain-blast-radius">{blastRadiusText(view, pendingTarget)}</p>}
          onConfirmed={(token) => run(pending, token)}
          onClose={() => setPending(null)}
        />
      )}
    </Card>
  );
}

/** One release as a radio card: why it is listed, what it ships, and its scan only where that tells you something. */
function ReleaseCard({ row, name, own, draft, pinnedPipelines, onSelect }: {
  row: ToolchainReleaseRow;
  name: string;
  /** The org's own default ('' = none): it stays selectable even once retired. */
  own: string;
  draft: string;
  pinnedPipelines: number;
  onSelect: (releaseVersion: string) => void;
}) {
  const r = row.release;
  const selectable = isReleaseSelectable(r) || r.releaseVersion === own;
  const retired = !isReleaseSelectable(r);
  const whose = row.isOrgDefault ? 'Your organization default' : row.isInheritedDefault ? 'Your inherited default' : null;
  const longNotes = !!r.releaseNotes && isLongNotes(r.releaseNotes);
  return (
    <div
      className={`rounded-lg border border-default has-[:checked]:border-accent ${selectable ? '' : 'opacity-60'}`}
      data-testid={`toolchain-release-${r.releaseVersion}`}
    >
      <label className={`flex items-start gap-3 p-3 ${selectable ? 'cursor-pointer' : ''}`}>
        <input
          type="radio"
          name={name}
          value={r.releaseVersion}
          className="mt-1"
          checked={draft === r.releaseVersion}
          disabled={!selectable}
          onChange={() => onSelect(r.releaseVersion)}
          aria-label={`Release ${r.releaseVersion}`}
        />
        <span className="min-w-0 space-y-1">
          <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
            <span className="font-mono">{r.releaseVersion}</span>
            <SpecBadge spec={RELEASE_STATUS[r.status]} />
            {r.relation !== 'current' && <Badge color="gray">{r.relation}</Badge>}
            {row.isOrgDefault && <Badge color="indigo">Your default</Badge>}
            {row.isInheritedDefault && <Badge color="indigo">Inherited default</Badge>}
            {pinnedPipelines > 0 && <Badge color="gray">Pinned by {pinnedPipelines} pipeline{pinnedPipelines === 1 ? '' : 's'}</Badge>}
            {row.worseScanThanDefault && <Badge color="yellow">More vulnerabilities than the default</Badge>}
          </span>
          <span className="block text-xs text-fg-muted">{toolchainVersionsText(r.toolchain)}</span>
          {row.showScan && <span className="block text-xs text-fg-muted">Scan: {scanSummaryText(r.scan)}</span>}
          {retired && whose && (
            <span className="block text-xs text-warning-strong" data-testid="toolchain-retired-default">
              {whose} is {r.status === 'yanked' ? 'yanked' : 'deprecated'}. It keeps resolving, but choose another release.
            </span>
          )}
          {r.releaseNotes && !longNotes && <span className="block whitespace-pre-line text-xs text-fg">{r.releaseNotes}</span>}
        </span>
      </label>
      {/* Outside the label, so opening the notes never selects the release. */}
      {r.releaseNotes && longNotes && (
        <details className="px-3 pb-3 pl-9 text-xs">
          <summary className="action-link cursor-pointer text-xs">Release notes</summary>
          <p className="mt-1 whitespace-pre-line text-fg">{r.releaseNotes}</p>
        </details>
      )}
    </div>
  );
}

function Card({ children }: { children: ReactNode }) {
  return (
    <SectionCard
      icon={Wrench}
      title="Pipeline toolchain"
      description="The build image and cdk-synth release your pipelines run. Pipelines move to a new release on their next run; a pipeline pinned to a release stays on it."
    >
      {children}
    </SectionCard>
  );
}
