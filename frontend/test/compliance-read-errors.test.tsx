// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A failed read is an error, not an empty answer. The Enforced view and a rule's
 * History showed the retry AND, beneath it, "No rules are currently enforced" /
 * "No history entries found" — a claim the server never made.
 */

import { it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen } from '@testing-library/react';
import EnforcedRulesView from '../src/components/compliance/EnforcedRulesView';
import RuleHistory from '../src/components/compliance/RuleHistory';

const getEnforcedRules = jest.fn<AnyFn>();
const getComplianceRuleHistory = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getEnforcedRules: (...a: unknown[]) => getEnforcedRules(...a),
    getComplianceRuleHistory: (...a: unknown[]) => getComplianceRuleHistory(...a),
  },
}));

it('Enforced: a failed read does not also say nothing is enforced', async () => {
  getEnforcedRules.mockRejectedValue(new Error('compliance down'));
  render(<EnforcedRulesView />);
  expect(await screen.findByText(/compliance down/)).toBeInTheDocument();
  expect(screen.queryByText(/No rules are currently enforced/)).not.toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'All enforced rules' })).toBeInTheDocument();
});

it('History: a failed read does not also say there is no history', async () => {
  getComplianceRuleHistory.mockRejectedValue(new Error('history down'));
  render(<RuleHistory ruleId="r1" ruleName="No latest tags" onBack={() => {}} />);
  expect(await screen.findByText(/history down/)).toBeInTheDocument();
  expect(screen.queryByText('No history entries found.')).not.toBeInTheDocument();
});
