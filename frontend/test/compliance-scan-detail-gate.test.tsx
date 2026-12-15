// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * ScanDetail's "Cancel scan" against what the compliance service enforces.
 *
 * `POST /compliance/scans/:id/cancel` is `compliance:write` — the same gate
 * ScanManager's row-level cancel icon already honoured. The detail view is the
 * twin that was reachable with `compliance:read` alone, so it takes the page's
 * `readOnly` too and hides the action rather than offering a guaranteed 403.
 */

import { it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import ScanDetail from '../src/components/compliance/ScanDetail';

jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule(() => ({ success: jest.fn<AnyFn>(), error: jest.fn<AnyFn>(), warning: jest.fn<AnyFn>(), info: jest.fn<AnyFn>() })));

const getScan = jest.fn<AnyFn>();
const cancelScan = jest.fn<AnyFn>();
const getComplianceAuditLog = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getScan: (...a: unknown[]) => getScan(...a),
    cancelScan: (...a: unknown[]) => cancelScan(...a),
    getComplianceAuditLog: (...a: unknown[]) => getComplianceAuditLog(...a),
    createExemption: jest.fn<AnyFn>(),
  },
}));

const runningScan = {
  id: 'scan-1', orgId: 'o1', target: 'plugin', status: 'running', triggeredBy: 'manual', userId: 'u1',
  totalEntities: 10, processedEntities: 4, passCount: 3, warnCount: 1, blockCount: 0,
  startedAt: '2026-01-01T00:00:00Z', createdAt: '2026-01-01T00:00:00Z',
};

beforeEach(() => {
  jest.clearAllMocks();
  getScan.mockResolvedValue({ success: true, data: { scan: runningScan } });
  getComplianceAuditLog.mockResolvedValue({ success: true, data: { entries: [], pagination: { total: 0, limit: 25, offset: 0 } } });
  cancelScan.mockResolvedValue({ success: true });
});

it('offers Cancel scan on a running scan for a compliance:write viewer', async () => {
  render(<ScanDetail scanId="scan-1" onBack={jest.fn<AnyFn>()} />);
  fireEvent.click(await screen.findByRole('button', { name: /cancel scan/i }));

  // Confirms first — the scan cannot be resumed.
  expect(cancelScan).not.toHaveBeenCalled();
  const dialog = screen.getByRole('dialog');
  fireEvent.click(Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent === 'Cancel scan')!);
  await waitFor(() => expect(cancelScan).toHaveBeenCalledWith('scan-1'));
});

it('hides Cancel scan for a read-only viewer', async () => {
  render(<ScanDetail scanId="scan-1" onBack={jest.fn<AnyFn>()} readOnly />);

  // The detail itself still renders — reading a scan is `compliance:read`.
  await screen.findByText('Scan details');
  expect(screen.queryByRole('button', { name: /cancel scan/i })).not.toBeInTheDocument();
  expect(cancelScan).not.toHaveBeenCalled();
});

it('locks Exempt in a read-only session — the exemption request is a POST it is refused', async () => {
  const blocked = {
    id: 'a1', orgId: 'o1', scanId: 'scan-1', entityType: 'plugin', entityId: 'plug-1', entityName: 'trivy',
    action: 'scan', result: 'block', violations: [{ ruleId: 'r1', ruleName: 'No root' }], createdAt: '2026-01-01T00:00:00Z',
  };
  getComplianceAuditLog.mockResolvedValue({ success: true, data: { entries: [blocked], pagination: { total: 1, limit: 25, offset: 0 } } });

  const { unmount } = render(<ScanDetail scanId="scan-1" onBack={jest.fn<AnyFn>()} readOnly />);
  expect(await screen.findByRole('button', { name: /exempt/i })).toBeEnabled();
  unmount();

  render(<ScanDetail scanId="scan-1" onBack={jest.fn<AnyFn>()} readOnly sessionReadOnly />);
  const exempt = await screen.findByRole('button', { name: /exempt/i });
  expect(exempt).toBeDisabled();
  expect(exempt).toHaveAttribute('title', expect.stringMatching(/Read-only session/));
});

it('offers Cancel scan on a queued (pending) scan too', async () => {
  getScan.mockResolvedValue({ success: true, data: { scan: { ...runningScan, status: 'pending' } } });
  render(<ScanDetail scanId="scan-1" onBack={jest.fn<AnyFn>()} />);
  fireEvent.click(await screen.findByRole('button', { name: /cancel scan/i }));
  const dialog = screen.getByRole('dialog');
  fireEvent.click(Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent === 'Cancel scan')!);
  await waitFor(() => expect(cancelScan).toHaveBeenCalledWith('scan-1'));
});

it('keeps the scan on screen while it re-reads after a cancel, instead of blanking to a full-page spinner', async () => {
  render(<ScanDetail scanId="scan-1" onBack={jest.fn<AnyFn>()} />);
  fireEvent.click(await screen.findByRole('button', { name: /cancel scan/i }));
  let finish!: (v: unknown) => void;
  getScan.mockReturnValueOnce(new Promise((r) => { finish = r; }));
  const dialog = screen.getByRole('dialog');
  fireEvent.click(Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent === 'Cancel scan')!);
  await waitFor(() => expect(getScan).toHaveBeenCalledTimes(2));
  expect(screen.getByRole('heading', { name: 'Scan details' })).toBeInTheDocument();
  finish({ success: true, data: { scan: { ...runningScan, status: 'cancelled' } } });
  await waitFor(() => expect(screen.queryByRole('button', { name: /cancel scan/i })).not.toBeInTheDocument());
});

it('says the entity results failed to load, with a retry, instead of "No audit entries"', async () => {
  getComplianceAuditLog.mockRejectedValueOnce(new Error('audit down'));
  render(<ScanDetail scanId="scan-1" onBack={jest.fn<AnyFn>()} />);
  expect(await screen.findByText(/audit down/)).toBeInTheDocument();
  expect(screen.queryByText('No audit entries for this scan.')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('No audit entries for this scan.')).toBeInTheDocument();
});

it('a refused entity-results read (success: false) is an error, not "No audit entries"', async () => {
  getComplianceAuditLog.mockResolvedValueOnce({ success: false, message: 'results refused' });
  render(<ScanDetail scanId="scan-1" onBack={jest.fn<AnyFn>()} />);
  expect(await screen.findByText(/results refused/)).toBeInTheDocument();
  expect(screen.queryByText('No audit entries for this scan.')).not.toBeInTheDocument();
});

it('hands the entity-results read its abort signal, so a superseded page read stops on the wire', async () => {
  render(<ScanDetail scanId="scan-1" onBack={jest.fn<AnyFn>()} />);
  await waitFor(() => expect(getComplianceAuditLog).toHaveBeenCalled());
  expect(getComplianceAuditLog).toHaveBeenCalledWith(
    expect.objectContaining({ scanId: 'scan-1' }),
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
});
