// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { Receipt } from 'lucide-react';
import api from '@/lib/api';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { RelativeTime } from '@/components/ui/RelativeTime';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { Pagination } from '@/components/ui/Pagination';
import { RetryError } from '@/components/ui/RetryError';
import { useFetch } from '@/hooks/useFetch';
import { usePagination } from '@/hooks/usePagination';
import { formatError } from '@/lib/constants';
import { formatCents } from '@/lib/format';
import { useBillingCurrency } from '@/hooks/usePlans';
import { useOrgHierarchy } from '@/hooks/useOrgHierarchy';
import type { BadgeColor } from '@/components/ui/Badge';
import type { BillingEvent } from '@/types';

/**
 * Human label and colour for a billing event type.
 *
 * The type rendered raw (`discount_floor_clamped`) is readable by whoever wrote
 * the backend and nobody else, and every type looked identical — so the two
 * events that mean "a credit was reduced or refused" sat in a blue badge beside
 * the routine ones. An unlisted type falls back to its raw id, so a new backend
 * event still reads rather than rendering blank.
 */
const EVENT_LABELS: Record<string, { label: string; color: BadgeColor }> = {
  subscription_created: { label: 'Subscription started', color: 'green' },
  subscription_updated: { label: 'Subscription updated', color: 'blue' },
  subscription_canceled: { label: 'Subscription canceled', color: 'gray' },
  subscription_reactivated: { label: 'Subscription reactivated', color: 'green' },
  plan_changed: { label: 'Plan changed', color: 'blue' },
  interval_changed: { label: 'Billing interval changed', color: 'blue' },
  payment_succeeded: { label: 'Payment succeeded', color: 'green' },
  payment_failed: { label: 'Payment failed', color: 'red' },
  credit_applied: { label: 'Credit applied', color: 'green' },
  credit_consumed: { label: 'Credit consumed', color: 'blue' },
  credit_exhausted: { label: 'Credit exhausted', color: 'gray' },
  discount_generated: { label: 'Discount minted', color: 'blue' },
  discount_issued: { label: 'Code issued', color: 'blue' },
  discount_applied: { label: 'Discount applied', color: 'green' },
  discount_removed: { label: 'Discount removed', color: 'gray' },
  discount_expired: { label: 'Discount expired', color: 'gray' },
  discount_revoked: { label: 'Discount revoked', color: 'red' },
  // The two that say a credit did NOT land in full. Called out in yellow
  // because this is the line support needs when a customer asks why their
  // discount got smaller.
  discount_floor_clamped: { label: 'Discount reduced (discount floor)', color: 'yellow' },
  promotion_floor_refused: { label: 'Promotion refused (discount floor)', color: 'yellow' },
  promotion_granted: { label: 'Promotion granted', color: 'green' },
  promotion_clawback: { label: 'Promotion reversed', color: 'yellow' },
  combo_expired: { label: 'Bundle combo expired', color: 'gray' },
};

/**
 * How each `details` key of a billing event reads, by key — the same key means
 * the same thing on every event type (`cents` is the amount on a credit and on
 * a promotion). Amounts are minor units in the deployment's billing currency.
 * A key not listed here is shown as a compact `key: value`, so a new backend
 * field is visible rather than dropped.
 */
type DetailFormatter = (details: Record<string, unknown>, money: (c: number) => string) => string | null;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' || typeof v === 'number' ? String(v) : null);

const DETAIL_FORMATTERS: ReadonlyArray<{ keys: readonly string[]; format: DetailFormatter }> = [
  { keys: ['cents'], format: (d, m) => (num(d.cents) === null ? null : `Amount ${m(num(d.cents)!)}`) },
  {
    keys: ['grantedCents', 'wantedCents'],
    format: (d, m) => (num(d.grantedCents) === null || num(d.wantedCents) === null
      ? null : `Granted ${m(num(d.grantedCents)!)} of ${m(num(d.wantedCents)!)}`),
  },
  { keys: ['consumedCents'], format: (d, m) => (num(d.consumedCents) === null ? null : `Consumed ${m(num(d.consumedCents)!)}`) },
  { keys: ['previousCents'], format: (d, m) => (num(d.previousCents) === null ? null : `Balance before ${m(num(d.previousCents)!)}`) },
  { keys: ['budgetCents'], format: (d, m) => (num(d.budgetCents) === null ? null : `Budget ${m(num(d.budgetCents)!)}`) },
  { keys: ['discountId'], format: (d) => (str(d.discountId) ? `Discount ${str(d.discountId)}` : null) },
  { keys: ['promotionId'], format: (d) => (str(d.promotionId) ? `Promotion ${str(d.promotionId)}` : null) },
  { keys: ['campaign'], format: (d) => (str(d.campaign) ? `Campaign ${str(d.campaign)}` : null) },
  { keys: ['comboId'], format: (d) => (str(d.comboId) ? `Combo ${str(d.comboId)}` : null) },
  {
    keys: ['value', 'unit'],
    format: (d, m) => {
      const value = num(d.value);
      if (value === null) return null;
      return d.unit === 'percent' ? `${value}% off` : d.unit === 'dollar' ? `${m(value)} off` : `Value ${value}${d.unit ? ` ${str(d.unit)}` : ''}`;
    },
  },
  { keys: ['periodKey'], format: (d) => (str(d.periodKey) ? `Period ${str(d.periodKey)}` : null) },
  { keys: ['reason'], format: (d) => (str(d.reason) ? `Reason ${str(d.reason)?.replace(/_/g, ' ')}` : null) },
];

/** One event's details as short phrases, in a stable order. */
function describeEventDetails(details: Record<string, unknown> | undefined, currency: string): string[] {
  if (!details) return [];
  const money = (c: number) => formatCents(c, currency);
  const used = new Set<string>();
  const out: string[] = [];
  for (const { keys, format } of DETAIL_FORMATTERS) {
    if (!keys.some((k) => k in details)) continue;
    const text = format(details, money);
    if (text) {
      out.push(text);
      keys.forEach((k) => used.add(k));
    }
  }
  for (const [k, v] of Object.entries(details)) {
    if (used.has(k) || v === null || v === undefined || v === '') continue;
    out.push(`${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`);
  }
  return out;
}

interface BillingHistoryProps {
  /** Read the fleet-wide feed (`/admin/events`, with the org column). That route
   *  is `requireSystemOrgPermission('subscriptions:read')`, so pass true only when
   *  the ACTIVE org is the system org and the viewer holds that permission. */
  fleetWide: boolean;
}

/** Billing history events, paged on the server. A system-org operator sees the
 *  fleet-wide feed; everyone else — a Super Admin acting in a customer org
 *  included — sees that account's OWN events via `/events` (billing:read)
 *  rather than a 403 off the admin route.
 *  Loaded when the History tab mounts — choosing the tab is the demand. */
export function BillingHistory({ fleetWide }: BillingHistoryProps) {
  const page = usePagination();
  const currency = useBillingCurrency();
  // Names the orgs the session knows (the viewer's own account); any other
  // org in the fleet-wide feed falls back to its id.
  const { teamName } = useOrgHierarchy();

  const { data, loading, error, refetch } = useFetch(async (signal) => {
    const query = { offset: page.offset, limit: page.limit };
    const res = fleetWide
      ? await api.listBillingEvents(query, { signal })
      : await api.listOwnBillingEvents(query, { signal });
    return { events: res.data?.events ?? [], total: res.data?.total ?? 0 };
  }, [fleetWide, page.offset, page.limit], { keepPreviousData: true });

  const columns: Column<BillingEvent>[] = [
    { id: 'when', header: 'When', render: (evt) => <RelativeTime value={evt.createdAt} /> },
    {
      id: 'type',
      header: 'Type',
      render: (evt) => {
        const known = EVENT_LABELS[evt.type];
        return <Badge color={known?.color ?? 'blue'}>{known?.label ?? evt.type}</Badge>;
      },
    },
    {
      id: 'details',
      header: 'Details',
      cellClassName: 'text-xs text-fg-muted',
      render: (evt) => {
        const parts = describeEventDetails(evt.details, currency);
        return parts.length > 0 ? parts.join(' · ') : '—';
      },
    },
    ...(fleetWide
      ? [{
          id: 'org',
          header: 'Organization',
          cellClassName: 'text-xs text-fg-muted',
          render: (evt: BillingEvent) => {
            const name = teamName(evt.orgId);
            return name === evt.orgId ? <span className="font-mono">{evt.orgId}</span> : name;
          },
        }]
      : []),
  ];

  return (
    <div className="mt-8">
      <div className="flex items-center justify-between mb-4">
        <h2 className="h2">Billing history</h2>
      </div>
      {error ? (
        <RetryError message={formatError(error, 'Failed to load billing events')} onRetry={refetch} />
      ) : (
        <>
          <Card className="overflow-hidden">
            <DataTable
              data={data?.events ?? []}
              columns={columns}
              isLoading={loading && !data}
              getRowKey={(evt) => evt.id}
              emptyState={{
                icon: Receipt,
                title: 'No billing activity yet',
                description: 'Credits, discounts and promotions applied to this account will be listed here.',
              }}
            />
          </Card>
          {!!data && data.total > page.limit && (
            <Pagination
              pagination={page.withTotal(data.total)}
              onPageChange={page.setOffset}
              onPageSizeChange={page.setLimit}
            />
          )}
        </>
      )}
    </div>
  );
}
