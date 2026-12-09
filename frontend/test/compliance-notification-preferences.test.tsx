// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Compliance notification preferences: a failed read must not leave an
 * editable form of DEFAULTS on screen — saving it would overwrite the org's
 * real settings (webhook URL, recipients, cadence) with them.
 */

import { it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent } from '@testing-library/react';
import NotificationPreferencesManager from '../src/components/compliance/NotificationPreferencesManager';

jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());

const getPref = jest.fn<AnyFn>();
const updatePref = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getOrganizationId: () => null,
    getComplianceNotificationPreference: (...a: unknown[]) => getPref(...a),
    updateComplianceNotificationPreference: (...a: unknown[]) => updatePref(...a),
  },
}));

beforeEach(() => {
  getPref.mockReset();
  updatePref.mockReset();
});

it('a failed read offers Retry, not a Save that would write the defaults', async () => {
  getPref
    .mockRejectedValueOnce(new Error('compliance down'))
    .mockResolvedValue({ success: true, data: { preference: null } });
  render(<NotificationPreferencesManager />);
  expect(await screen.findByText(/compliance down/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /save preferences/i })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByRole('button', { name: /save preferences/i })).toBeInTheDocument();
  expect(updatePref).not.toHaveBeenCalled();
});
