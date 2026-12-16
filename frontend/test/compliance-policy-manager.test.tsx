// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * PolicyManager error recovery: a failed mutation must NOT replace the whole
 * component with a dead-end error. The error renders inline and dismissible,
 * the policy list and the RecentlyDeletedPanel stay mounted, and the next
 * action works. A failed load offers Retry.
 */

import { it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import PolicyManager from '../src/components/compliance/PolicyManager';
import type { CompliancePolicy } from '../src/types/compliance';

jest.mock('@/components/RecentlyDeletedPanel', () => ({
  __esModule: true,
  RecentlyDeletedPanel: ({ onRestored }: { onRestored?: () => void }) => (
    <div data-testid="recently-deleted"><button type="button" onClick={() => onRestored?.()}>mock restore</button></div>
  ),
}));

const getCompliancePolicies = jest.fn<AnyFn>();
const createCompliancePolicy = jest.fn<AnyFn>();
const updateCompliancePolicy = jest.fn<AnyFn>();
const deleteCompliancePolicy = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getCompliancePolicies: (...a: unknown[]) => getCompliancePolicies(...a),
    createCompliancePolicy: (...a: unknown[]) => createCompliancePolicy(...a),
    updateCompliancePolicy: (...a: unknown[]) => updateCompliancePolicy(...a),
    deleteCompliancePolicy: (...a: unknown[]) => deleteCompliancePolicy(...a),
  },
}));

const invalidateComplianceRules = jest.fn<AnyFn>();
jest.mock('@/lib/api-cache', () => {
  const actual = jest.requireActual<typeof import('../src/lib/api-cache')>('../src/lib/api-cache');
  return { __esModule: true, ...actual, invalidate: { ...actual.invalidate, complianceRules: () => invalidateComplianceRules() } };
});

function policy(over: Partial<CompliancePolicy>): CompliancePolicy {
  return {
    id: 'p1', orgId: 'o1', name: 'Baseline', version: '1.0.0', isActive: true,
    createdAt: '2026-01-01', updatedAt: '2026-01-01', createdBy: 'u1',
    ...over,
  } as CompliancePolicy;
}

const listOk = (policies: CompliancePolicy[]) => ({
  success: true,
  data: { policies, pagination: { total: policies.length, limit: 20, offset: 0 } },
});

beforeEach(() => {
  jest.clearAllMocks();
  getCompliancePolicies.mockResolvedValue(listOk([policy({})]));
});

it('shows a failed toggle inline + dismissible while the list stays rendered, and the next action works', async () => {
  render(<PolicyManager />);
  expect(await screen.findByText('Baseline')).toBeInTheDocument();

  updateCompliancePolicy.mockRejectedValueOnce(new Error('toggle exploded'));
  fireEvent.click(screen.getByRole('button', { name: 'Deactivate policy' }));

  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('toggle exploded');
  // The list, header action and restore panel are still there.
  expect(screen.getByText('Baseline')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /new policy/i })).toBeInTheDocument();
  expect(screen.getByTestId('recently-deleted')).toBeInTheDocument();
  // A mutation failure is not a load failure — no Retry.
  expect(within(alert).queryByRole('button', { name: 'Retry' })).toBeNull();

  fireEvent.click(within(alert).getByRole('button', { name: 'Dismiss' }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());

  // Next action succeeds and updates the row.
  updateCompliancePolicy.mockResolvedValueOnce({ success: true, data: { policy: policy({ isActive: false }) } });
  fireEvent.click(screen.getByRole('button', { name: 'Deactivate policy' }));
  expect(await screen.findByRole('button', { name: 'Activate policy' })).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps the list after a failed delete and shows the error inline', async () => {
  render(<PolicyManager />);
  fireEvent.click(await screen.findByRole('button', { name: 'Delete policy' }));

  deleteCompliancePolicy.mockResolvedValueOnce({ success: false });
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(await screen.findByRole('alert')).toHaveTextContent(/failed to delete/i);
  expect(screen.getByText('Baseline')).toBeInTheDocument();
});

it('offers Retry for a failed load, which recovers the list', async () => {
  getCompliancePolicies.mockRejectedValueOnce(new Error('load exploded'));
  render(<PolicyManager />);

  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('load exploded');
  expect(screen.getByRole('button', { name: /new policy/i })).toBeInTheDocument();

  fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('Baseline')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('toggling a policy re-reads every rule view: its rules leave or rejoin the enforced set', async () => {
  render(<PolicyManager />);
  expect(await screen.findByText('Baseline')).toBeInTheDocument();
  updateCompliancePolicy.mockResolvedValueOnce({ success: true, data: { policy: policy({ isActive: false }) } });
  fireEvent.click(screen.getByRole('button', { name: 'Deactivate policy' }));
  await waitFor(() => expect(invalidateComplianceRules).toHaveBeenCalled());
});

it('deleting a policy re-reads every rule view: a deactivated policy\'s rules rejoin the enforced set', async () => {
  getCompliancePolicies.mockResolvedValue(listOk([policy({ isActive: false })]));
  render(<PolicyManager />);
  fireEvent.click(await screen.findByRole('button', { name: 'Delete policy' }));
  deleteCompliancePolicy.mockResolvedValueOnce({ success: true });
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(deleteCompliancePolicy).toHaveBeenCalledWith('p1'));
  await waitFor(() => expect(invalidateComplianceRules).toHaveBeenCalled());
});

it('restoring a policy re-reads every rule view: a deactivated policy switches its rules off again', async () => {
  render(<PolicyManager />);
  expect(await screen.findByText('Baseline')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'mock restore' }));
  await waitFor(() => expect(invalidateComplianceRules).toHaveBeenCalled());
});

it('pages through policies past the first server page instead of leaving them unreachable', async () => {
  getCompliancePolicies.mockImplementation((params?: { offset?: number }) => Promise.resolve({
    success: true,
    data: {
      policies: [policy({ id: params?.offset ? 'p2' : 'p1', name: params?.offset ? 'Second page policy' : 'Baseline' })],
      pagination: { total: 60, limit: 25, offset: params?.offset ?? 0 },
    },
  }));
  render(<PolicyManager />);
  expect(await screen.findByText('Baseline')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  expect(await screen.findByText('Second page policy')).toBeInTheDocument();
  expect(getCompliancePolicies).toHaveBeenLastCalledWith(expect.objectContaining({ offset: expect.any(Number) }));
});

it('a failed load does not also claim there are no policies', async () => {
  getCompliancePolicies.mockRejectedValueOnce(new Error('load exploded'));
  render(<PolicyManager />);
  await screen.findByRole('alert');
  expect(screen.queryByText(/No compliance policies found/)).not.toBeInTheDocument();
});

it('New policy while an edit is open starts a clean create: it never updates, and a later edit is conditional on that policy\'s own version', async () => {
  getCompliancePolicies.mockResolvedValue(listOk([
    policy({ id: 'p1', name: 'Baseline', updatedAt: '2026-01-01T00:00:00.000Z' }),
    policy({ id: 'p2', name: 'Strict', updatedAt: '2026-02-02T00:00:00.000Z' }),
  ]));
  createCompliancePolicy.mockResolvedValueOnce({ success: true, data: { policy: policy({ id: 'p3', name: 'Fresh' }) } });
  updateCompliancePolicy.mockResolvedValue({ success: true, data: { policy: policy({ id: 'p2', name: 'Strict 2' }) } });
  render(<PolicyManager />);
  expect(await screen.findByText('Baseline')).toBeInTheDocument();

  // Open Baseline's edit, then switch to a new policy without cancelling.
  fireEvent.click(screen.getAllByRole('button', { name: 'Edit policy' })[0]!);
  expect(screen.getByPlaceholderText('Policy name')).toHaveValue('Baseline');
  fireEvent.click(screen.getByRole('button', { name: /new policy/i }));
  expect(screen.getByPlaceholderText('Policy name')).toHaveValue('');
  fireEvent.change(screen.getByPlaceholderText('Policy name'), { target: { value: 'Fresh' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create Policy' }));
  await waitFor(() => expect(createCompliancePolicy).toHaveBeenCalledTimes(1));
  expect(createCompliancePolicy.mock.calls[0]![0]).not.toHaveProperty('expectedUpdatedAt');
  expect(updateCompliancePolicy).not.toHaveBeenCalled();

  // Editing Strict sends Strict's version, never Baseline's.
  fireEvent.click(screen.getAllByRole('button', { name: 'Edit policy' })[1]!);
  fireEvent.change(screen.getByPlaceholderText('Policy name'), { target: { value: 'Strict 2' } });
  fireEvent.click(screen.getByRole('button', { name: 'Update Policy' }));
  await waitFor(() => expect(updateCompliancePolicy).toHaveBeenCalledTimes(1));
  expect(updateCompliancePolicy.mock.calls[0]![1]).toMatchObject({ expectedUpdatedAt: '2026-02-02T00:00:00.000Z' });
});
