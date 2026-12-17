// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A report definition with no saved organization key offers only "None" for
 * scheduled drafts — and says why, with the way to the AI provider settings.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { render, screen } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());

const getOrgAIConfig = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getOwnQuotas: async () => ({ success: true, data: null }),
    getOrgAIConfig: (...a: unknown[]) => getOrgAIConfig(...a),
  },
}));

import { ReportDefinitionForm } from '../src/components/reports/stakeholder/ReportDefinitionForm';

const renderForm = () => render(
  <ReportDefinitionForm recipients={[]} canRollup canPublish onSaved={jest.fn<AnyFn>()} onCancel={jest.fn<AnyFn>()} />,
);

beforeEach(() => { jest.clearAllMocks(); });

describe('ReportDefinitionForm: no saved AI key', () => {
  it('explains the lone "None" option and links to the AI provider settings', async () => {
    getOrgAIConfig.mockResolvedValue({ success: true, data: { providers: {}, aiEnabled: true } });
    renderForm();
    const link = await screen.findByRole('link', { name: 'AI providers settings' });
    expect(link).toHaveAttribute('href', '/dashboard/settings?tab=organization&section=ai');
    expect(screen.getByTestId('ai-provider-none-saved')).toHaveTextContent(/No organization AI key is saved/);
  });

  it('says nothing while a key is saved', async () => {
    getOrgAIConfig.mockResolvedValue({ success: true, data: { providers: { anthropic: { configured: true } }, aiEnabled: true } });
    renderForm();
    await screen.findByRole('option', { name: /Anthropic/ });
    expect(screen.queryByTestId('ai-provider-none-saved')).not.toBeInTheDocument();
  });
});

describe('ReportReview: the way to a saved key', () => {
  const run = {
    id: 'run-1', status: 'review', version: 1, periodLabel: 'October 2026',
    periodStart: '2026-10-01T00:00:00.000Z', periodEnd: '2026-10-31T00:00:00.000Z',
    leadNotes: '', snapshot: { sections: [], notes: [] },
  } as never;
  const renderReview = async () => {
    const { ReportReview } = await import('../src/components/reports/stakeholder/ReportReview');
    render(<ReportReview run={run} canAuthor canShare={false} externalSharing={false} onChanged={jest.fn<AnyFn>()} />);
  };

  it('no saved key: links to the AI providers settings', async () => {
    getOrgAIConfig.mockResolvedValue({ success: true, data: { providers: {}, aiEnabled: true } });
    await renderReview();
    expect(await screen.findByRole('link', { name: 'Open AI providers settings' }))
      .toHaveAttribute('href', '/dashboard/settings?tab=organization&section=ai');
  });

  it('an unreadable AI config offers Retry, which re-reads it', async () => {
    getOrgAIConfig.mockRejectedValueOnce(new Error('unreadable'));
    getOrgAIConfig.mockResolvedValue({ success: true, data: { providers: {}, aiEnabled: true } });
    await renderReview();
    const { fireEvent } = await import('@testing-library/react');
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('link', { name: 'Open AI providers settings' })).toBeInTheDocument();
  });
});
