'use client';

import { RULE_TARGET_IDS, RULE_TARGET_LABELS, RULE_SEVERITY_IDS, SEVERITY_CONFIG } from '@/lib/compliance-styles';
import Link from 'next/link';
import { Select } from '@/components/ui/Select';
import { useState, useEffect, useCallback, useRef } from 'react';
import { BookOpen, ToggleLeft, ToggleRight, Copy, Pin, PinOff, Eye, Lock } from 'lucide-react';
import api from '@/lib/api';
import { Pagination } from '@/components/ui/Pagination';
import { usePagination } from '@/hooks/usePagination';
import { CheckResult } from './CheckResult';
import { RuleImpactPanel, type RuleImpact } from './RuleImpactPanel';
import { TextEmptyState } from '@/components/ui/EmptyState';
import { Checkbox } from '@/components/ui/Checkbox';
import { Button } from '@/components/ui/Button';
import { IconButton } from '@/components/ui/IconButton';
import { TabBar } from '@/components/ui/TabBar';
import { useToast } from '@/components/ui/Toast';
import { useFeatureGate, type FeatureGateState } from '@/hooks/useFeatureGate';
import { useMutation } from '@/hooks/useMutation';
import { useUrlTab } from '@/hooks/useUrlTab';
import { complianceSetFlagForTags, type ComplianceSetFlag } from '@/lib/feature-flags';
import { formatError, settledFailureMessage } from '@/lib/constants';
import type { PublishedRuleCatalogEntry, ComplianceRule, ComplianceRuleSubscription, ComplianceCheckResult, RuleTarget, RuleSeverity } from '@/types/compliance';
import { SeverityBadge } from './SeverityBadge';
import { LoadingSpinner } from '@/components/ui/Loading';
import { StatusPill } from '@/components/ui/StatusPill';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { READ_ONLY_REASON } from '@/components/ui/ReadOnlyNotice';
import { useResetOnChange } from '@/hooks/useResetOnChange';

interface SubscriptionWithRule extends ComplianceRuleSubscription {
  rule: ComplianceRule | null;
}

/**
 * A published catalog rule can carry a `set:<name>` tag marking it as part of a
 * paid curated content set. Subscribing/activating such a rule is server-gated
 * on the matching `compliance_<name>` feature, so the catalog must show a locked
 * upsell (deep-linking to billing) instead of a Subscribe button when the org
 * doesn't hold the entitlement — otherwise the user hits a 403 round-trip.
 *
 * The set → feature mapping is the server's own rule (`complianceSetFlagForTags`:
 * highest entitlement wins). This kept a private map that took the FIRST `set:`
 * tag instead, so a rule tagged both `standard` and `advanced` showed as
 * Standard — a Subscribe button the server then refused for an org without
 * Advanced.
 */
function ruleSetMeta(tags: string[] | undefined): { feature: ComplianceSetFlag; label: string } | null {
  const feature = complianceSetFlagForTags(tags);
  return feature ? { feature, label: COMPLIANCE_SET_LABELS[feature] } : null;
}

/** The short set name a row's badge carries ("Standard" / "Advanced"). */
const COMPLIANCE_SET_LABELS: Record<ComplianceSetFlag, string> = {
  compliance_standard: 'Standard',
  compliance_advanced: 'Advanced',
};

/** Each write this view sends (over one or more rule ids), and the toast when it fails. */
const SUBSCRIPTION_ACTIONS = {
  subscribe: { send: ([id]) => api.subscribeToRule(id!), failed: 'Failed to subscribe to rule' },
  unsubscribe: { send: ([id]) => api.unsubscribeFromRule(id!), failed: 'Failed to unsubscribe' },
  activate: { send: ([id]) => api.setSubscriptionActive(id!, true), failed: 'Failed to update subscription' },
  deactivate: { send: ([id]) => api.setSubscriptionActive(id!, false), failed: 'Failed to update subscription' },
  activateAll: { send: (ids) => api.bulkSetSubscriptionActive(ids, true), failed: 'Failed to update subscriptions' },
  deactivateAll: { send: (ids) => api.bulkSetSubscriptionActive(ids, false), failed: 'Failed to update subscriptions' },
  clone: { send: ([id]) => api.cloneRule(id!), failed: 'Failed to clone rule' },
  pin: { send: ([id]) => api.pinSubscription(id!), failed: 'Failed to pin subscription' },
  unpin: { send: ([id]) => api.unpinSubscription(id!), failed: 'Failed to unpin subscription' },
} as const satisfies Record<string, { send: (ids: string[]) => Promise<unknown>; failed: string }>;
type SubscriptionAction = keyof typeof SUBSCRIPTION_ACTIONS;

interface SubscriptionManagerProps {
  /**
   * No `compliance:write` (or a read-only session): hides the posture-WEAKENING
   * and authoring controls — Deactivate (single and bulk), Pin/Unpin, Clone and
   * Unsubscribe. The opt-in verbs the server allows on `compliance:read` —
   * Subscribe and Activate (single and bulk) — stay live.
   */
  readOnly?: boolean;
  /**
   * A read-only (impersonation) session. api-core refuses every write it sends,
   * including the `compliance:read` opt-in Subscribe/Activate that `readOnly`
   * leaves live, so every write control is disabled (or absent) here.
   */
  sessionReadOnly?: boolean;
}

/** Sub-view, carried in `?subs=` so "Browse catalog" is linkable and survives Back. */
const SUB_TABS = [
  { id: 'subscriptions', label: 'My subscriptions' },
  { id: 'catalog', label: 'Browse catalog' },
] as const;
type SubTab = (typeof SUB_TABS)[number]['id'];
const SUB_TAB_IDS: readonly SubTab[] = SUB_TABS.map((t) => t.id);

export default function SubscriptionManager({ readOnly = false, sessionReadOnly = false }: SubscriptionManagerProps) {
  const toast = useToast();
  // Two gates, mirroring the server (api/compliance routes/subscriptions.ts):
  // opt-in (Activate) is `compliance:read`, posture-weakening (Deactivate, Pin,
  // Clone, Unsubscribe) is `compliance:write`. A read-only session refuses both.
  const canWrite = !readOnly && !sessionReadOnly;
  const canSelect = !sessionReadOnly;
  // One gate per paid content set (hooks can't run per catalog row). The gate
  // carries the superadmin bypass, so an operator never sees a set as locked.
  const setGates: Record<ComplianceSetFlag, FeatureGateState> = {
    compliance_standard: useFeatureGate('compliance_standard'),
    compliance_advanced: useFeatureGate('compliance_advanced'),
  };
  const [tab, setTab] = useUrlTab<SubTab>('subs', SUB_TAB_IDS, 'subscriptions');
  const [subscriptions, setSubscriptions] = useState<SubscriptionWithRule[]>([]);
  const [catalog, setCatalog] = useState<PublishedRuleCatalogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  // A failed read of the active view. Without it a failure fell through to the
  // empty state ("No subscriptions yet"), which is a claim about the org's data.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [previewResult, setPreviewResult] = useState<ComplianceCheckResult | null>(null);
  const [impactResult, setImpactResult] = useState<RuleImpact | null>(null);
  /** Both preview reads failed: said in the row, not an empty open panel. */
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Pagination — the shared convention (page triple, default size, clamp rule).
  const subsPage = usePagination();
  const [subsTotal, setSubsTotal] = useState(0);
  const catalogPage = usePagination();
  const [catalogTotal, setCatalogTotal] = useState(0);

  // Catalog filters
  const [catalogTarget, setCatalogTarget] = useState<RuleTarget | ''>('');
  const [catalogSeverity, setCatalogSeverity] = useState<RuleSeverity | ''>('');

  // Stale-response guard shared across both fetchers: rapid tab switches or a
  // filter change while a page fetch is in flight must not let an older
  // response set `loading`/list state after a newer request. Each fetch takes a
  // generation number and skips setState if it's no longer the latest.
  const reqRef = useRef(0);

  const fetchSubscriptions = useCallback(async () => {
    const gen = ++reqRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await api.getComplianceSubscriptions({ limit: subsPage.limit, offset: subsPage.offset });
      if (gen !== reqRef.current) return;
      if (res.success && res.data) {
        setSubscriptions(res.data.subscriptions);
        if (res.data.pagination) setSubsTotal(res.data.pagination.total);
      } else {
        setLoadError(res.message || 'Failed to load subscriptions');
      }
    } catch (err) {
      if (gen === reqRef.current) setLoadError(formatError(err, 'Failed to load subscriptions'));
    }
    if (gen === reqRef.current) setLoading(false);
  }, [subsPage.offset, subsPage.limit]);

  const fetchCatalog = useCallback(async () => {
    const gen = ++reqRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const params: Record<string, string | number> = { limit: catalogPage.limit, offset: catalogPage.offset };
      if (catalogTarget) params.target = catalogTarget;
      if (catalogSeverity) params.severity = catalogSeverity;
      const res = await api.getPublishedRules(params);
      if (gen !== reqRef.current) return;
      if (res.success && res.data) {
        setCatalog(res.data.rules);
        if (res.data.pagination) setCatalogTotal(res.data.pagination.total);
      } else {
        setLoadError(res.message || 'Failed to load the rule catalog');
      }
    } catch (err) {
      if (gen === reqRef.current) setLoadError(formatError(err, 'Failed to load the rule catalog'));
    }
    if (gen === reqRef.current) setLoading(false);
  }, [catalogPage.offset, catalogPage.limit, catalogTarget, catalogSeverity]);

  useEffect(() => {
    if (tab === 'subscriptions') void fetchSubscriptions();
    else void fetchCatalog();
    // Invalidate any in-flight fetch on unmount / tab switch so a late response
    // can't clobber the newly-selected tab's state. The cleanup WRITES the
    // counter (it reads nothing captured at effect time), via a local handle so
    // the "ref may have changed by cleanup" lint — aimed at DOM refs — stays quiet.
    const generation = reqRef;
    return () => { generation.current++; };
  }, [tab, fetchSubscriptions, fetchCatalog]);

  // A catalog filter change starts again from page 1 — DURING render, so the
  // catalog read sees the new filter and offset 0 together and issues ONE
  // request (resetting in an effect first read the new filter at the old offset).
  const catalogFilterKey = `${catalogTarget}\u0000${catalogSeverity}`;
  useResetOnChange(catalogFilterKey, catalogPage.reset);

  // Every write goes through one lock: a second click while one is in flight is
  // not sent (a double click on Clone made two copies). A failure is toasted.
  const act = useMutation({
    fn: (action: SubscriptionAction, ids: string[]): Promise<unknown> => SUBSCRIPTION_ACTIONS[action].send(ids),
    // The rule list and the enforced count include subscribed rules.
    invalidates: ['complianceRules'],
    onError: (err, _message, action) => toast.error(formatError(err, SUBSCRIPTION_ACTIONS[action].failed)),
    onSuccess: async (_res, action, ids) => {
      // A bulk toggle is done with its selection; an unsubscribed rule is no longer a row to act on.
      if (action === 'activateAll' || action === 'deactivateAll') setSelectedIds(new Set());
      else if (action === 'unsubscribe') setSelectedIds((prev) => new Set([...prev].filter((id) => !ids.includes(id))));
      await (action === 'subscribe' ? fetchCatalog() : fetchSubscriptions());
    },
  });
  const busy = act.pending;
  const send = (action: SubscriptionAction, ...ids: string[]) => { if (ids.length > 0) void act.run(action, ids); };

  // Stamp of the newest preview request (bumped on open AND close), so a slower
  // answer for a rule the person has since moved off can't land under another row.
  const previewSeqRef = useRef(0);
  const handlePreview = async (ruleId: string) => {
    const seq = ++previewSeqRef.current;
    setPreviewResult(null);
    setImpactResult(null);
    setPreviewError(null);
    if (previewId === ruleId) {
      setPreviewId(null);
      return;
    }
    setPreviewId(ruleId);
    // Run both previews in parallel — the rule-shape one is for display,
    // the impact one quantifies "how many of MY entities would fail."
    // `allSettled` never rejects: either half may fail alone.
    const [ruleRes, impactRes] = await Promise.allSettled([
      api.previewSubscription(ruleId),
      api.previewRuleImpact(ruleId),
    ]);
    if (seq !== previewSeqRef.current) return;
    const preview = ruleRes.status === 'fulfilled' && ruleRes.value.success ? ruleRes.value.data?.preview : undefined;
    const impact = impactRes.status === 'fulfilled' && impactRes.value.success ? impactRes.value.data : undefined;
    if (preview) setPreviewResult(preview);
    if (impact) setImpactResult(impact);
    // Neither half answered: say so, rather than leave the row open on nothing.
    if (!preview && !impact) setPreviewError(settledFailureMessage(ruleRes, 'Could not preview this rule'));
  };

  const toggleSelect = (ruleId: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(ruleId)) next.delete(ruleId);
      else next.add(ruleId);
      return next;
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <BookOpen className="h-5 w-5 text-brand" />
        <h2 className="text-lg font-semibold text-fg">Published rules & Subscriptions</h2>
      </div>
      {/* The tab bar stays mounted through a load, so switching views never
          blanks the whole section. */}
      <TabBar items={SUB_TABS} activeId={tab} onSelect={(id) => setTab(id as SubTab)} ariaLabel="Published rule views" className="!mb-0" />

      {/* Catalog filters stay mounted through a reload or a failed read, so a
          filter whose read failed can still be changed back. */}
      {tab === 'catalog' && (
        <div className="flex gap-3">
          <Select
            value={catalogTarget}
            onChange={(e) => setCatalogTarget(e.target.value as RuleTarget | '')}
            aria-label="Filter catalog by target"
            className="rounded-lg border border-default bg-surface px-3 py-1.5 text-sm"
          >
            <option value="">All targets</option>
            {RULE_TARGET_IDS.map((t) => <option key={t} value={t}>{RULE_TARGET_LABELS[t]}</option>)}
          </Select>
          <Select
            value={catalogSeverity}
            onChange={(e) => setCatalogSeverity(e.target.value as RuleSeverity | '')}
            aria-label="Filter catalog by severity"
            className="rounded-lg border border-default bg-surface px-3 py-1.5 text-sm"
          >
            <option value="">All severities</option>
            {RULE_SEVERITY_IDS.map((sv) => <option key={sv} value={sv}>{SEVERITY_CONFIG[sv].label}</option>)}
          </Select>
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-12">
          <LoadingSpinner label="Loading catalog" />
        </div>
      ) : loadError ? (
        <ErrorAlert message={loadError} onRetry={() => { void (tab === 'subscriptions' ? fetchSubscriptions() : fetchCatalog()); }} />
      ) : tab === 'subscriptions' && (
        <>
          {canSelect && selectedIds.size > 0 && (
            <div className="flex items-center gap-2 p-2 bg-info-bg rounded-lg">
              <span className="text-sm text-info-strong">{selectedIds.size} selected</span>
              <Button variant="success" size="xs" disabled={busy} onClick={() => send('activateAll', ...selectedIds)}>Activate all</Button>
              {canWrite && (
                <Button variant="secondary" size="xs" disabled={busy} onClick={() => send('deactivateAll', ...selectedIds)}>Deactivate all</Button>
              )}
            </div>
          )}
          {subscriptions.length === 0 ? (
            <TextEmptyState>
              <p>No subscriptions yet.</p>
              <Button variant="secondary" size="sm" onClick={() => setTab('catalog')} className="mt-3">
                Browse the catalog
              </Button>
            </TextEmptyState>
          ) : (
            <div className="space-y-2">
              {subscriptions.map(sub => (
                <div key={sub.id} className="rounded-lg border border-default bg-surface">
                  <div className="flex items-center justify-between p-3">
                    <div className="flex items-center gap-3">
                      {canSelect && (
                        <Checkbox
                          checked={selectedIds.has(sub.ruleId)}
                          aria-label={`Select ${sub.rule?.name || sub.ruleId}`}
                          onChange={() => toggleSelect(sub.ruleId)}
                        />
                      )}
                      <div>
                        <div className="text-sm font-medium text-fg">{sub.rule?.name || sub.ruleId}</div>
                        {sub.rule?.description && (
                          <div className="text-xs text-fg-muted truncate max-w-md">{sub.rule.description}</div>
                        )}
                      </div>
                      {sub.rule && (
                        <SeverityBadge severity={sub.rule.severity} />
                      )}
                      {sub.pinnedVersion && (
                        <StatusPill className="bg-purple-100 dark:bg-purple-900/30 text-purple-700 dark:text-purple-400">pinned</StatusPill>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      {/* Preview is a stateful toggle: indigo at rest while its panel is open, else muted+hover-indigo.
                          Both preview reads are POSTs, which a read-only session is refused. */}
                      <IconButton
                        restTone={previewId === sub.ruleId ? 'indigo' : undefined}
                        tone="indigo"
                        onClick={() => handlePreview(sub.ruleId)}
                        disabled={sessionReadOnly}
                        title={sessionReadOnly ? READ_ONLY_REASON : 'Preview impact'}
                        aria-label="Preview impact"
                      >
                        <Eye className="h-4 w-4" />
                      </IconButton>
                      {/* Activate is opt-in (`compliance:read`); Deactivate needs write.
                          A read-only session renders the toggle disabled. */}
                      {(!sub.isActive || !readOnly) && (
                        <IconButton
                          restTone={sub.isActive ? 'success' : 'default'}
                          onClick={() => send(sub.isActive ? 'deactivate' : 'activate', sub.ruleId)}
                          disabled={sessionReadOnly || busy}
                          title={sessionReadOnly ? READ_ONLY_REASON : sub.isActive ? 'Deactivate' : 'Activate'}
                          aria-label={sub.isActive ? 'Deactivate' : 'Activate'}
                        >
                          {sub.isActive ? <ToggleRight className="h-5 w-5" /> : <ToggleLeft className="h-5 w-5" />}
                        </IconButton>
                      )}
                      {canWrite && (
                        <>
                          <IconButton tone="primary" disabled={busy} onClick={() => send('clone', sub.ruleId)} title="Clone as an org-owned rule (one-shot copy, no upstream sync)" aria-label="Clone to org rule">
                            <Copy className="h-4 w-4" />
                          </IconButton>
                          {sub.pinnedVersion ? (
                            // Pinned: purple at rest (matches the "pinned" badge language).
                            <IconButton restTone="purple" disabled={busy} onClick={() => send('unpin', sub.ruleId)} title="Unpin version" aria-label="Unpin version">
                              <PinOff className="h-4 w-4" />
                            </IconButton>
                          ) : (
                            <IconButton tone="purple" disabled={busy} onClick={() => send('pin', sub.ruleId)} title="Pin to current version" aria-label="Pin to current version">
                              <Pin className="h-4 w-4" />
                            </IconButton>
                          )}
                          <IconButton tone="danger" disabled={busy} onClick={() => send('unsubscribe', sub.ruleId)} title="Unsubscribe" aria-label="Unsubscribe">
                            <span className="text-xs font-medium">&times;</span>
                          </IconButton>
                        </>
                      )}
                    </div>
                  </div>
                  {previewId === sub.ruleId && previewResult && (
                    <CheckResult result={previewResult} passed="Would pass" failed="Would fail" className="mx-3 mb-3" />
                  )}
                  {previewId === sub.ruleId && previewError && (
                    <ErrorAlert message={previewError} className="mx-3 mb-3" />
                  )}
                  {previewId === sub.ruleId && impactResult && (
                    <RuleImpactPanel impact={impactResult} className="mx-3 mb-3" />
                  )}
                </div>
              ))}
              {subsTotal > subsPage.limit && (
                <Pagination
                  pagination={subsPage.withTotal(subsTotal)}
                  onPageChange={subsPage.setOffset}
                  onPageSizeChange={subsPage.setLimit}
                />
              )}
            </div>
          )}
        </>
      )}

      {!loading && !loadError && tab === 'catalog' && (
        <div className="space-y-3">
          {catalog.length === 0 ? (
            <TextEmptyState>No published rules available.</TextEmptyState>
          ) : (
            <>
              {catalog.map(rule => {
                const setMeta = ruleSetMeta(rule.tags);
                // Locked = a set-tagged rule whose entitlement the org lacks.
                // Server-gated on subscribe/activate, so surface the paywall here
                // instead of sending the user on a 403 round-trip.
                const locked = setMeta !== null && !setGates[setMeta.feature].entitled;
                return (
                  <div key={rule.id} className="flex items-center justify-between p-3 rounded-lg border border-default bg-surface">
                    <div className="flex items-center gap-3">
                      <div>
                        <div className="text-sm font-medium text-fg">{rule.name}</div>
                        {rule.description && <div className="text-xs text-fg-muted truncate max-w-md">{rule.description}</div>}
                      </div>
                      <SeverityBadge severity={rule.severity} />
                      <StatusPill className="bg-surface-muted text-fg-muted">{rule.target}</StatusPill>
                      {setMeta && (
                        <span className="inline-flex items-center gap-1 text-xs font-medium rounded-full bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 px-2 py-0.5">
                          <Lock className="h-3 w-3" aria-hidden="true" /> {setMeta.label}
                        </span>
                      )}
                    </div>
                    {rule.subscribed ? (
                      <span className="text-xs text-success font-medium">Subscribed</span>
                    ) : locked ? (
                      <Link
                        href={setGates[setMeta.feature].upsellHref}
                        className="inline-flex items-center gap-1 text-xs font-medium text-fg-muted hover:text-brand whitespace-nowrap"
                        title={`This rule is part of the ${setMeta.label} Compliance library — unlock it in billing`}
                      >
                        <Lock className="h-3 w-3" aria-hidden="true" /> Requires {setMeta.label}
                      </Link>
                    ) : (
                      <Button variant="primary" size="xs" readOnly={sessionReadOnly} disabled={busy} onClick={() => send('subscribe', rule.id)}>
                        Subscribe
                      </Button>
                    )}
                  </div>
                );
              })}
              {catalogTotal > catalogPage.limit && (
                <Pagination
                  pagination={catalogPage.withTotal(catalogTotal)}
                  onPageChange={catalogPage.setOffset}
                  onPageSizeChange={catalogPage.setLimit}
                />
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
