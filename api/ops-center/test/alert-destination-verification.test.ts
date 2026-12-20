// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Email alert destinations are confirmed before they receive anything, test
 * sends are capped per destination, and webhook destinations are signed.
 *
 *  - create/update of an email target mails ONE confirmation link (platform's
 *    `alertVerify` leg); an active member's address is verified at once;
 *  - the public confirm endpoint consumes a single-use token;
 *  - `/test` answers 429 inside the per-destination minute and 409 for an
 *    unconfirmed address;
 *  - a webhook destination gets a signing secret shown once, and can rotate it.
 *
 * The service and platform client are spies; the controller and the token
 * helpers and the signing-secret encryption run for real.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { mockConfig } from './helpers/config-mock.js';
import { controllerHelperMock } from './helpers/controller-helper-mock.js';
import { featureQuotaMock } from './helpers/feature-quota-mock.js';
import { apiCoreMock } from './helpers/mock-api-core.js';

process.env.SECRET_ENCRYPTION_KEY ||= '0'.repeat(64);

const svc = {
  create: jest.fn<AnyFn>(),
  update: jest.fn<AnyFn>(),
  findById: jest.fn<AnyFn>(),
  confirmByTokenHash: jest.fn<AnyFn>(),
  sendTestNotification: jest.fn<AnyFn>(),
};
const sendAlertVerifyEmail = jest.fn<AnyFn>();
const claimCooldown = jest.fn<AnyFn>();
const recordAuditEvent = jest.fn<AnyFn>();

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  assertSafeUrl: async () => undefined,
}));
jest.unstable_mockModule('@pipeline-builder/pipeline-data', () => stubModule('@pipeline-builder/pipeline-data', {
  runWithTenantContext: (_ctx: unknown, fn: () => unknown) => fn(),
}));
jest.unstable_mockModule('../src/helpers/audit.js', () => ({ audit: jest.fn<AnyFn>(), recordAuditEvent }));
jest.unstable_mockModule('../src/helpers/controller-helper.js', () => controllerHelperMock());
class DestinationNotFoundError extends Error {}
jest.unstable_mockModule('../src/services/alert-destination-service.js', () => ({
  alertDestinationService: svc,
  DestinationNotFoundError,
  toApiDestination: (d: Record<string, unknown>) => ({ id: d.id, channel: d.channel, verifiedAt: d.verifiedAt ?? null }),
}));
jest.unstable_mockModule('../src/services/alert-delivery-status.js', () => ({ deliveryStatusesFor: jest.fn<AnyFn>() }));
jest.unstable_mockModule('../src/services/alert-relay.js', () => ({ relayWebhook: jest.fn<AnyFn>() }));
jest.unstable_mockModule('../src/services/platform-client.js', () => ({ sendAlertVerifyEmail }));
jest.unstable_mockModule('../src/utils/cooldown.js', () => ({ claimCooldown }));
jest.unstable_mockModule('../src/middleware/quota.js', () => featureQuotaMock({
  reserveFeatureQuota: jest.fn<AnyFn>(async () => ({ exceeded: false })),
  releaseFeatureQuota: jest.fn<AnyFn>(),
}));
jest.unstable_mockModule('../src/config/index.js', () => mockConfig({ app: { frontendUrl: 'https://pb.example' } }));

const ctl = await import('../src/controllers/alert-destinations.js');
const { hashToken } = await import('@pipeline-builder/api-core');

type Handler = (req: unknown, res: unknown) => Promise<void>;
const call = (h: unknown, req: unknown, res: unknown) => (h as Handler)(req, res);

function mockRes() {
  const res: any = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  res.setHeader = jest.fn();
  return res;
}
const user = { sub: 'u-1', organizationId: 'org-a', email: 'admin@acme.test', permissions: ['observability:write'] };
const body = (res: any) => res.json.mock.calls[0][0];

beforeEach(() => {
  jest.clearAllMocks();
  ctl.resetSendWindowsForTests();
  claimCooldown.mockResolvedValue({ status: 'won', release: async () => undefined });
  svc.create.mockImplementation(async (input: Record<string, unknown>) => ({ id: 'd-1', orgId: 'org-a', ...input }));
  svc.update.mockImplementation(async (id: string, input: Record<string, unknown>) => ({ id, orgId: 'org-a', channel: 'email', target: 'oncall@acme.test', ...input }));
});

describe('creating an email destination', () => {
  it('stores only a token HASH and mails ONE confirmation link to the address', async () => {
    sendAlertVerifyEmail.mockResolvedValue('sent');
    const res = mockRes();
    await call(ctl.createAlertDestination, { user, body: { channel: 'email', label: 'On-call', target: 'oncall@acme.test' } }, res);

    expect(res.status).toHaveBeenCalledWith(201);
    const stored = svc.create.mock.calls[0]![0] as { verifyTokenHash: string; verifyExpiresAt: Date; verifiedAt: null };
    expect(stored.verifiedAt).toBeNull();
    expect(stored.verifyTokenHash).toMatch(/^[0-9a-f]{64}$/);
    const mail = sendAlertVerifyEmail.mock.calls[0]![0] as { to: string; verifyUrl: string };
    expect(mail.to).toBe('oncall@acme.test');
    const token = new URL(mail.verifyUrl).searchParams.get('token')!;
    expect(mail.verifyUrl.startsWith('https://pb.example/alerts/confirm?token=')).toBe(true);
    expect(hashToken(token)).toBe(stored.verifyTokenHash);
    expect(body(res).data.verificationEmail).toBe('sent');
  });

  it('leaves a row unverified when its address changed while the member check ran', async () => {
    // A concurrent edit replaced the target (and the token) mid-request. Marking
    // the ROW verified by id then confirmed an address nobody had confirmed.
    sendAlertVerifyEmail.mockResolvedValue('member');
    svc.confirmByTokenHash.mockResolvedValue(null);
    const res = mockRes();
    await call(ctl.createAlertDestination, { user, body: { channel: 'email', label: 'Me', target: 'admin@acme.test' } }, res);

    expect(svc.update).not.toHaveBeenCalled();
    expect(body(res).data.destination.verifiedAt).toBeNull();
  });

  it('verifies an active member\'s address at once, sending nothing', async () => {
    sendAlertVerifyEmail.mockResolvedValue('member');
    svc.confirmByTokenHash.mockResolvedValue({ id: 'd-1', orgId: 'org-a', channel: 'email', verifiedAt: new Date() });
    const res = mockRes();
    await call(ctl.createAlertDestination, { user, body: { channel: 'email', label: 'Me', target: 'admin@acme.test' } }, res);

    const stored = svc.create.mock.calls[0]![0] as { verifyTokenHash: string };
    expect(svc.confirmByTokenHash).toHaveBeenCalledWith(stored.verifyTokenHash);
    expect(body(res).data.destination.verifiedAt).toBeInstanceOf(Date);
    expect(body(res).data.verificationEmail).toBe('member');
  });

  it('re-confirms when an update changes the address', async () => {
    svc.findById.mockResolvedValue({ id: 'd-1', orgId: 'org-a', channel: 'email', target: 'old@acme.test', verifiedAt: new Date() });
    sendAlertVerifyEmail.mockResolvedValue('sent');
    const res = mockRes();
    await call(ctl.updateAlertDestination, { user, params: { id: 'd-1' }, body: { target: 'new@acme.test' } }, res);

    const fields = svc.update.mock.calls[0]![1] as { verifiedAt: null; verifyTokenHash: string };
    expect(fields.verifiedAt).toBeNull();
    expect(fields.verifyTokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(sendAlertVerifyEmail).toHaveBeenCalledTimes(1);
  });

  it('does not re-confirm an update that leaves the address alone', async () => {
    svc.findById.mockResolvedValue({ id: 'd-1', orgId: 'org-a', channel: 'email', target: 'same@acme.test', verifiedAt: new Date() });
    const res = mockRes();
    await call(ctl.updateAlertDestination, { user, params: { id: 'd-1' }, body: { label: 'Renamed', target: 'same@acme.test' } }, res);
    expect(sendAlertVerifyEmail).not.toHaveBeenCalled();
    expect(svc.update.mock.calls[0]![1]).not.toHaveProperty('verifyTokenHash');
  });
});

describe('POST /alert-destinations/verify (public)', () => {
  const token = 'A'.repeat(43);

  it('consumes a valid token and audits for the destination\'s org', async () => {
    svc.confirmByTokenHash.mockResolvedValue({ id: 'd-1', orgId: 'org-a', channel: 'email', label: 'On-call' });
    const res = mockRes();
    await call(ctl.confirmAlertDestination, { body: { token } }, res);
    expect(svc.confirmByTokenHash).toHaveBeenCalledWith(hashToken(token));
    expect(res.status).toHaveBeenCalledWith(200);
    expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: 'alert.destination.verify', orgId: 'org-a', targetId: 'd-1' }));
  });

  it('answers 400 for an unknown, used or expired token, and for a malformed one without a lookup', async () => {
    svc.confirmByTokenHash.mockResolvedValue(null);
    const a = mockRes();
    await call(ctl.confirmAlertDestination, { body: { token } }, a);
    expect(a.status).toHaveBeenCalledWith(400);

    const b = mockRes();
    await call(ctl.confirmAlertDestination, { body: { token: 'short' } }, b);
    expect(b.status).toHaveBeenCalledWith(400);
    expect(svc.confirmByTokenHash).toHaveBeenCalledTimes(1);
  });
});

describe('POST /alert-destinations/:id/test', () => {
  it('answers 429 for a second test inside the per-destination minute', async () => {
    svc.sendTestNotification.mockResolvedValue({ delivered: true });
    claimCooldown.mockResolvedValueOnce({ status: 'won', release: async () => undefined }).mockResolvedValueOnce({ status: 'held' });
    const first = mockRes();
    await call(ctl.testAlertDestination, { user, params: { id: 'd-1' } }, first);
    expect(first.status).toHaveBeenCalledWith(200);

    const second = mockRes();
    await call(ctl.testAlertDestination, { user, params: { id: 'd-1' } }, second);
    expect(second.status).toHaveBeenCalledWith(429);
    expect(svc.sendTestNotification).toHaveBeenCalledTimes(1);
    expect(claimCooldown).toHaveBeenCalledWith('ops-center:alert-dest-test:org-a:d-1', 60);
  });

  it('keeps an in-process window when Redis is unavailable, rather than refusing every test', async () => {
    svc.sendTestNotification.mockResolvedValue({ delivered: true });
    claimCooldown.mockResolvedValue({ status: 'unavailable' });
    const first = mockRes();
    await call(ctl.testAlertDestination, { user, params: { id: 'd-2' } }, first);
    expect(first.status).toHaveBeenCalledWith(200);
    const second = mockRes();
    await call(ctl.testAlertDestination, { user, params: { id: 'd-2' } }, second);
    expect(second.status).toHaveBeenCalledWith(429);
  });

  it('does not let another org spend a destination\'s test window', async () => {
    claimCooldown.mockResolvedValue({ status: 'unavailable' });
    svc.sendTestNotification.mockRejectedValueOnce(new DestinationNotFoundError('d-9')).mockResolvedValue({ delivered: true });
    const probe = mockRes();
    await call(ctl.testAlertDestination, { user: { ...user, organizationId: 'org-b' }, params: { id: 'd-9' } }, probe);
    expect(probe.status).toHaveBeenCalledWith(404);

    const owner = mockRes();
    await call(ctl.testAlertDestination, { user, params: { id: 'd-9' } }, owner);
    expect(owner.status).toHaveBeenCalledWith(200);
  });

  it('answers 409 for an unconfirmed email address (nothing is sent)', async () => {
    svc.sendTestNotification.mockResolvedValue({ delivered: false, unverified: true, error: 'Email address not confirmed yet' });
    const res = mockRes();
    await call(ctl.testAlertDestination, { user, params: { id: 'd-3' } }, res);
    expect(res.status).toHaveBeenCalledWith(409);
  });
});

describe('resending a confirmation', () => {
  it('mails a fresh link to an unconfirmed address, once per minute', async () => {
    svc.findById.mockResolvedValue({ id: 'd-1', orgId: 'org-a', channel: 'email', target: 'oncall@acme.test', verifiedAt: null });
    sendAlertVerifyEmail.mockResolvedValue('sent');
    const res = mockRes();
    await call(ctl.resendAlertDestinationVerification, { user, params: { id: 'd-1' } }, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(sendAlertVerifyEmail).toHaveBeenCalledTimes(1);

    claimCooldown.mockResolvedValueOnce({ status: 'held' });
    const again = mockRes();
    await call(ctl.resendAlertDestinationVerification, { user, params: { id: 'd-1' } }, again);
    expect(again.status).toHaveBeenCalledWith(429);
    expect(sendAlertVerifyEmail).toHaveBeenCalledTimes(1);
  });

  it('refuses a confirmed address (409) and a non-email destination (400)', async () => {
    svc.findById.mockResolvedValueOnce({ id: 'd-1', orgId: 'org-a', channel: 'email', target: 'x@acme.test', verifiedAt: new Date() });
    const a = mockRes();
    await call(ctl.resendAlertDestinationVerification, { user, params: { id: 'd-1' } }, a);
    expect(a.status).toHaveBeenCalledWith(409);
    svc.findById.mockResolvedValueOnce({ id: 'd-2', orgId: 'org-a', channel: 'slack', target: 'https://hooks.slack.com/x' });
    const b = mockRes();
    await call(ctl.resendAlertDestinationVerification, { user, params: { id: 'd-2' } }, b);
    expect(b.status).toHaveBeenCalledWith(400);
    expect(sendAlertVerifyEmail).not.toHaveBeenCalled();
  });
});

describe('webhook signing secrets', () => {
  it('a new webhook destination gets a secret, stored encrypted and shown once', async () => {
    const res = mockRes();
    await call(ctl.createAlertDestination, { user, body: { channel: 'webhook', label: 'Hook', target: 'https://hooks.example.com/a' } }, res);
    const stored = svc.create.mock.calls[0]![0] as { signingSecret: string };
    expect(stored.signingSecret).toContain('aes-256-gcm-v1');
    expect(body(res).data.signingSecret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    expect(stored.signingSecret).not.toContain(body(res).data.signingSecret);
  });

  it('rotate replaces the secret of a webhook destination only', async () => {
    svc.findById.mockResolvedValueOnce({ id: 'd-1', orgId: 'org-a', channel: 'webhook', target: 'https://hooks.example.com/a', signingSecret: 'old' });
    svc.update.mockImplementationOnce(async (id: string, input: Record<string, unknown>) => ({ id, orgId: 'org-a', channel: 'webhook', ...input }));
    const res = mockRes();
    await call(ctl.rotateAlertDestinationSigningSecret, { user, params: { id: 'd-1' } }, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect((svc.update.mock.calls[0]![1] as { signingSecret: string }).signingSecret).toContain('aes-256-gcm-v1');
    expect(body(res).data.signingSecret).toMatch(/^whsec_/);

    svc.findById.mockResolvedValueOnce({ id: 'd-2', orgId: 'org-a', channel: 'email', target: 'x@acme.test' });
    const email = mockRes();
    await call(ctl.rotateAlertDestinationSigningSecret, { user, params: { id: 'd-2' } }, email);
    expect(email.status).toHaveBeenCalledWith(400);
  });
});
