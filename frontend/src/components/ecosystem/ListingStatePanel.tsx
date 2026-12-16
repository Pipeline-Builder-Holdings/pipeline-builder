// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useState, type ReactNode } from 'react';
import type { Permission } from '@pipeline-builder/api-core/permissions';
import { LISTING_STATES } from '@pipeline-builder/api-core/wire-vocabulary';
import { Archive, Ban, Globe, LayoutList, RotateCcw, ShieldAlert, Stamp } from 'lucide-react';
import { Badge, SpecBadge } from '@/components/ui/Badge';
import { pluginPagePath } from '@/lib/public-directory/links';
import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { FormField } from '@/components/ui/FormField';
import { Input } from '@/components/ui/Input';
import { RetryError } from '@/components/ui/RetryError';
import { SectionCard } from '@/components/ui/SectionCard';
import { Select } from '@/components/ui/Select';
import { Skeleton } from '@/components/ui/Skeleton';
import { useToast } from '@/components/ui/Toast';
import { TrustTierBadge } from '@/components/public-directory/TrustTierBadge';
import { useDebounce } from '@/hooks/useDebounce';
import { useFetch } from '@/hooks/useFetch';
import api from '@/lib/api';
import { formatError } from '@/lib/constants';
import { isInPublicDirectory, noPublicPageReason, LISTING_STATE } from '@/lib/ecosystem';
import type { ListingState, ListingVersionView, ListingView } from '@/types/ecosystem';
import { EcosystemActionDialog } from './EcosystemActionDialog';
import { postureVersionLabel } from './FleetVulnerabilityPanel';
import type { PostureVersion } from '@/lib/api/plugin-vulnerability-types';
import { RelativeTime } from '@/components/ui/RelativeTime';

interface Props {
  can: (permission: Permission) => boolean;
}

/** The states a moderator sets directly (`transferred` is the transfer flow's). */
const SETTABLE_STATES = ['listed', 'unmaintained', 'suspended'] as const satisfies readonly ListingState[];
type SettableState = (typeof SETTABLE_STATES)[number];

/** The states a listing can be moved to from `current`. A suspension is lifted
 *  only by the two-person relist, so a suspended listing is never offered a
 *  direct move to `unmaintained` (which would lift it single-handed). */
const nextStates = (current: ListingState) =>
  SETTABLE_STATES.filter((s) => s !== current && !(current === 'suspended' && s === 'unmaintained'));

type VersionActionKind = 'yank' | 'unyank' | 'deprecate' | 'undeprecate';

type Action =
  | { kind: 'resign' }
  | { kind: 'state'; listing: ListingView; state: SettableState }
  | { kind: VersionActionKind; listing: ListingView; version: ListingVersionView };

const STATE_ACTION_COPY: Record<SettableState, { label: string; details: string }> = {
  listed: { label: 'Relist', details: 'The listing returns to the directory.' },
  unmaintained: { label: 'Mark unmaintained', details: 'Installers see an unmaintained banner and a warning; installed versions keep resolving.' },
  suspended: { label: 'Suspend', details: 'The listing leaves the directory and its versions stop resolving for new synths.' },
};

/** A version action's dialog copy, its write and its toast. */
const VERSION_ACTIONS: Record<VersionActionKind, {
  title: (name: string, version: string) => string;
  action: (ref: string, version: string) => string;
  details: (v: ListingVersionView) => ReactNode;
  reasonLabel?: string;
  reasonRequired?: boolean;
  send: (listingId: string, version: string, reason: string, token?: string) => Promise<unknown>;
  done: (name: string, version: string) => string;
}> = {
  yank: {
    title: (n, v) => `Yank ${n} v${v}?`,
    action: (ref, v) => `Yank ${ref} v${v}`,
    details: () => <p>The version stops resolving for new synths; pinned consumers get an error naming the reason. Unyanking takes two approvers.</p>,
    reasonLabel: 'Reason',
    reasonRequired: true,
    send: (id, v, reason, token) => api.yankListingVersion(id, v, reason, token),
    done: (n, v) => `Yanked ${n} v${v}`,
  },
  unyank: {
    title: (n, v) => `Request unyank of ${n} v${v}?`,
    action: (ref, v) => `Request unyanking ${ref} v${v}`,
    details: () => <p>Two-person action: this creates a request that a second approver must confirm.</p>,
    reasonLabel: 'Reason',
    reasonRequired: true,
    send: (id, v, reason, token) => api.requestUnyankListingVersion(id, v, reason, token),
    done: (n, v) => `Unyanking ${n} v${v} now waits for a second approver`,
  },
  deprecate: {
    title: (n, v) => `Deprecate ${n} v${v}?`,
    action: (ref, v) => `Deprecate ${ref} v${v}`,
    details: () => <p>The version keeps resolving; every lookup of it warns with the message.</p>,
    reasonLabel: 'Deprecation message (optional)',
    send: (id, v, reason, token) => api.setListingVersionDeprecation(id, v, reason ? { message: reason } : {}, token),
    done: (n, v) => `Deprecated ${n} v${v}`,
  },
  undeprecate: {
    title: (n, v) => `Clear the deprecation of ${n} v${v}?`,
    action: (ref, v) => `Clear the deprecation of ${ref} v${v}`,
    details: (v) => (v.deprecationMessage ? <p>Current message: {v.deprecationMessage}</p> : undefined),
    send: (id, v, _reason, token) => api.setListingVersionDeprecation(id, v, { deprecated: false }, token),
    done: (n, v) => `Cleared the deprecation of ${n} v${v}`,
  },
};

/** One version in the attention list, with a jump to its listing below. */
function AttentionRow({ v, onFind }: { v: PostureVersion; onFind: (name: string) => void }) {
  return (
    <li className="flex flex-wrap items-center gap-2 px-3 py-2">
      <span className="font-mono text-fg">{postureVersionLabel(v)}</span>
      {v.scanFlaggedAt && <Badge color="red">Flagged <RelativeTime value={v.scanFlaggedAt} /></Badge>}
      {v.critical > 0 && <Badge color="red">{v.critical} Critical</Badge>}
      {v.high > 0 && <Badge color="yellow">{v.high} High</Badge>}
      {!v.scanFlaggedAt && (v.lastScannedAt
        ? <Badge color="yellow">Scanned <RelativeTime value={v.lastScannedAt} /></Badge>
        : <Badge color="yellow">Never scanned</Badge>)}
      <Button variant="ghost" size="xs" className="ml-auto" onClick={() => onFind(v.name)} aria-label={`Show listing ${postureVersionLabel(v)}`}>
        Show listing
      </Button>
    </li>
  );
}

/** Flagged and stale/unscanned listed versions (`GET /plugins/ecosystem/flagged-versions`). */
function NeedsAttention({ loading, error, onRetry, flagged, staleOrUnscanned, onFind }: {
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  flagged: PostureVersion[];
  staleOrUnscanned: PostureVersion[];
  onFind: (name: string) => void;
}) {
  if (loading) return <Skeleton className="h-12 w-full" />;
  if (error) return <RetryError message={error} onRetry={onRetry} />;
  if (flagged.length === 0 && staleOrUnscanned.length === 0) return null;
  return (
    <div className="space-y-3 rounded-lg border border-warning-border bg-warning-bg p-3" data-testid="eco-needs-attention">
      <p className="flex items-center gap-1.5 text-sm font-medium text-fg">
        <ShieldAlert className="h-4 w-4" aria-hidden />
        Needs attention: {flagged.length} flagged, {staleOrUnscanned.length} stale or unscanned
      </p>
      <p className="text-xs text-fg-muted">
        A rescan found fixable Critical findings in a flagged version after it was published; a stale or unscanned one has no recent scan to go on.
        Yank or deprecate it from its listing, or ask the publisher for a rebuild.
      </p>
      {flagged.length > 0 && (
        <ul className="divide-y divide-default rounded-md border border-default bg-surface text-sm" aria-label="Flagged listed versions">
          {flagged.map((v) => <AttentionRow key={v.id} v={v} onFind={onFind} />)}
        </ul>
      )}
      {staleOrUnscanned.length > 0 && (
        <ul className="divide-y divide-default rounded-md border border-default bg-surface text-sm" aria-label="Stale or unscanned listed versions">
          {staleOrUnscanned.map((v) => <AttentionRow key={v.id} v={v} onFind={onFind} />)}
        </ul>
      )}
    </div>
  );
}

/** Mirrors the slice in api/plugin's ecosystem console `listListings`. */
const LISTING_CAP = 500;

/**
 * Ecosystem console → Listings (`plugins:moderate`): set a
 * listing's state, yank / unyank versions and deprecate / clear them, with the
 * versions a rescan flagged (or whose scan is stale) listed first. Lifting a suspension and
 * unyanking are two-person — they create a request for a second approver.
 * Every write is step-up gated.
 */
export function ListingStatePanel({ can }: Props) {
  const toast = useToast();
  const mayModerate = can('plugins:moderate');
  const [state, setState] = useState<ListingState | ''>('');
  const [q, setQ] = useState('');
  const debouncedQ = useDebounce(q, 300);
  const [action, setAction] = useState<Action | null>(null);

  const listingsQ = useFetch(async (signal) => {
    const res = await api.listEcosystemListings({
      ...(state ? { state } : {}),
      ...(debouncedQ.trim() ? { q: debouncedQ.trim() } : {}),
    }, { signal });
    if (!res.success || !res.data) throw new Error(res.message || 'Failed to load listings');
    return res.data.listings;
  }, [state, debouncedQ]);
  const listings = listingsQ.data ?? [];
  // Same shape as the review queue: the console slices at LISTING_CAP with no
  // cursor, and this list also feeds the advisory listing picker — so past the
  // cap a listing cannot be given an advisory from here, with nothing saying so.
  const truncated = listings.length >= LISTING_CAP;

  // Listed versions a rescan flagged since publication, and ones whose scan is
  // stale or missing — the moderation triage list. Its own fetch, so a failure
  // here never hides the listings below.
  const attentionQ = useFetch(async (signal) => {
    const res = await api.listEcosystemFlaggedVersions({ signal });
    if (!res.success || !res.data) throw new Error(res.message || 'Failed to load flagged versions');
    return res.data;
  }, []);

  const resign = async (reason: string, token?: string) => {
    const res = await api.resignAllPublishedImages(reason, token);
    toast.success(`Queued a re-sign of ${res.data?.queued ?? 0} published image${res.data?.queued === 1 ? '' : 's'}`);
  };

  const run = async (reason: string, token?: string) => {
    if (!action || action.kind === 'resign') return;
    const l = action.listing;
    if (action.kind === 'state') {
      const res = await api.setListingState(l.id, action.state, reason, token);
      toast.success(res.data?.request
        ? `Lifting the suspension of ${l.name} now waits for a second approver`
        : `${l.name} is now ${LISTING_STATE[action.state].label.toLowerCase()}`);
    } else {
      const spec = VERSION_ACTIONS[action.kind];
      await spec.send(l.id, action.version.version, reason, token);
      toast.success(spec.done(l.name, action.version.version));
    }
    void listingsQ.refetch();
    // A yank, deprecation or state change can take a version off the triage
    // list above, which would otherwise keep showing it until a reload.
    void attentionQ.refetch();
  };

  return (
    <SectionCard
      icon={LayoutList}
      title="Listings"
      description="Listing state and version yanks across the ecosystem."
      actions={(
        <Button
          variant="secondary"
          size="sm"
          onClick={() => setAction({ kind: 'resign' })}
          disabledReason={mayModerate ? undefined : 'Requires plugins:moderate — unavailable in a read-only session'}
        >
          <Stamp className="w-4 h-4 mr-1" aria-hidden />Re-sign all published images
        </Button>
      )}
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <FormField label="Search" className="min-w-[14rem]">
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Listing or publisher" />
          </FormField>
          <FormField label="State" className="min-w-[10rem]">
            <Select value={state} onChange={(e) => setState(e.target.value as ListingState | '')}>
              <option value="">All states</option>
              {LISTING_STATES.map((s) => (
                <option key={s} value={s}>{LISTING_STATE[s].label}</option>
              ))}
            </Select>
          </FormField>
        </div>

        <NeedsAttention
          loading={attentionQ.loading && !attentionQ.data}
          error={attentionQ.error ? formatError(attentionQ.error, 'Failed to load flagged versions') : null}
          onRetry={attentionQ.refetch}
          flagged={attentionQ.data?.flagged ?? []}
          staleOrUnscanned={attentionQ.data?.staleOrUnscanned ?? []}
          onFind={(name) => setQ(name)}
        />

        {listingsQ.loading && !listingsQ.data ? (
          <Skeleton className="h-24 w-full" />
        ) : listingsQ.error ? (
          <RetryError message={formatError(listingsQ.error, 'Failed to load listings')} onRetry={listingsQ.refetch} />
        ) : listings.length === 0 ? (
          <EmptyState compact icon={LayoutList} title="No listings match" />
        ) : (
          <ul className="space-y-3" aria-label="Ecosystem listings">
            {truncated && (
              <li className="pb-2 text-xs text-warning-strong" data-testid="listing-list-truncated">
                Showing the first {LISTING_CAP} listings — narrow the search to reach the rest.
              </li>
            )}
            {listings.map((l) => (
              <li key={l.id} className="rounded-lg border border-default p-3 space-y-2" data-testid={`eco-listing-${l.name}`}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-mono font-medium text-fg">{l.publisherHandle}/{l.name}</span>
                    <TrustTierBadge tier={l.publisherTier} compact />
                    <SpecBadge spec={LISTING_STATE[l.state]} />
                    {l.pausedAt && <Badge color="yellow">Paused by publisher</Badge>}
                    {/* What the directory shows for it: the public page when
                        there is one, and why not when there is not. */}
                    {isInPublicDirectory(l) ? (
                      <Link
                        href={pluginPagePath(l.publisherHandle, l.name)}
                        className="action-link inline-flex items-center gap-1 text-xs"
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <Globe className="w-3.5 h-3.5" aria-hidden /> Public page
                      </Link>
                    ) : (
                      <span className="text-xs text-fg-subtle" title={noPublicPageReason(l)}>No public page</span>
                    )}
                  </div>
                  {mayModerate && l.state !== 'transferred' && (
                    <div className="flex flex-wrap gap-1">
                      {nextStates(l.state).map((s) => (
                        <Button
                          key={s}
                          variant={s === 'suspended' ? 'danger-outline' : 'secondary'}
                          size="xs"
                          onClick={() => setAction({ kind: 'state', listing: l, state: s })}
                          aria-label={`${STATE_ACTION_COPY[s].label}: ${l.name}`}
                        >
                          {STATE_ACTION_COPY[s].label}
                        </Button>
                      ))}
                    </div>
                  )}
                </div>
                {l.versions && l.versions.length > 0 && (
                  <ul className="flex flex-wrap gap-2 text-xs">
                    {l.versions.map((v) => (
                      <li key={v.id} className="inline-flex items-center gap-1 rounded-md border border-default px-2 py-1">
                        <span className="font-mono">{v.version}</span>
                        {v.yankedAt && <Badge color="red">Yanked</Badge>}
                        {v.pausedAt && <Badge color="yellow">Paused</Badge>}
                        {v.deprecatedAt && <span title={v.deprecationMessage ?? undefined}><Badge color="yellow">Deprecated</Badge></span>}
                        {mayModerate && (v.yankedAt ? (
                          <Button variant="ghost" size="xs" onClick={() => setAction({ kind: 'unyank', listing: l, version: v })} aria-label={`Request unyank of ${l.name} v${v.version}`}>
                            <RotateCcw className="w-3 h-3" aria-hidden /> Unyank
                          </Button>
                        ) : (
                          <Button variant="ghost" size="xs" onClick={() => setAction({ kind: 'yank', listing: l, version: v })} aria-label={`Yank ${l.name} v${v.version}`}>
                            <Ban className="w-3 h-3" aria-hidden /> Yank
                          </Button>
                        ))}
                        {mayModerate && (v.deprecatedAt ? (
                          <Button variant="ghost" size="xs" onClick={() => setAction({ kind: 'undeprecate', listing: l, version: v })} aria-label={`Clear the deprecation of ${l.name} v${v.version}`}>
                            <RotateCcw className="w-3 h-3" aria-hidden /> Undeprecate
                          </Button>
                        ) : (
                          <Button variant="ghost" size="xs" onClick={() => setAction({ kind: 'deprecate', listing: l, version: v })} aria-label={`Deprecate ${l.name} v${v.version}`}>
                            <Archive className="w-3 h-3" aria-hidden /> Deprecate
                          </Button>
                        ))}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {action?.kind === 'resign' && (
        <EcosystemActionDialog
          title="Re-sign all published images?"
          action="Queue a trust re-sign of every public/* plugin image"
          details={<p>Use this after rotating the plugin-signing key (see the secret-rotation runbook). Every published image gets a fresh signature; installs keep resolving meanwhile.</p>}
          reasonLabel="Reason"
          reasonRequired
          stepUp
          onSubmit={resign}
          onClose={() => setAction(null)}
        />
      )}
      {action?.kind === 'state' && (
        <EcosystemActionDialog
          title={`${STATE_ACTION_COPY[action.state].label}: ${action.listing.name}?`}
          action={`${STATE_ACTION_COPY[action.state].label} ${action.listing.publisherHandle}/${action.listing.name}`}
          details={(
            <p>
              {STATE_ACTION_COPY[action.state].details}
              {action.listing.state === 'suspended' && ' Lifting a suspension is two-person: this creates a request for a second approver.'}
            </p>
          )}
          reasonLabel="Reason"
          reasonRequired
          stepUp
          onSubmit={run}
          onClose={() => setAction(null)}
        />
      )}
      {action && action.kind !== 'resign' && action.kind !== 'state' && (() => {
        const spec = VERSION_ACTIONS[action.kind];
        const { listing: l, version: { version: v } } = action;
        return (
          <EcosystemActionDialog
            title={spec.title(l.name, v)}
            action={spec.action(`${l.publisherHandle}/${l.name}`, v)}
            details={spec.details(action.version)}
            reasonLabel={spec.reasonLabel}
            reasonRequired={spec.reasonRequired}
            stepUp
            onSubmit={run}
            onClose={() => setAction(null)}
          />
        );
      })()}
    </SectionCard>
  );
}
