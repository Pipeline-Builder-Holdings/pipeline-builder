// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The pipeline page's compliance posture follows the pipeline's configuration:
 * it was checked once per pipeline id, so after an edit on that page it kept
 * saying "Passing" about the configuration just replaced.
 */

import { it, expect, jest, beforeEach } from '@jest/globals';
import { render, screen } from '@testing-library/react';
import { apiFn, resetApiMock } from './helpers/apiMock';

jest.mock('@/lib/api', () => require('./helpers/apiMock').apiMockModule());

import { PipelineContextCard } from '@/components/pipeline/PipelineContextCard';

beforeEach(resetApiMock);

const pipeline = (updatedAt: string, plugin: string) => ({ id: 'p1', updatedAt, props: { synth: { plugin: { name: plugin } }, stages: [] } }) as never;
const result = (blocked: boolean) => ({
  success: true, data: { passed: !blocked, blocked, rulesEvaluated: 1, warnings: [], violations: blocked ? [{ ruleId: 'r' }] : [] },
});

it('checks again once the pipeline was edited, and not on a plain re-render', async () => {
  apiFn('dryRunPipelineCompliance').mockResolvedValueOnce(result(false)).mockResolvedValueOnce(result(true));
  const { rerender } = render(<PipelineContextCard pipeline={pipeline('2026-01-01T00:00:00Z', 'a')} />);
  expect(await screen.findByText('Passing')).toBeInTheDocument();
  rerender(<PipelineContextCard pipeline={pipeline('2026-01-01T00:00:00Z', 'a')} />);
  expect(apiFn('dryRunPipelineCompliance')).toHaveBeenCalledTimes(1);
  rerender(<PipelineContextCard pipeline={pipeline('2026-01-02T00:00:00Z', 'b')} />);
  expect(await screen.findByText('Blocked · 1 violation')).toBeInTheDocument();
});
