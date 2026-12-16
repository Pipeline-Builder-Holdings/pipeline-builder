// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useState } from 'react';
import { Package } from 'lucide-react';
import { StepUpModal } from '@/components/admin/StepUpModal';
import { Badge, SpecBadge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Callout } from '@/components/ui/Callout';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { FormField } from '@/components/ui/FormField';
import { RelativeTime } from '@/components/ui/RelativeTime';
import { Textarea } from '@/components/ui/Textarea';
import { useToast } from '@/components/ui/Toast';
import api from '@/lib/api';
import { formatError } from '@/lib/constants';
import { RELEASE_STATUS, scanSummaryText, toolchainVersionsText } from '@/lib/toolchain';
import { releaseActionAvailability } from '@/lib/toolchain-console';
import { shortDigest } from '@/lib/format';
import type { ToolchainConsoleRelease, ToolchainReleaseHalf, ToolchainReleasesView } from '@/types/toolchain';
import { SetPlatformDefaultFlow } from './SetPlatformDefaultFlow';
import { shellOwnsRefusal } from './shell-refusal';

/** What a lifecycle write answers: only a yank's carries anything (the restored default). */
type Sent = { data?: unknown };

/** The text a write takes: the notes, or the yank reason (max lengths: the server's). */
interface TextField { label: string; ariaLabel: string; hint: string; rows: number; maxLength: number }

interface ReleaseAction {
  /** `text` is the notes, or the yank reason. */
  send: (v: string, text: string, token: string) => Promise<Sent>;
  copy: (v: string, platformDefault: string | null) => { title: string; action: string; body?: string };
  success: (v: string) => string;
  /** "Could not <failVerb> <v>". */
  failVerb: string;
  field?: TextField;
}

type ReleaseKind = 'notes' | 'deprecate' | 'undeprecate' | 'yank' | 'delete';

const RELEASE_ACTIONS: Record<ReleaseKind, ReleaseAction> = {
  notes: {
    send: (v, text, token) => api.updateToolchainReleaseNotes(v, text, token),
    copy: (v) => ({ title: `Release notes for ${v}`, action: `Save the release notes for ${v}` }),
    success: (v) => `Release notes for ${v} saved`,
    failVerb: 'save the notes for',
    field: { label: 'Release notes', ariaLabel: 'Release notes', hint: 'Shown to org admins and on each pipeline\'s Build image row.', rows: 5, maxLength: 20_000 },
  },
  deprecate: {
    send: (v, _text, token) => api.deprecateToolchainRelease(v, token),
    copy: (v) => ({
      title: `Deprecate ${v}?`,
      action: `Deprecate toolchain release ${v}`,
      body: 'It can no longer be newly pinned or chosen as an org default. Pipelines and orgs already on it keep resolving it, with a warning.',
    }),
    success: (v) => `Release ${v} deprecated`,
    failVerb: 'deprecate',
  },
  undeprecate: {
    send: (v, _text, token) => api.undeprecateToolchainRelease(v, token),
    copy: (v) => ({
      title: `Un-deprecate ${v}?`,
      action: `Un-deprecate toolchain release ${v}`,
      body: 'It can be pinned and chosen as an org default again, and the deprecation warning stops. The canary orgs removed when it was deprecated are NOT restored — add them again from the Canary panel.',
    }),
    success: (v) => `Release ${v} is no longer deprecated`,
    failVerb: 'un-deprecate',
  },
  yank: {
    send: (v, text, token) => api.yankToolchainRelease(v, text, token),
    copy: (v, platformDefault) => ({
      title: `Yank ${v}?`,
      action: `Yank toolchain release ${v}`,
      body: v === platformDefault
        ? `${v} is the platform default: yanking it restores the previous default, and pipelines following the platform default move on their next run.`
        : 'Pipelines pinned to it and orgs defaulting to it keep resolving it, with a warning, until they move.',
    }),
    success: (v) => `Release ${v} yanked`,
    failVerb: 'yank',
    field: { label: 'Reason', ariaLabel: 'Yank reason', hint: 'Required. Recorded in the audit log.', rows: 2, maxLength: 1000 },
  },
  delete: {
    send: (v, _text, token) => api.deleteToolchainRelease(v, token),
    copy: (v) => ({
      title: `Delete ${v}?`,
      action: `Delete toolchain release ${v}`,
      body: 'Both halves are deleted. A release any deployed pipeline, pin or org default still references is refused.',
    }),
    success: (v) => `Release ${v} deleted`,
    failVerb: 'delete',
  },
};

type Pending = { kind: ReleaseKind; release: ToolchainConsoleRelease };

interface Props {
  view: ToolchainReleasesView;
  /** `toolchain:operate` held and the session can write. */
  canWrite: boolean;
  onChanged: () => Promise<unknown> | void;
  /** "Add canary orgs": open the Canary panel on this release. */
  onOpenCanary: (releaseVersion: string) => void;
}

function HalfCell({ label, half, render }: { label: string; half: ToolchainReleaseHalf | null; render: (h: ToolchainReleaseHalf) => string }) {
  return (
    <span className="block whitespace-nowrap text-xs">
      <span className="text-fg-muted">{label}:</span> {half ? render(half) : 'missing'}
    </span>
  );
}

/**
 * Releases: every toolchain release with both halves' digests and scans,
 * its status and notes, and the lifecycle actions. Every write steps up.
 */
export function ToolchainReleasesPanel({ view, canWrite, onChanged, onOpenCanary }: Props) {
  const toast = useToast();
  const [pending, setPending] = useState<Pending | null>(null);
  const [promote, setPromote] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [yanked, setYanked] = useState<{ releaseVersion: string; restoredDefault: string | null; wasDefault: boolean } | null>(null);

  const open = (kind: Pending['kind'], release: ToolchainConsoleRelease) => {
    setText(kind === 'notes' ? release.releaseNotes ?? '' : '');
    setError(null);
    setPending({ kind, release });
  };

  const run = async (p: Pending, token: string) => {
    const v = p.release.releaseVersion;
    const action = RELEASE_ACTIONS[p.kind];
    const done = async (res: Sent | undefined) => {
      if (p.kind === 'yank') {
        const restoredDefault = (res?.data as { restoredDefault?: string | null } | undefined)?.restoredDefault ?? null;
        setYanked({ releaseVersion: v, restoredDefault, wasDefault: p.release.status === 'default' });
        toast.success(restoredDefault ? `Release ${v} yanked; ${restoredDefault} is the platform default again` : action.success(v));
      } else {
        toast.success(action.success(v));
      }
      await onChanged();
    };
    let res: Sent;
    try {
      res = await action.send(v, text.trim(), token);
    } catch (err) {
      if (!shellOwnsRefusal<Sent>(err, (r) => { void done(r); })) {
        setError(formatError(err, `Could not ${action.failVerb} ${v}`));
      }
      return;
    } finally {
      setPending(null);
    }
    await done(res);
  };

  const columns: Column<ToolchainConsoleRelease>[] = [
    {
      id: 'release',
      header: 'Release',
      render: (r) => (
        <span className="block">
          <span className="font-mono font-medium">{r.releaseVersion}</span>
          {!r.complete && <> <Badge color="red">incomplete</Badge></>}
          <RelativeTime value={r.createdAt} className="block text-xs text-fg-muted" />
        </span>
      ),
    },
    {
      id: 'toolchain',
      header: 'Toolchain',
      cellClassName: 'max-w-xs text-xs',
      render: (r) => (r.toolchain ? toolchainVersionsText(r.toolchain) : <span className="text-warning">No toolchain metadata</span>),
    },
    {
      id: 'digests',
      header: 'Digests',
      cellClassName: 'font-mono',
      render: (r) => (
        <>
          <HalfCell label="bootstrap" half={r.halves.bootstrap} render={(h) => shortDigest(h.digest)} />
          <HalfCell label="synth" half={r.halves.synth} render={(h) => shortDigest(h.digest)} />
        </>
      ),
    },
    {
      id: 'scan',
      header: 'Scan',
      render: (r) => (
        <>
          <HalfCell label="bootstrap" half={r.halves.bootstrap} render={(h) => scanSummaryText(h.scan)} />
          <HalfCell label="synth" half={r.halves.synth} render={(h) => scanSummaryText(h.scan)} />
        </>
      ),
    },
    {
      id: 'status',
      header: 'Status',
      render: (r) => (
        <span className="flex flex-col items-start gap-1">
          <SpecBadge spec={RELEASE_STATUS[r.status]} />
          {r.canaryOrgCount > 0 && <span className="text-xs text-fg-muted">{r.canaryOrgCount} canary org{r.canaryOrgCount === 1 ? '' : 's'}</span>}
        </span>
      ),
    },
    {
      id: 'notes',
      header: 'Notes',
      cellClassName: 'max-w-xs whitespace-pre-line text-xs',
      render: (r) => r.releaseNotes || <span className="text-fg-subtle">—</span>,
    },
    {
      id: 'actions',
      header: <span className="sr-only">Actions</span>,
      locked: true,
      render: (r) => {
        const a = releaseActionAvailability(r);
        const btn = (label: string, enabled: boolean, onClick: () => void, variant: 'secondary' | 'danger-outline' = 'secondary') => (
          <Button
            type="button"
            size="xs"
            variant={variant}
            readOnly={!canWrite}
            disabled={!enabled}
            onClick={onClick}
            aria-label={`${label} ${r.releaseVersion}`}
          >
            {label}
          </Button>
        );
        return (
          <span className="flex flex-wrap gap-1">
            {btn('Edit notes', true, () => open('notes', r))}
            {btn('Add canary orgs', a.canary, () => onOpenCanary(r.releaseVersion))}
            {btn('Set as default', a.setDefault, () => { setError(null); setPromote(r.releaseVersion); })}
            {a.undeprecate
              ? btn('Un-deprecate', true, () => open('undeprecate', r))
              : btn('Deprecate', a.deprecate, () => open('deprecate', r))}
            {btn('Yank', a.yank, () => open('yank', r), 'danger-outline')}
            {btn('Delete', a.delete, () => open('delete', r), 'danger-outline')}
          </span>
        );
      },
    },
  ];

  const pendingProps = pending ? RELEASE_ACTIONS[pending.kind].copy(pending.release.releaseVersion, view.platformDefault) : null;
  const field = pending ? RELEASE_ACTIONS[pending.kind].field : undefined;

  return (
    <div className="space-y-3" data-testid="toolchain-releases">
      <p className="text-sm text-fg-muted">
        Platform default: <strong className="font-mono text-fg" data-testid="toolchain-platform-default">{view.platformDefault ?? 'none'}</strong>
      </p>
      {error && <ErrorAlert message={error} />}
      {yanked && (
        <Callout variant="info" title={`Release ${yanked.releaseVersion} yanked`} onDismiss={() => setYanked(null)}>
          <p data-testid="toolchain-yank-result">
            {yanked.restoredDefault
              ? <>The platform default was restored to <strong className="font-mono">{yanked.restoredDefault}</strong>.</>
              : yanked.wasDefault
                ? 'No earlier default could be restored; set a platform default now.'
                : 'The platform default did not change.'}
          </p>
        </Callout>
      )}
      <DataTable
        data={view.releases}
        columns={columns}
        isLoading={false}
        animated={false}
        getRowKey={(r) => r.releaseVersion}
        emptyState={{ icon: Package, title: 'No toolchain releases', description: 'Run deploy/bin/upgrade-toolchain.sh to build and load a release.' }}
      />

      {pending && pendingProps && (
        <StepUpModal
          title={pendingProps.title}
          action={pendingProps.action}
          details={(
            <div className="space-y-2 text-sm">
              {pendingProps.body && <p>{pendingProps.body}</p>}
              {field && (
                <FormField label={field.label} hint={field.hint}>
                  <Textarea
                    value={text}
                    maxLength={field.maxLength}
                    rows={field.rows}
                    onChange={(e) => setText(e.target.value)}
                    aria-label={field.ariaLabel}
                  />
                </FormField>
              )}
            </div>
          )}
          confirmDisabledReason={pending.kind === 'yank' && !text.trim() ? 'A reason is required to yank a release.' : null}
          onConfirmed={(token) => run(pending, token)}
          onClose={() => setPending(null)}
        />
      )}

      {promote && (
        <SetPlatformDefaultFlow
          releaseVersion={promote}
          onDone={() => { void onChanged(); }}
          onClose={() => setPromote(null)}
        />
      )}
    </div>
  );
}
