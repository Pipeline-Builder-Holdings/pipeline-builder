// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, AlertOctagon, Info, X } from 'lucide-react';
import { formatQuotaAmount, quotaAccrual } from '@pipeline-builder/api-core/quota-catalog';
import api from '@/lib/api';
import { useAuth } from '@/hooks/useAuth';
import { usePolling } from '@/hooks/usePolling';
import { useNotificationPrefs } from '@/lib/notification-prefs';
import { highestPressure, QUOTA_TYPE_LABEL, type QuotaPressure, type QuotaPressureLevel } from '@/lib/quota-pressure';
import type { OrgQuotaResponse } from '@/types';
import { useUnmountedRef } from '@/hooks/useUnmountedRef';
import { config } from '@/lib/config';
import { sameOriginPath } from '@/lib/same-origin';
import { STORAGE_CLEANUP_HREF } from '@/lib/storage-cleanup';
import { formatDateTime } from '@/lib/format';
import { USAGE_BILLING_HREF, USAGE_QUOTAS_HREF } from '@/lib/tabbed-pages';

const DISMISS_KEY = 'quotaBannerDismissed';

/**
 * Storage is the quota an org can lower itself, by cleaning up, so a storage
 * notice also links to the Storage & cleanup overview.
 */
function FreeUpStorageLink() {
  return (
    <Link href={STORAGE_CLEANUP_HREF} className="font-medium underline underline-offset-2 hover:no-underline">
      Free up storage
    </Link>
  );
}

/** Whether a quota counts what exists now. Nothing about it resets, so a notice must not say that waiting helps. */
function isStock(type: string | undefined): boolean {
  return type !== undefined && quotaAccrual(type) === 'stock';
}

/**
 * "this 3-day period" — the period of the quota being described, which is PER
 * TYPE: the global window for every flow quota but `cpuCredits`, which is
 * monthly — never the org-level figure, which would describe a monthly limit
 * as a three-day one.
 *
 * A monthly window reads as "monthly" rather than "30-day", because the phrase
 * is what tells a reader this dimension does not share the others'.
 *
 * A stock quota (storage, dashboards, rules) has no period to name.
 */
function periodPhrase({ type, periodDays }: QuotaPressure): string {
  if (isStock(type)) return 'its limit';
  if (!periodDays) return 'this period\'s limit';
  if (periodDays >= 28 && periodDays <= 31) return 'this month\'s limit';
  return `this ${periodDays}-day period's limit`;
}

interface BannerStyle {
  /** Container classes for background + border. */
  container: string;
  /** Icon component. */
  Icon: typeof Info;
  /** CTA copy. */
  cta: string;
  /** CTA href. */
  href: string;
  /** The notice, for the most pressured quota and ITS period. */
  message: (p: QuotaPressure) => string;
}

const STYLES: Record<Exclude<QuotaPressureLevel, 'none'>, BannerStyle> = {
  info: {
    container: 'bg-warning-bg border-warning-border text-warning-strong',
    Icon: Info,
    cta: 'View quotas',
    href: USAGE_QUOTAS_HREF,
    message: (p) => `${p.label} usage at ${p.percent}% of ${periodPhrase(p)}.`,
  },
  warning: {
    container: 'bg-warning-bg border-warning-border text-warning-strong',
    Icon: AlertTriangle,
    cta: 'Upgrade tier',
    href: USAGE_BILLING_HREF,
    message: (p) => `${p.label} usage at ${p.percent}% — you'll hit the limit soon.`,
  },
  critical: {
    container: 'bg-danger-bg border-danger-border text-danger-strong',
    Icon: AlertOctagon,
    cta: 'Upgrade tier',
    href: USAGE_BILLING_HREF,
    message: (p) => `${p.label} quota exceeded (${p.percent}%). New requests will be rejected until ${isStock(p.type) ? 'usage drops or the limit is raised' : 'reset'}.`,
  },
};

/**
 * The session-storage key a dismissal is recorded under: per org, per period
 * (the apiCalls reset time marks the global window) and per pressure LEVEL. The
 * level is what makes a dismissal answer the notice that was showing — closing
 * "approaching the limit" must not also hide "exceeded" when usage crosses it
 * later in the same period.
 */
function dismissKey(quota: OrgQuotaResponse, level: QuotaPressureLevel): string {
  const reset = quota.quotas.apiCalls?.resetAt ?? '';
  return `${DISMISS_KEY}:${quota.orgId}:${reset}:${level}`;
}

function isDismissed(key: string): boolean {
  try { return sessionStorage.getItem(key) === '1'; } catch { return false; /* sessionStorage may be unavailable */ }
}

interface QuotaBannerProps {
  /** Extra classes appended to the root container. */
  className?: string;
}

export function QuotaBanner({ className = '' }: QuotaBannerProps = {}) {
  const [quota, setQuota] = useState<OrgQuotaResponse | null>(null);
  // The keys dismissed while mounted — sessionStorage is the record,
  // this is what re-renders the banner away on click.
  const [dismissedKeys, setDismissedKeys] = useState<ReadonlySet<string>>(() => new Set());

  const unmountedRef = useUnmountedRef();

  const refresh = useCallback(async () => {
    try {
      const result = await api.getOwnQuotas();
      if (unmountedRef.current) return;
      setQuota(result.data?.quota ?? null);
    } catch {
      // Quota service unavailable — render nothing.
    }
  }, [unmountedRef]);
  // Background tabs skip the poll (the data would be stale anyway) and catch up
  // as soon as the tab is visible again.
  usePolling(refresh, config.dashboardRefreshMs, { pauseWhenHidden: true });

  const { user } = useAuth();
  const { muteQuotaWarnings } = useNotificationPrefs(user?.id, user?.organizationId);

  const pressure = highestPressure(quota);
  if (pressure.level === 'none' || !quota) return null;
  const key = dismissKey(quota, pressure.level);
  if (dismissedKeys.has(key) || isDismissed(key)) return null;
  // Muting silences approaching-limit notices only; an exceeded limit means
  // requests are being rejected, which the user needs to see.
  if (muteQuotaWarnings && pressure.level !== 'critical') return null;

  const style = STYLES[pressure.level];
  const { Icon } = style;

  return (
    <div className={`flex items-center gap-3 border-b px-4 py-2 text-sm ${style.container} ${className}`} role="alert">
      <Icon className="h-4 w-4 flex-shrink-0" aria-hidden="true" />
      <span className="flex-1">{style.message(pressure)}</span>
      {pressure.type === 'storageBytes' && <FreeUpStorageLink />}
      <Link
        href={style.href}
        className="font-medium underline underline-offset-2 hover:no-underline"
      >
        {style.cta}
      </Link>
      <button
        type="button"
        onClick={() => {
          try { sessionStorage.setItem(key, '1'); } catch { /* sessionStorage may be unavailable */ }
          setDismissedKeys((prev) => new Set(prev).add(key));
        }}
        className="rounded p-1 hover:bg-black/10 dark:hover:bg-white/10"
        aria-label="Dismiss quota notice"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}

/** What a 429 QUOTA_EXCEEDED told us (the `quota-exceeded` window event's detail). */
export interface QuotaExceededDetail {
  message: string;
  quotaType?: string;
  limit?: number;
  used?: number;
  resetAt?: string;
  upgradeUrl?: string;
}

/**
 * Global notice for a refused request: ANY call the api client sees come back
 * 429 `QUOTA_EXCEEDED` dispatches `quota-exceeded`, and this renders which quota
 * ran out, when it resets and the upgrade link — on every page. The page's own toast still
 * carries the server's sentence; this is the persistent, actionable copy.
 */
export function QuotaExceededNotice({ className = '' }: { className?: string } = {}) {
  const [detail, setDetail] = useState<QuotaExceededDetail | null>(null);
  useEffect(() => {
    const handler = (e: Event) => setDetail((e as CustomEvent<QuotaExceededDetail>).detail ?? null);
    window.addEventListener('quota-exceeded', handler);
    return () => window.removeEventListener('quota-exceeded', handler);
  }, []);
  if (!detail) return null;

  const resetMs = detail.resetAt ? Date.parse(detail.resetAt) : NaN;
  // Same-origin paths only: the body is server data, and a link is a link.
  const upgradeHref = sameOriginPath(detail.upgradeUrl) ?? STYLES.critical.href;
  const label = detail.quotaType && detail.quotaType in QUOTA_TYPE_LABEL
    ? QUOTA_TYPE_LABEL[detail.quotaType as keyof typeof QUOTA_TYPE_LABEL]
    : detail.quotaType;
  return (
    <div className={`flex items-center gap-3 border-b px-4 py-2 text-sm ${STYLES.critical.container} ${className}`} role="alert">
      <AlertOctagon className="h-4 w-4 flex-shrink-0" aria-hidden="true" />
      <span className="flex-1">
        {label ? <strong className="font-medium">{label} quota reached. </strong> : null}
        {isStock(detail.quotaType)
          ? 'New requests will be rejected until usage drops or the limit is raised.'
          : Number.isFinite(resetMs)
            ? <>Resets {formatDateTime(resetMs)}.</>
            : detail.message}
        {typeof detail.used === 'number' && typeof detail.limit === 'number'
          ? <span className="tabular-nums"> ({formatQuotaAmount(detail.quotaType ?? '', detail.used)} / {formatQuotaAmount(detail.quotaType ?? '', detail.limit)})</span>
          : null}
      </span>
      <Link href={STYLES.info.href} className="font-medium underline underline-offset-2 hover:no-underline">
        What used it
      </Link>
      {detail.quotaType === 'storageBytes' && <FreeUpStorageLink />}
      <Link href={upgradeHref} className="font-medium underline underline-offset-2 hover:no-underline">
        {STYLES.critical.cta}
      </Link>
      <button
        type="button"
        onClick={() => setDetail(null)}
        className="rounded p-1 hover:bg-black/10 dark:hover:bg-white/10"
        aria-label="Dismiss quota notice"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}
