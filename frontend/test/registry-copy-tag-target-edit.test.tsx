// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The copy modal's "Overwrite" prompt belongs to the target the copy was
 * submitted for. Editing the target afterwards must not let a second click
 * overwrite a DIFFERENT tag nobody was warned about.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, fireEvent, render, screen } from '@testing-library/react';

const mockCopyImage = jest.fn<AnyFn>();

jest.mock('@/lib/api', () => {
  const errors = jest.requireActual<typeof import('@/lib/api/errors')>('@/lib/api/errors');
  return {
    __esModule: true,
    default: { copyImage: (...a: unknown[]) => mockCopyImage(...a) },
    ApiError: errors.ApiError,
    ConflictError: errors.ConflictError,
  };
});
jest.mock('@/hooks/useImageTags', () => ({ __esModule: true, invalidateImageTags: jest.fn<AnyFn>() }));

import { ConflictError } from '@/lib/api/errors';
import { CopyTagModal } from '../src/components/registry/CopyTagModal';

beforeEach(() => { jest.clearAllMocks(); });

const targetInput = () => screen.getByLabelText('Target repo');

describe('CopyTagModal target edits', () => {
  it('drops the overwrite prompt when the target changes after a conflict', async () => {
    mockCopyImage.mockRejectedValueOnce(new ConflictError('exists', 409, 'CONFLICT', {
      reason: 'target-exists',
      existing: { ref: 'v1', digest: 'sha256:old' },
      requested: { digest: 'sha256:new' },
    }));
    render(<CopyTagModal sourceRepo="acme/app" sourceRef="v1" knownRepos={[]} onClose={jest.fn<AnyFn>()} onSuccess={jest.fn<AnyFn>()} />);

    fireEvent.change(targetInput(), { target: { value: 'acme/one' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy' })); });
    expect(await screen.findByRole('button', { name: /overwrite/i })).toBeInTheDocument();

    // A different target: the conflict was never shown for it.
    fireEvent.change(targetInput(), { target: { value: 'acme/two' } });

    expect(screen.queryByRole('button', { name: /overwrite/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeEnabled();
  });

  it('never suggests a public/ repository: nobody may copy into one', () => {
    const { container } = render(<CopyTagModal sourceRepo="acme/app" sourceRef="v1" knownRepos={['system/app', 'public/acme/lint']} onClose={jest.fn<AnyFn>()} onSuccess={jest.fn<AnyFn>()} />);
    expect([...container.ownerDocument.querySelectorAll('#copy-target-suggestions option')].map((o) => o.getAttribute('value'))).toEqual(['system/app']);
  });
});
