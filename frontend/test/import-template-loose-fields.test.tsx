// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * ImportTemplateModal reads pasted JSON it did not write: a non-string
 * `description` or `category` must not crash the import (`.trim()` on a
 * number threw outside any catch, so Import silently did nothing). They are
 * ignored, as non-string keywords already are.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';
import { apiFn, resetApiMock } from './helpers/apiMock';

jest.mock('@/lib/api', () => require('./helpers/apiMock').apiMockModule());

import { ImportTemplateModal } from '@/components/pipeline/ImportTemplateModal';

beforeEach(() => {
  resetApiMock();
  apiFn('createPipelineTemplate').mockResolvedValue({ success: true, data: { template: {} } });
});

describe('ImportTemplateModal — loosely typed fields', () => {
  it('imports a template whose description and category are not strings, dropping them', async () => {
    render(<ImportTemplateModal canPublish onClose={jest.fn<AnyFn>()} onImported={jest.fn<AnyFn>()} />);
    fireEvent.change(screen.getByLabelText('Template JSON'), {
      target: { value: JSON.stringify({ name: 'svc', description: 5, category: ['x'], props: { stages: [] } }) },
    });
    fireEvent.click(screen.getByRole('button', { name: /Import template/ }));
    await waitFor(() => expect(apiFn('createPipelineTemplate')).toHaveBeenCalledTimes(1));
    expect(apiFn('createPipelineTemplate')).toHaveBeenCalledWith(expect.objectContaining({
      name: 'svc', description: undefined, category: 'general',
    }));
  });
});
