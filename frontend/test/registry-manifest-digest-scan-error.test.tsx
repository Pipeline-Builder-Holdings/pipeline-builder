// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The manifest pane's "Other tags pointing to this digest" panel is the
 * blast radius of a delete. When the scan fails that radius is UNKNOWN — the
 * panel must say so, never "(none)" / "No other tags share this digest".
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen } from '@testing-library/react';

const mockScan = jest.fn<AnyFn>();
jest.mock('@/lib/registry-scan', () => ({ __esModule: true, scanTagsForDigest: (...a: unknown[]) => mockScan(...a) }));

import { ManifestDetail } from '../src/components/registry/ManifestDetail';
import type { RegistryManifestKind } from '@/types';

const kind = {
  kind: 'unknown',
  reason: 'Unrecognised media type',
  manifest: { digest: 'sha256:abc', mediaType: 'x', body: {} },
} as unknown as RegistryManifestKind;

describe('ManifestDetail tags-for-digest scan failure', () => {
  it('reports the failure instead of claiming no other tags share the digest', async () => {
    mockScan.mockRejectedValueOnce(new Error('registry unreachable'));
    render(<ManifestDetail kind={kind} loading={false} error={null} breadcrumbs={[{ label: 'acme/app:v1' }]} repo="acme/app" activeTag="v1" />);

    expect(await screen.findByText(/could not check.*registry unreachable/i)).toBeInTheDocument();
    expect(screen.queryByText('(none)')).not.toBeInTheDocument();
    expect(screen.queryByText(/no other tags share this digest/i)).not.toBeInTheDocument();
  });
});
