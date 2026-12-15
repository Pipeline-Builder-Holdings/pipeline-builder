// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * RuleList: a server-forwarded filter change refetches, and the loading state
 * must render INLINE — the filter bar (including the control the user just
 * changed) and the RecentlyDeletedPanel must stay mounted rather than being
 * swapped out for a full-component spinner.
 */

import { it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import RuleList from '../src/components/compliance/RuleList';
import type { ComplianceRule } from '../src/types/compliance';

let panelMounts = 0;
jest.mock('@/components/RecentlyDeletedPanel', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  return {
    __esModule: true,
    RecentlyDeletedPanel: () => {
      useEffect(() => { panelMounts += 1; }, []);
      return <div data-testid="recently-deleted" />;
    },
  };
});

const getComplianceRules = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getComplianceRules: (...a: unknown[]) => getComplianceRules(...a),
    createComplianceRule: jest.fn<AnyFn>(),
    updateComplianceRule: jest.fn<AnyFn>(),
    deleteComplianceRule: jest.fn<AnyFn>(),
  },
}));

const rule = {
  id: 'r1', orgId: 'o1', name: 'No latest tags', priority: 0, target: 'plugin', severity: 'warning',
  tags: [], scope: 'org', suppressNotification: false, isActive: true,
  createdAt: '2026-01-01', updatedAt: '2026-01-01', createdBy: 'u1',
} as unknown as ComplianceRule;

const listOk = { success: true, data: { rules: [rule], pagination: { total: 1, limit: 20, offset: 0 } } };

beforeEach(() => {
  jest.clearAllMocks();
  panelMounts = 0;
});

it('keeps the filter bar and recently-deleted panel mounted while a filter change reloads', async () => {
  getComplianceRules.mockResolvedValueOnce(listOk);
  render(<RuleList onEdit={jest.fn<AnyFn>()} />);
  expect(await screen.findByText('No latest tags')).toBeInTheDocument();
  expect(panelMounts).toBe(1);

  const targetSelect = screen.getByRole('combobox', { name: 'Filter rules by target' });
  let resolveReload!: (v: unknown) => void;
  getComplianceRules.mockImplementationOnce(() => new Promise((r) => { resolveReload = r; }));
  fireEvent.change(targetSelect, { target: { value: 'pipeline' } });

  // Mid-reload: spinner is inline, and the same filter element is still in the DOM.
  expect(await screen.findByRole('status', { name: 'Loading rules' })).toBeInTheDocument();
  expect(targetSelect).toBeInTheDocument();
  expect(targetSelect).toHaveValue('pipeline');
  expect(screen.getByTestId('recently-deleted')).toBeInTheDocument();
  expect(getComplianceRules).toHaveBeenLastCalledWith(expect.objectContaining({ target: 'pipeline' }));

  await act(async () => { resolveReload(listOk); });
  await waitFor(() => expect(screen.queryByRole('status', { name: 'Loading rules' })).toBeNull());
  expect(screen.getByText('No latest tags')).toBeInTheDocument();
  // The panel never remounted (it would re-fetch its deleted list if it did).
  expect(panelMounts).toBe(1);
});

it('sends the name/tag search and scope filter to the server instead of filtering the loaded page', async () => {
  getComplianceRules.mockResolvedValue(listOk);
  render(<RuleList />);
  expect(await screen.findByText('No latest tags')).toBeInTheDocument();

  fireEvent.change(screen.getByRole('textbox', { name: 'Search by name' }), { target: { value: 'latest' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Filter by tag' }), { target: { value: 'docker' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'Filter rules by scope' }), { target: { value: 'published' } });

  // Debounced: the typed values reach the API once typing settles.
  await waitFor(() => expect(getComplianceRules).toHaveBeenLastCalledWith(
    expect.objectContaining({ name: 'latest', tag: 'docker', scope: 'published', offset: 0 }),
  ));
  // A server-matched row is shown as-is — nothing re-filters it client-side.
  expect(screen.getByText('No latest tags')).toBeInTheDocument();
});

it('pages through the full rule set on the server', async () => {
  getComplianceRules.mockResolvedValue({ success: true, data: { rules: [rule], pagination: { total: 60, limit: 25, offset: 0 } } });
  render(<RuleList />);
  expect(await screen.findByText('Compliance Rules (60)')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  await waitFor(() => expect(getComplianceRules).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 25, limit: 25 })));
});

it('shows a rule of a deactivated policy as "Inactive (policy off)", never "Active"', async () => {
  getComplianceRules.mockResolvedValueOnce({
    success: true,
    data: { rules: [{ ...rule, policyId: 'p1', policyInactive: true }], pagination: { total: 1, limit: 20, offset: 0 } },
  });
  render(<RuleList onEdit={jest.fn<AnyFn>()} />);
  expect(await screen.findByText('Inactive (policy off)')).toBeInTheDocument();
  expect(screen.queryByText('Active')).not.toBeInTheDocument();
});

it('a failed load does not also claim the org has no rules', async () => {
  getComplianceRules.mockRejectedValue(new Error('rules down'));
  render(<RuleList />);
  expect(await screen.findByText(/rules down/)).toBeInTheDocument();
  expect(screen.queryByText(/No compliance rules found/)).not.toBeInTheDocument();
});

it('a filter change from a later page asks for page 1 only — never the new filter at the old offset', async () => {
  getComplianceRules.mockResolvedValue({ success: true, data: { rules: [rule], pagination: { total: 60, limit: 25, offset: 0 } } });
  render(<RuleList />);
  expect(await screen.findByText('Compliance Rules (60)')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  await waitFor(() => expect(getComplianceRules).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 25 })));

  fireEvent.change(screen.getByRole('combobox', { name: 'Filter rules by target' }), { target: { value: 'pipeline' } });
  await waitFor(() => expect(getComplianceRules).toHaveBeenLastCalledWith(expect.objectContaining({ target: 'pipeline', offset: 0 })));
  const pipelineCalls = getComplianceRules.mock.calls.filter((c) => (c[0] as { target?: string }).target === 'pipeline');
  expect(pipelineCalls).toHaveLength(1);
});

it('the Field column follows what the engine evaluates: conditions win over a leftover field', async () => {
  getComplianceRules.mockResolvedValueOnce({
    success: true,
    data: {
      rules: [
        { ...rule, id: 'a', name: 'Multi', field: 'name', operator: 'eq', conditions: [{ field: 'a', operator: 'exists' }, { field: 'b', operator: 'exists' }] },
        { ...rule, id: 'b', name: 'One', conditions: [{ field: 'a', operator: 'exists' }] },
        { ...rule, id: 'c', name: 'Single', field: 'computeType', operator: 'eq', conditions: [] },
      ],
      pagination: { total: 3, limit: 20, offset: 0 },
    },
  });
  render(<RuleList />);
  expect(await screen.findByText('2 conditions')).toBeInTheDocument();
  expect(screen.getByText('1 condition')).toBeInTheDocument();
  expect(screen.getByText('computeType')).toBeInTheDocument();
});
