// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * services/alert-relay.ts — the Alertmanager fan-out: one webhook, every org's
 * matching destinations. Pins the counting (delivered / skipped / failed), the
 * severity → destination tier mapping, the message each channel receives, and
 * that every REAL attempt (not a skip) records its outcome for the
 * destinations list — with the error CLASS (unknown channel, rejected,
 * timeout, unreachable), never the downstream detail.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { mockConfig } from './helpers/config-mock.js';

const findForDelivery = jest.fn<(orgId: string, tier: string) => Promise<unknown[]>>();
const recordDeliveryOutcome = jest.fn<(...a: unknown[]) => Promise<void>>(async () => undefined);
const deliver = jest.fn<(msg: any, target: any, signal: AbortSignal) => Promise<any>>();
const incCounter = jest.fn();

jest.unstable_mockModule('../src/config/index.js', () => mockConfig({ observability: { alertDeliveryTimeoutMs: 20 } }));
const deliveryTarget = jest.fn(async (d: any) => ({ value: d.target, orgId: d.orgId, ...(d.channel === 'webhook' ? { secret: `secret-of-${d.id}` } : {}) }));
jest.unstable_mockModule('../src/services/alert-destination-service.js', () => ({
  alertDestinationService: { findForDelivery: (o: string, t: string) => findForDelivery(o, t) },
  deliveryTarget: (d: unknown) => deliveryTarget(d),
}));
// No Redis: the delivery claims use their in-process window, reset per test.
jest.unstable_mockModule('../src/utils/redis-client.js', () => ({ getRedisClient: async () => undefined }));
jest.unstable_mockModule('../src/services/alert-delivery-status.js', () => ({ recordDeliveryOutcome: (...a: unknown[]) => recordDeliveryOutcome(...a) }));
jest.unstable_mockModule('../src/observability/metrics.js', () => ({ incCounter: (...a: unknown[]) => incCounter(...a) }));
const realChannels = await import('../src/services/notification-channels.js');
jest.unstable_mockModule('../src/services/notification-channels.js', () => ({
  ...realChannels,
  getNotificationChannel: (name: string) => (name === 'fax' ? null : { channel: name, deliver }),
}));

const { relayWebhook, RELAY_CONCURRENCY } = await import('../src/services/alert-relay.js');
const { resetLocalDeliveryClaims } = await import('../src/utils/delivery-claim.js');

const dest = (id: string, channel = 'slack') => ({ id, orgId: 'org-a', channel, target: 'https://hooks.test/x', label: id });
const alert = (labels: Record<string, string>, extra: Record<string, unknown> = {}) => ({
  status: 'firing' as const,
  labels,
  annotations: { summary: 'disk full', description: 'it is full' },
  startsAt: '2026-01-01T00:00:00Z',
  endsAt: '',
  fingerprint: 'fp-1',
  ...extra,
});
const payload = (...alerts: ReturnType<typeof alert>[]) => ({
  version: '4' as const,
  groupKey: 'g',
  status: 'firing' as const,
  receiver: 'ops-center-relay',
  groupLabels: {},
  commonLabels: {},
  commonAnnotations: {},
  alerts,
});

beforeEach(() => {
  findForDelivery.mockReset().mockResolvedValue([dest('d1')]);
  recordDeliveryOutcome.mockClear();
  deliver.mockReset().mockResolvedValue({ ok: true });
  incCounter.mockClear();
  resetLocalDeliveryClaims();
});

describe('relayWebhook', () => {
  it('skips an alert with no org_id, and an org with no matching destination', async () => {
    findForDelivery.mockResolvedValueOnce([]);
    const res = await relayWebhook(payload(alert({ alertname: 'A' }), alert({ alertname: 'B', org_id: 'org-a' })));
    expect(res).toEqual({ delivered: 0, skipped: 2, failed: 0 });
    expect(deliver).not.toHaveBeenCalled();
  });

  it('skips a malformed alert (no labels/annotations objects) instead of aborting the batch', async () => {
    // A throw here 500s the webhook, so Alertmanager re-sends the WHOLE group
    // and the alerts already delivered before the bad one go out twice.
    const bad = { status: 'firing', startsAt: '', endsAt: '' } as unknown as ReturnType<typeof alert>;
    const noAnnotations = { ...alert({ org_id: 'org-a', alertname: 'NoAnn' }, { fingerprint: 'fp-2' }), annotations: undefined } as unknown as ReturnType<typeof alert>;
    const res = await relayWebhook(payload(alert({ org_id: 'org-a' }), bad, noAnnotations));
    expect(res).toEqual({ delivered: 2, skipped: 1, failed: 0 });
    expect(deliver.mock.calls[1]![0]).toMatchObject({ title: 'NoAnn', summary: '' });
  });

  it('treats a non-string org_id label as absent — never a lookup keyed on an object', async () => {
    const odd = alert({ alertname: 'Odd' });
    (odd.labels as Record<string, unknown>).org_id = { $ne: null };
    const res = await relayWebhook(payload(odd));
    expect(res).toEqual({ delivered: 0, skipped: 1, failed: 0 });
    expect(findForDelivery).not.toHaveBeenCalled();
  });

  it('routes critical to the critical tier and anything else to warning', async () => {
    await relayWebhook(payload(alert({ org_id: 'org-a', severity: 'critical' }), alert({ org_id: 'org-a', severity: 'info' })));
    expect(findForDelivery.mock.calls.map((c) => c[1])).toEqual(['critical', 'warning']);
  });

  it('delivers the rendered alert to each destination and records the success', async () => {
    findForDelivery.mockResolvedValue([dest('d1'), dest('d2', 'webhook')]);
    const res = await relayWebhook(payload(alert({ org_id: 'org-a', alertname: 'DiskFull', severity: 'critical' })));
    expect(res).toEqual({ delivered: 2, skipped: 0, failed: 0 });
    const [msg, target] = deliver.mock.calls[0]!;
    expect(msg).toMatchObject({ recipientOrgId: 'org-a', subject: '[CRITICAL] DiskFull', priority: 'urgent', dedupeKey: 'fp-1:firing:2026-01-01T00:00:00Z', messageType: 'announcement' });
    expect(target).toEqual({ value: 'https://hooks.test/x', orgId: 'org-a' });
    // The webhook destination is signed with its own secret.
    expect(deliver.mock.calls[1]![1]).toEqual({ value: 'https://hooks.test/x', orgId: 'org-a', secret: 'secret-of-d2' });
    expect(recordDeliveryOutcome).toHaveBeenCalledWith(expect.objectContaining({ id: 'd1' }), { ok: true });
    expect(incCounter).toHaveBeenCalledWith('alert_notification_delivery', { channel: 'slack', result: 'delivered' });
  });

  it('dedupes per status, so the RESOLVED email for an alert is not swallowed as a retry of its FIRING one', async () => {
    // Alertmanager keeps one fingerprint for an alert's whole life; keyed on it
    // alone, the email channel's dedupe window suppressed the "resolved" mail
    // sent within ALERT_DELIVERY_DEDUPE_TTL_MS of the "firing" one.
    await relayWebhook(payload(alert({ org_id: 'org-a' }), alert({ org_id: 'org-a' }, { status: 'resolved' })));
    expect(deliver.mock.calls.map((c) => c[0].dedupeKey)).toEqual(['fp-1:firing:2026-01-01T00:00:00Z', 'fp-1:resolved:2026-01-01T00:00:00Z']);
  });

  it('delivers a re-fire after a resolve inside the window: a new episode has a new startsAt', async () => {
    await relayWebhook(payload(alert({ org_id: 'org-a' })));
    await relayWebhook(payload(alert({ org_id: 'org-a' }, { status: 'resolved' })));
    await relayWebhook(payload(alert({ org_id: 'org-a' }, { startsAt: '2026-01-01T00:07:00Z' })));
    expect(deliver).toHaveBeenCalledTimes(3);
    expect(deliver.mock.calls[2]![0].dedupeKey).toBe('fp-1:firing:2026-01-01T00:07:00Z');
  });

  it('a retried group delivers only what failed — no duplicate on any channel', async () => {
    findForDelivery.mockResolvedValue([dest('d1'), dest('d2', 'webhook')]);
    deliver.mockImplementation(async (_m, t) => (t.secret ? { ok: false, code: 503 } : { ok: true }));
    const first = await relayWebhook(payload(alert({ org_id: 'org-a' })));
    expect(first).toEqual({ delivered: 1, skipped: 0, failed: 1 });

    deliver.mockReset().mockResolvedValue({ ok: true });
    const retry = await relayWebhook(payload(alert({ org_id: 'org-a' })));
    expect(retry).toEqual({ delivered: 1, skipped: 1, failed: 0 });
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(deliver.mock.calls[0]![1]).toMatchObject({ secret: 'secret-of-d2' });
  });

  it('delivers at most RELAY_CONCURRENCY at once, and all of them', async () => {
    findForDelivery.mockResolvedValue(Array.from({ length: 20 }, (_, i) => dest(`d${i}`)));
    let inFlight = 0;
    let peak = 0;
    deliver.mockImplementation(async () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 2));
      inFlight--;
      return { ok: true };
    });
    const res = await relayWebhook(payload(alert({ org_id: 'org-a' })));
    expect(res.delivered).toBe(20);
    expect(peak).toBe(RELAY_CONCURRENCY);
  });

  it('leaves the dedupe key unset when Alertmanager sends no fingerprint', async () => {
    await relayWebhook(payload(alert({ org_id: 'org-a' }, { fingerprint: undefined })));
    expect(deliver.mock.calls[0]![0].dedupeKey).toBeUndefined();
  });

  it('defaults the title when the alert has no alertname', async () => {
    await relayWebhook(payload(alert({ org_id: 'org-a' }, { annotations: {} })));
    expect(deliver.mock.calls[0]![0]).toMatchObject({ title: 'Alert', summary: '' });
  });

  it('counts a skip without recording it, and a non-ok as rejected', async () => {
    deliver.mockResolvedValueOnce({ ok: false, skipped: true, error: 'email-disabled' });
    deliver.mockResolvedValueOnce({ ok: false, code: 'HTTP_500', error: 'nope' });
    findForDelivery.mockResolvedValue([dest('d1'), dest('d2')]);
    const res = await relayWebhook(payload(alert({ org_id: 'org-a' })));
    expect(res).toEqual({ delivered: 0, skipped: 1, failed: 1 });
    expect(recordDeliveryOutcome).toHaveBeenCalledTimes(1);
    expect(recordDeliveryOutcome).toHaveBeenCalledWith(expect.objectContaining({ id: 'd2' }), { ok: false, kind: 'rejected' });
  });

  it('records an unknown channel, a timeout and a transport failure by class', async () => {
    findForDelivery.mockResolvedValue([dest('d-fax', 'fax'), dest('d-slow'), dest('d-down')]);
    deliver
      .mockImplementationOnce((_m, _t, signal) => new Promise((_r, reject) => {
        signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      }))
      .mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const res = await relayWebhook(payload(alert({ org_id: 'org-a' })));
    expect(res).toEqual({ delivered: 0, skipped: 0, failed: 3 });
    // Concurrent: the outcomes arrive in completion order.
    expect(recordDeliveryOutcome.mock.calls.map((c) => c[1])).toEqual(expect.arrayContaining([
      { ok: false, kind: 'unknown-channel' },
      { ok: false, kind: 'timeout' },
      { ok: false, kind: 'unreachable' },
    ]));
    expect(recordDeliveryOutcome).toHaveBeenCalledTimes(3);
  });

  it('counts a destination lookup failure and a delivery that throws past its own handler', async () => {
    findForDelivery.mockRejectedValueOnce(new Error('db down'));
    recordDeliveryOutcome.mockRejectedValueOnce(new Error('never throws in prod'));
    const res = await relayWebhook(payload(alert({ org_id: 'org-a' }), alert({ org_id: 'org-a' })));
    expect(res).toEqual({ delivered: 0, skipped: 0, failed: 2 });
  });
});
