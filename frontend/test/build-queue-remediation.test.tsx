// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Remediation builds (nightly CVE fixes) run on the plugin build queue under the
 * job id `remediation-<id>`. They spend no build credits, so the failed-builds
 * table must label them, say so, link to the remediation, and let a reader
 * narrow the page to them.
 */

import { describe, expect, it } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react';
import { FailedJobsTable } from '../src/components/build-queue/FailedJobsTable';
import { remediationJobOf } from '../src/components/build-queue/remediation-job';
import { at } from './helpers/at';

const PAGE = { total: 2, limit: 25, offset: 0 };
const JOBS = [
  { id: 'remediation-rem-1', pluginName: 'terraform-plan', failedAt: '2026-01-02T00:00:00Z', error: 'build failed' },
  { id: 'job-7', pluginName: 'rust', failedAt: '2026-01-01T00:00:00Z', error: 'oops' },
];

describe('remediation builds in the failed-builds table', () => {
  it('recognises a remediation job by id, name or kind', () => {
    expect(remediationJobOf({ id: 'remediation-abc' })).toEqual({ remediationId: 'abc' });
    expect(remediationJobOf({ id: '42', name: 'plugin-remediation' })).toEqual({ remediationId: null });
    expect(remediationJobOf({ id: '42', kind: 'plugin-remediation' })).toEqual({ remediationId: null });
    expect(remediationJobOf({ id: 'remediation-' })).toBeNull();
    expect(remediationJobOf({ id: 7 })).toBeNull();
  });

  it('links an approved-publish run (`remediation-<id>-approved`) to its remediation, not to "<id>-approved"', () => {
    const id = '0b6f2c1e-7d1a-4c5e-9f00-123456789abc';
    expect(remediationJobOf({ id: `remediation-${id}-approved`, name: 'plugin-remediation' })).toEqual({ remediationId: id });
  });

  it('labels it, marks it credit-free, links to the remediation and filters to it', () => {
    render(<FailedJobsTable jobs={JOBS} pagination={PAGE} onPageChange={() => {}} title="failed jobs" />);
    const link = screen.getByRole('link', { name: 'Remediation' });
    expect(link.getAttribute('href')).toBe('/dashboard/plugins?tab=security&section=remediations&remediation=rem-1');
    expect(screen.getByText('No build credits')).toBeInTheDocument();
    expect(screen.getByText('rust')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Remediation builds' }));
    expect(screen.queryByText('rust')).not.toBeInTheDocument();
    expect(screen.getByText('terraform-plan')).toBeInTheDocument();
  });

  it('offers no remediation filter when the page has none', () => {
    render(<FailedJobsTable jobs={[at(JOBS, 1)]} pagination={{ ...PAGE, total: 1 }} onPageChange={() => {}} title="failed jobs" />);
    expect(screen.queryByRole('button', { name: 'Remediation builds' })).toBeNull();
    expect(screen.queryByText('No build credits')).toBeNull();
  });

  it('shows the whole job id, not a 12-character cut that leaves every remediation build reading "remediation-"', () => {
    render(<FailedJobsTable jobs={JOBS} pagination={PAGE} onPageChange={() => {}} title="failed jobs" />);
    expect(screen.getByText('remediation-rem-1')).toBeInTheDocument();
  });
});

describe('failure-category filter across pages', () => {
  it('drops a category filter the current page has no chip for, instead of hiding every row with no way to clear it', () => {
    const page1 = [{ id: '1', pluginName: 'alpha', failureCategory: 'permanent' }, { id: '2', pluginName: 'beta', failureCategory: 'transient' }];
    const page2 = [{ id: '3', pluginName: 'gamma' }];
    const { rerender } = render(<FailedJobsTable jobs={page1} pagination={{ total: 3, limit: 2, offset: 0 }} onPageChange={() => {}} title="DLQ" showCategory />);
    fireEvent.click(screen.getByRole('button', { name: 'permanent' }));
    expect(screen.queryByText('beta')).not.toBeInTheDocument();

    rerender(<FailedJobsTable jobs={page2} pagination={{ total: 3, limit: 2, offset: 2 }} onPageChange={() => {}} title="DLQ" showCategory />);
    expect(screen.getByText('gamma')).toBeInTheDocument();
  });
});
