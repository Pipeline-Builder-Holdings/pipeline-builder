// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** Every billing event type the service records has a readable label in Billing history. */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react';
import { apiFn } from './helpers/apiMock';

jest.mock('@/lib/api', () => require('./helpers/apiMock').apiMockModule());
jest.mock('@/hooks/useOrgHierarchy', () => require('./helpers/pageMocks').orgHierarchyModule());

import { mockOrgHierarchy } from './helpers/pageMocks';
import { BillingHistory } from '../src/components/billing/BillingHistory';

const source = readFileSync(resolve(__dirname, '../../api/billing/src/models/billing-event.ts'), 'utf8');
const list = /BILLING_EVENT_TYPES = \[([\s\S]*?)\] as const/.exec(source)?.[1] ?? '';
const TYPES = [...list.matchAll(/^\s*'([a-z_]+)',/gm)].map((m) => m[1]!);

it('names every recorded event type', async () => {
  expect(TYPES.length).toBeGreaterThan(15);
  mockOrgHierarchy();
  apiFn('listOwnBillingEvents').mockResolvedValue({ success: true, data: {
    events: TYPES.map((type, i) => ({ id: `e${i}`, orgId: 'org-1', type, details: {}, createdAt: '2026-11-01T00:00:00Z' })),
    total: TYPES.length,
  } });
  render(<BillingHistory fleetWide={false} />);
  expect(await screen.findByText('Payment failed')).toBeInTheDocument();
  expect(TYPES.filter((t) => screen.queryByText(t))).toEqual([]);
});
