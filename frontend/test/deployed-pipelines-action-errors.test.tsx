// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A failed Remove (or Load more) on the deployed-pipelines registry is not a
 * failed LOAD: the rows already on screen stay, with the failure said beside
 * them. It used to share the load's error slot, so the whole list was swapped
 * for "Failed to load registry" + Retry after one refused removal.
 */

import { it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const listPipelineRegistry = jest.fn<AnyFn>();
const deletePipelineRegistry = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    listPipelineRegistry: (...a: unknown[]) => listPipelineRegistry(...a),
    deletePipelineRegistry: (...a: unknown[]) => deletePipelineRegistry(...a),
  },
}));

import { DeployedPipelinesPanel } from '../src/components/pipeline/DeployedPipelinesPanel';

const row = (i: number) => ({ id: `r${i}`, pipelineId: `p${i}`, orgId: 'o', pipelineName: `pipe-${i}`, lastDeployed: new Date().toISOString(), createdAt: '', updatedAt: '' });

beforeEach(() => {
  listPipelineRegistry.mockReset();
  deletePipelineRegistry.mockReset();
});

it('keeps the list after a refused removal and says the removal failed', async () => {
  listPipelineRegistry.mockResolvedValueOnce({ success: true, data: { registry: [row(1), row(2)], pagination: { total: 2, limit: 50, offset: 0, hasMore: false } } });
  deletePipelineRegistry.mockRejectedValueOnce(new Error('registry is locked'));
  render(<DeployedPipelinesPanel canWrite />);
  fireEvent.click(screen.getByText('Deployed pipelines'));
  fireEvent.click(await screen.findByRole('button', { name: 'Remove pipe-1 from registry' }));
  fireEvent.click(screen.getByRole('button', { name: 'Remove record' }));

  expect(await screen.findByText(/registry is locked/)).toBeInTheDocument();
  expect(screen.queryByText('Failed to load registry')).not.toBeInTheDocument();
  expect(screen.getByText('pipe-1')).toBeInTheDocument();
  expect(screen.getByText('pipe-2')).toBeInTheDocument();
});

it('keeps the loaded page after a failed Load more', async () => {
  listPipelineRegistry
    .mockResolvedValueOnce({ success: true, data: { registry: [row(1)], pagination: { total: 2, limit: 50, offset: 0, hasMore: true } } })
    .mockRejectedValueOnce(new Error('timed out'));
  render(<DeployedPipelinesPanel />);
  fireEvent.click(screen.getByText('Deployed pipelines'));
  fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));

  expect(await screen.findByText(/timed out/)).toBeInTheDocument();
  expect(screen.queryByText('Failed to load registry')).not.toBeInTheDocument();
  expect(screen.getByText('pipe-1')).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Load more' })).toBeEnabled());
});
