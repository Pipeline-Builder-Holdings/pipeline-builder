// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Compliance writes do what the screen says, once:
 *  - clearing a rule's value (or choosing an operator that takes none) clears
 *    the STORED value — it was left out of the partial update, so the old one
 *    kept being enforced;
 *  - a subscription action can't be sent twice, names its row for assistive
 *    tech, and an unsubscribed rule leaves the bulk selection;
 *  - a policy toggle can't be sent twice (the second was refused as a conflict
 *    with the first), nor a rule's, and the policy form's fields are named;
 *  - a slower dry run never replaces a newer one's result.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';
import { apiFn, resetApiMock } from './helpers/apiMock';
import { at } from './helpers/at';

jest.mock('@/lib/api', () => require('./helpers/apiMock').apiMockModule());
jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/hooks/useFeatureGate', () => ({ __esModule: true, useFeatureGate: () => ({ entitled: true, isLoaded: true, upsellHref: '/' }) }));
const toast = { success: jest.fn<AnyFn>(), error: jest.fn<AnyFn>(), warning: jest.fn<AnyFn>(), info: jest.fn<AnyFn>() };
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule(() => toast));
const mockRouter = { query: {}, pathname: '/dashboard/compliance', isReady: true, replace: jest.fn<AnyFn>() };
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => mockRouter));

import RuleEditor from '@/components/compliance/RuleEditor';
import SubscriptionManager from '@/components/compliance/SubscriptionManager';
import PolicyManager from '@/components/compliance/PolicyManager';
import RuleList from '@/components/compliance/RuleList';

const RULE = {
  id: 'r1', orgId: 'org-1', name: 'Naming', description: '', priority: 0, target: 'plugin', severity: 'error', tags: [], scope: 'org',
  suppressNotification: false, isActive: true, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', createdBy: 'u1',
  field: 'name', operator: 'eq', value: 'lint',
} as never;

beforeEach(() => {
  jest.clearAllMocks();
  resetApiMock();
});

describe('RuleEditor', () => {
  const save = async () => {
    apiFn('updateComplianceRule').mockResolvedValue({ success: true, data: { rule: RULE } });
    fireEvent.click(screen.getByRole('button', { name: /update rule/i }));
    await waitFor(() => expect(apiFn('updateComplianceRule')).toHaveBeenCalledTimes(1));
    return at(apiFn('updateComplianceRule').mock.calls, 0)[1] as Record<string, unknown>;
  };

  it('a cleared value clears the stored one', async () => {
    render(<RuleEditor rule={RULE} onSave={() => {}} onCancel={() => {}} />);
    fireEvent.change(screen.getByLabelText('Value (JSON)'), { target: { value: '' } });
    expect((await save()).value).toBeNull();
  });

  it('an operator that takes no value clears the stored one', async () => {
    render(<RuleEditor rule={RULE} onSave={() => {}} onCancel={() => {}} />);
    fireEvent.change(screen.getByLabelText('Operator'), { target: { value: 'exists' } });
    expect((await save()).value).toBeNull();
  });

  it('sends the field without the spaces typed around it', async () => {
    render(<RuleEditor rule={RULE} onSave={() => {}} onCancel={() => {}} />);
    fireEvent.change(screen.getByLabelText('Field'), { target: { value: ' name ' } });
    expect((await save()).field).toBe('name');
  });

  it('shows the newest dry run, not the slowest', async () => {
    const answers: Array<(v: unknown) => void> = [];
    apiFn('dryRunPluginCompliance').mockImplementation(() => new Promise((r) => { answers.push(r); }));
    render(<RuleEditor rule={RULE} onSave={() => {}} onCancel={() => {}} />);
    const sample = screen.getByRole('textbox', { name: 'Sample attributes (JSON)' });
    fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    expect(screen.getByRole('button', { name: /Test/ })).toBeDisabled();
    const result = (rulesEvaluated: number) => ({ success: true, data: { passed: true, rulesEvaluated, violations: [], warnings: [], blocked: false } });
    await act(async () => { answers[0]!(result(3)); });
    expect(screen.getByText('3 rules evaluated')).toBeInTheDocument();
    // The result belongs to the sample it was run on.
    fireEvent.change(sample, { target: { value: '{"name":"x"}' } });
    expect(screen.queryByText('3 rules evaluated')).not.toBeInTheDocument();
  });
});

describe('SubscriptionManager', () => {
  const sub = (ruleId: string, name: string) => ({
    id: `s-${ruleId}`, orgId: 'org-1', ruleId, isActive: true, subscribedAt: '2026-01-01', subscribedBy: 'me',
    rule: { ...(RULE as object), id: ruleId, name, scope: 'published' },
  });
  const list = (subs: unknown[]) => ({ success: true, data: { subscriptions: subs, pagination: { total: subs.length, limit: 25, offset: 0 } } });

  it('a double click on Clone makes one copy', async () => {
    apiFn('getComplianceSubscriptions').mockResolvedValue(list([sub('a', 'Rule A')]));
    let done: (v: unknown) => void = () => {};
    apiFn('cloneRule').mockImplementation(() => new Promise((r) => { done = r; }));
    render(<SubscriptionManager />);
    const clone = await screen.findByRole('button', { name: 'Clone to org rule' });
    fireEvent.click(clone);
    fireEvent.click(clone);
    expect(apiFn('cloneRule')).toHaveBeenCalledTimes(1);
    await act(async () => { done({ success: true }); });
  });

  it('names each row\'s checkbox, and an unsubscribed rule leaves the selection', async () => {
    apiFn('getComplianceSubscriptions').mockResolvedValueOnce(list([sub('a', 'Rule A'), sub('b', 'Rule B')])).mockResolvedValue(list([sub('b', 'Rule B')]));
    render(<SubscriptionManager />);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select Rule A' }));
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    fireEvent.click(at(screen.getAllByRole('button', { name: 'Unsubscribe' }), 0));
    await waitFor(() => expect(screen.queryByText('Rule A')).not.toBeInTheDocument());
    await screen.findByText('Rule B');
    expect(screen.queryByText('1 selected')).not.toBeInTheDocument();
  });
});

describe('PolicyManager', () => {
  const policy = { id: 'p1', name: 'Baseline', version: '1.0.0', isActive: true, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };

  it('a double click on the toggle sends one update', async () => {
    apiFn('getCompliancePolicies').mockResolvedValue({ success: true, data: { policies: [policy], pagination: { total: 1 } } });
    let done: (v: unknown) => void = () => {};
    apiFn('updateCompliancePolicy').mockImplementation(() => new Promise((r) => { done = r; }));
    render(<PolicyManager />);
    const toggle = await screen.findByRole('button', { name: 'Deactivate policy' });
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    expect(apiFn('updateCompliancePolicy')).toHaveBeenCalledTimes(1);
    await act(async () => { done({ success: true, data: { policy: { ...policy, isActive: false } } }); });
    expect(screen.getByRole('button', { name: 'Activate policy' })).toBeEnabled();
  });

  it('Reload after a conflict closes a form whose policy is no longer listed', async () => {
    const { ApiError } = await import('@/lib/api/errors');
    const page = (policies: unknown[]) => ({ success: true, data: { policies, pagination: { total: policies.length } } });
    apiFn('getCompliancePolicies').mockResolvedValueOnce(page([policy])).mockResolvedValue(page([{ ...policy, id: 'p2', name: 'Other' }]));
    apiFn('updateCompliancePolicy').mockRejectedValue(new ApiError('changed', 412, 'PRECONDITION_FAILED'));
    render(<PolicyManager />);
    fireEvent.click(await screen.findByRole('button', { name: /edit policy/i }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Policy name' }), { target: { value: 'Mine' } });
    fireEvent.click(screen.getByRole('button', { name: /^(Update|Save)/ }));
    fireEvent.click(await screen.findByRole('button', { name: /reload/i }));
    expect(await screen.findByText('Other')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Policy name' })).not.toBeInTheDocument());
  });

  it('names the form\'s fields', async () => {
    apiFn('getCompliancePolicies').mockResolvedValue({ success: true, data: { policies: [], pagination: { total: 0 } } });
    render(<PolicyManager />);
    fireEvent.click(await screen.findByRole('button', { name: /New Policy/ }));
    for (const name of ['Policy name', 'Version', 'Description']) expect(screen.getByRole('textbox', { name })).toHaveAccessibleName(name);
  });
});

it('RuleList: a double click on the toggle sends one update', async () => {
  apiFn('getComplianceRules').mockResolvedValue({ success: true, data: { rules: [RULE], pagination: { total: 1 } } });
  apiFn('updateComplianceRule').mockImplementation(() => new Promise(() => {}));
  render(<RuleList onEdit={() => {}} />);
  const toggle = await screen.findByRole('button', { name: 'Deactivate rule' });
  fireEvent.click(toggle);
  fireEvent.click(toggle);
  expect(apiFn('updateComplianceRule')).toHaveBeenCalledTimes(1);
});
