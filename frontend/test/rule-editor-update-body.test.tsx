// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * What an edit of an existing rule sends. The update route is a partial patch,
 * so anything the body leaves out keeps its STORED value:
 *  - switching a multi-condition rule to single-field mode must clear the
 *    stored conditions — the engine prefers non-empty conditions, so leaving
 *    them made the new single-field predicate dead;
 *  - a condition's `dependsOnRule` (not editable here) must survive the save;
 *  - clearing the description must clear it.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import RuleEditor from '@/components/compliance/RuleEditor';
import type { ComplianceRule } from '@/types/compliance';

const updateComplianceRule = jest.fn<AnyFn>();
jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/lib/api', () => ({ __esModule: true, default: { updateComplianceRule: (...a: unknown[]) => updateComplianceRule(...a) } }));

const base: ComplianceRule = {
  id: 'r1', orgId: 'org-1', name: 'Has summary', description: 'Old text', priority: 0, target: 'plugin', severity: 'error',
  tags: [], scope: 'org', suppressNotification: false, isActive: true,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', createdBy: 'u1',
};
const DEP = '11111111-1111-4111-8111-111111111111';

async function save(): Promise<Record<string, unknown>> {
  fireEvent.click(screen.getByRole('button', { name: /update rule/i }));
  await waitFor(() => expect(updateComplianceRule).toHaveBeenCalled());
  return updateComplianceRule.mock.calls[0]![1] as Record<string, unknown>;
}

describe('RuleEditor update body', () => {
  beforeEach(() => {
    updateComplianceRule.mockReset();
    updateComplianceRule.mockResolvedValue({ success: true, data: { rule: base } });
  });

  it('switching a multi-condition rule to single-field clears the stored conditions', async () => {
    render(<RuleEditor rule={{ ...base, conditions: [{ field: 'name', operator: 'exists' }] }} onSave={() => {}} onCancel={() => {}} />);
    fireEvent.click(screen.getByRole('radio', { name: /single field/i }));
    fireEvent.change(screen.getByLabelText('Field'), { target: { value: 'name' } });
    fireEvent.change(screen.getByLabelText('Operator'), { target: { value: 'notEmpty' } });
    const body = await save();
    expect(body.conditions).toEqual([]);
    expect(body.field).toBe('name');
    expect(body.operator).toBe('notEmpty');
  });

  it('keeps a condition\'s dependsOnRule through an edit', async () => {
    render(<RuleEditor rule={{ ...base, conditions: [{ field: 'name', operator: 'exists', dependsOnRule: DEP }] }} onSave={() => {}} onCancel={() => {}} />);
    fireEvent.change(screen.getByLabelText(/^name/i), { target: { value: 'Renamed' } });
    const body = await save();
    expect(body.conditions).toEqual([{ field: 'name', operator: 'exists', dependsOnRule: DEP }]);
  });

  it('a cleared description is sent as empty, not left out', async () => {
    render(<RuleEditor rule={{ ...base, field: 'name', operator: 'exists' }} onSave={() => {}} onCancel={() => {}} />);
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: '' } });
    const body = await save();
    expect(body.description).toBe('');
  });

  // A whitespace-only name passed the required-name check and was saved.
  it('refuses a blank (whitespace-only) name, and sends the name trimmed', async () => {
    render(<RuleEditor rule={{ ...base, field: 'name', operator: 'exists' }} onSave={() => {}} onCancel={() => {}} />);
    fireEvent.change(screen.getByLabelText(/^name/i), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: /update rule/i }));
    expect(await screen.findByText('Name is required.')).toBeInTheDocument();
    expect(updateComplianceRule).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/^name/i), { target: { value: '  Renamed ' } });
    const body = await save();
    expect(body.name).toBe('Renamed');
  });
});
