// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { jest, describe, it, expect, beforeEach } from '@jest/globals';

const post = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const createSafeClient = jest.fn((_cfg: unknown) => ({ post }));
jest.unstable_mockModule('../src/services/http-client.js', () => ({ createSafeClient }));
jest.unstable_mockModule('../src/middleware/service-tokens.js', () => ({
  getServiceAuthHeader: (o: { serviceName: string; orgId: string }) => `Bearer ${o.serviceName}:${o.orgId}`,
}));

const { postSystemNotification, recallSystemNotifications, sendSystemNotification, SYSTEM_NOTIFY_PATH } = await import('../src/services/system-notification.js');

const N = { recipientOrgId: 'org-1', subject: 's', content: 'c' };

describe('sendSystemNotification', () => {
  beforeEach(() => { post.mockReset(); createSafeClient.mockClear(); });

  it('posts to the internal notify route with a service token scoped to the recipient', async () => {
    post.mockResolvedValue({ statusCode: 201, body: {} });
    await expect(sendSystemNotification(N, { serviceName: 'billing' })).resolves.toBe(true);
    expect(post).toHaveBeenCalledWith(SYSTEM_NOTIFY_PATH, N, { headers: { authorization: 'Bearer billing:org-1' } });
    expect(createSafeClient).toHaveBeenCalledWith({ host: 'message', port: 3000 });
  });

  it.each([[400], [403], [500]])('reports a %i refusal as not delivered', async (statusCode) => {
    post.mockResolvedValue({ statusCode, body: {} });
    await expect(sendSystemNotification(N)).resolves.toBe(false);
  });

  it('reports a 2xx as delivered even when its reply is not the contract\'s { id }', async () => {
    post.mockResolvedValue({ statusCode: 201, body: { data: { unexpected: true } } });
    await expect(sendSystemNotification(N)).resolves.toBe(true);
  });

  it('sends nothing (and reports not delivered) for a notification the contract rejects', async () => {
    await expect(sendSystemNotification({ ...N, recipientOrgId: '*' })).resolves.toBe(false);
    expect(post).not.toHaveBeenCalled();
  });

  it('reports an unreachable service or a thrown error as not delivered', async () => {
    post.mockResolvedValueOnce(null);
    await expect(sendSystemNotification(N)).resolves.toBe(false);
    post.mockRejectedValueOnce(new Error('boom'));
    await expect(sendSystemNotification(N)).resolves.toBe(false);
  });
});

describe('postSystemNotification', () => {
  beforeEach(() => { post.mockReset(); });

  it('answers the new message id, so the notice can be recalled later', async () => {
    post.mockResolvedValue({ statusCode: 201, body: { success: true, data: { id: 'm-1' } } });
    await expect(postSystemNotification(N)).resolves.toEqual({ delivered: true, id: 'm-1' });
  });

  it('answers no id for a refusal', async () => {
    post.mockResolvedValue({ statusCode: 500, body: {} });
    await expect(postSystemNotification(N)).resolves.toEqual({ delivered: false, id: null });
  });
});

describe('recallSystemNotifications', () => {
  beforeEach(() => { post.mockReset(); });
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  it('posts the ids in batches of 100, scoped to the recipient org, and sums the answers', async () => {
    post.mockResolvedValue({ statusCode: 200, body: { success: true, data: { recalled: 3 } } });
    const ids = Array.from({ length: 150 }, (_, i) => id(i));
    await expect(recallSystemNotifications('org-1', ids, { serviceName: 'billing' })).resolves.toBe(6);
    expect(post).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenNthCalledWith(1, '/messages/internal/offers/notices/recall',
      { recipientOrgId: 'org-1', ids: ids.slice(0, 100) }, { headers: { authorization: 'Bearer billing:org-1' } });
  });

  it('sends nothing for no ids, and never throws', async () => {
    await expect(recallSystemNotifications('org-1', [])).resolves.toBe(0);
    post.mockRejectedValue(new Error('down'));
    await expect(recallSystemNotifications('org-1', [id(1)])).resolves.toBe(0);
    expect(post).toHaveBeenCalledTimes(1);
  });
});
