// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The rule editor's Scope picker (org / published). The compliance service
 * creates a PUBLISHED rule only for a Super Admin whose active org is the
 * system org (create-rules.ts); offering it to a Super Admin acting in a
 * customer org was a guaranteed 403.
 */

import { it, expect, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react';
import RuleEditor from '@/components/compliance/RuleEditor';
import { mockAuthGuard } from './helpers/pageMocks';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/lib/api', () => ({ __esModule: true, default: {} }));

const SYSTEM_ORG = '000000000000000000000001';

it('offers the Scope picker to a Super Admin in the system org', () => {
  mockAuthGuard({ isSuperAdmin: true, user: { id: 'u1', organizationId: SYSTEM_ORG } });
  render(<RuleEditor onSave={() => {}} onCancel={() => {}} />);
  expect(screen.getByLabelText('Scope')).toBeInTheDocument();
});

it('does not offer it to a Super Admin acting in a customer org', () => {
  mockAuthGuard({ isSuperAdmin: true, user: { id: 'u1', organizationId: 'org-1' } });
  render(<RuleEditor onSave={() => {}} onCancel={() => {}} />);
  expect(screen.queryByLabelText('Scope')).toBeNull();
});
