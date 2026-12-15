// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Billing takes back the inbox notice of an offer it withdrew or expired
 * (`POST /messages/internal/offers/notices/recall`). Only SYSTEM notifications
 * addressed to the named org can go: the predicate the delete runs is the
 * whole safety of the route, so it is rendered and asserted.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';
import type { SQL } from 'drizzle-orm';
import { PgDialect, pgTable, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import { apiCoreMock } from './helpers/mock-api-core.js';

const deleted: { where?: SQL } = {};
let returning: Array<{ id: string; orgId: string; recipientOrgId: string }> = [];
const mockInvalidate = jest.fn<AnyFn>(async () => undefined);
jest.unstable_mockModule('../src/services/message-service.js', () => ({ messageService: { invalidateRemovedMessages: mockInvalidate } }));
jest.unstable_mockModule('../src/helpers/offers-sentiment.js', () => ({ frustrationSignalFor: jest.fn() }));
jest.unstable_mockModule('@pipeline-builder/pipeline-data', () => stubModule('@pipeline-builder/pipeline-data', {
  runWithTenantContext: (_ctx: unknown, fn: () => unknown) => fn(),
  withTenantTx: (fn: (tx: unknown) => unknown) => fn({
    delete: () => ({ where: (w: SQL) => { deleted.where = w; return { returning: async () => returning }; } }),
  }),
  schema: {
    message: pgTable('messages', {
      id: uuid('id'),
      orgId: varchar('org_id'),
      createdBy: text('created_by'),
      channel: varchar('channel'),
      threadId: uuid('thread_id'),
      recipientOrgId: varchar('recipient_org_id'),
      createdAt: timestamp('created_at'),
    }),
  },
}));
const mockRecordAudit = jest.fn<AnyFn>();
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  recordAudit: mockRecordAudit,
  requireAuth: (_req: any, _res: any, next: any) => next(),
  sendSuccess: (res: any, status: number, data: unknown) => { res.status(status).json({ success: true, data }); return res; },
  sendError: (res: any, status: number, message: string) => { res.status(status).json({ success: false, message }); return res; },
  sendBadRequest: (res: any, message: string) => { res.status(400).json({ success: false, message }); return res; },
}));

const { createInternalOffersRoutes } = await import('../src/routes/internal-offers.js');

function makeRes() {
  const res: any = {};
  res.status = jest.fn<AnyFn>().mockReturnValue(res);
  res.json = jest.fn<AnyFn>().mockReturnValue(res);
  return res;
}
function handler() {
  const router: any = createInternalOffersRoutes();
  const layer = router.stack.find((l: any) => l.route?.path === '/internal/offers/notices/recall');
  const stack = layer.route.stack;
  return stack[stack.length - 1].handle;
}
const ID = '00000000-0000-4000-8000-000000000001';

beforeEach(() => { jest.clearAllMocks(); returning = []; delete deleted.where; });

describe('POST /messages/internal/offers/notices/recall', () => {
  it('deletes only unreplied SYSTEM notifications addressed to the named org', async () => {
    returning = [{ id: ID, orgId: '000000000000000000000001', recipientOrgId: 'org-1' }];
    const res = makeRes();
    await handler()({ user: { principalType: 'service', sub: 'service:billing' }, body: { recipientOrgId: 'ORG-1', ids: [ID] } }, res);
    const q = new PgDialect().sqlToQuery(deleted.where!);
    expect(q.sql).toContain('"messages"."org_id" =');
    expect(q.sql).toContain('"messages"."created_by" =');
    expect(q.sql).toContain('"messages"."channel" =');
    expect(q.sql).toContain('"messages"."recipient_org_id" =');
    expect(q.sql).toContain('"messages"."thread_id" is null');
    expect(q.sql).toContain('NOT EXISTS');
    expect(q.params).toEqual(expect.arrayContaining(['org-1', 'notifications', ID]));
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { recalled: 1 } });
    expect(mockInvalidate).toHaveBeenCalledWith(returning);
    expect(mockRecordAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'message.notify.recalled', affectedOrgId: 'org-1', details: expect.objectContaining({ requested: 1, recalled: 1 }),
    }));
  });

  it('400s a body that is not the contract (no ids, a non-uuid, unknown keys)', async () => {
    for (const body of [{ recipientOrgId: 'org-1', ids: [] }, { recipientOrgId: 'org-1', ids: ['x'] }, { recipientOrgId: 'org-1', ids: [ID], all: true }]) {
      const res = makeRes();
      await handler()({ body }, res);
      expect(res.status).toHaveBeenCalledWith(400);
    }
    expect(deleted.where).toBeUndefined();
  });
});
