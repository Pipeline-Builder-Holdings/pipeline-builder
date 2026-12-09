// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Manifest delete answers 409 with `details.reason` when deleting by tag would
 * take more than that tag:
 *  - `digest-shared-by-tags` (+ `otherTags`): other tags share the image — the
 *    confirm lists them and offers deleting the DIGEST (all of them) instead;
 *    a bulk delete whose selection covers every sharing tag deletes the digest.
 *  - `listed-by-tagged-index`: a tagged multi-arch index still lists the image —
 *    the confirm says which tag keeps it, and offers no digest delete.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ApiError } from '../src/lib/api/errors';
import { DeleteTagConfirm } from '../src/components/registry/DeleteTagConfirm';
import { BulkDeleteConfirm } from '../src/components/registry/BulkDeleteConfirm';

const listImageTags = jest.fn<AnyFn>();
const getImageManifest = jest.fn<AnyFn>();
const deleteImageManifest = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    listImageTags: (...a: unknown[]) => listImageTags(...a),
    getImageManifest: (...a: unknown[]) => getImageManifest(...a),
    deleteImageManifest: (...a: unknown[]) => deleteImageManifest(...a),
  },
}));

const D = 'sha256:aaa';
const INDEX = 'sha256:idx';
const MANIFESTS: Record<string, { digest: string; mediaType: string; body: unknown }> = {
  v1: { digest: D, mediaType: 'application/vnd.oci.image.manifest.v1+json', body: {} },
  latest: { digest: D, mediaType: 'application/vnd.oci.image.manifest.v1+json', body: {} },
  stable: { digest: D, mediaType: 'application/vnd.oci.image.manifest.v1+json', body: {} },
  multi: { digest: INDEX, mediaType: 'application/vnd.oci.image.index.v1+json', body: { manifests: [{ digest: D }, { digest: 'sha256:arm' }] } },
};

const shared = (ref: string, otherTags: string[]) => new ApiError(
  `app:${ref} shares its image with ${otherTags.join(', ')}; deleting it would remove those tags too. Delete ${D} to remove them all.`,
  409, 'CONFLICT', { reason: 'digest-shared-by-tags', digest: D, otherTags },
);

beforeEach(() => {
  jest.clearAllMocks();
  getImageManifest.mockImplementation((_repo: string, ref: string) =>
    MANIFESTS[ref] ? Promise.resolve({ data: MANIFESTS[ref] }) : Promise.reject(new ApiError('nope', 404)));
});

describe('DeleteTagConfirm — 409 refusals', () => {
  it('digest-shared-by-tags: shows the message, lists the other tags, and deletes the digest on request', async () => {
    listImageTags.mockResolvedValue({ data: { tags: ['v1', 'latest', 'stable'] } });
    deleteImageManifest.mockImplementation((_repo: string, ref: string) => (ref === D
      ? Promise.resolve({ data: { name: 'app', digest: D, deleted: true } })
      : Promise.reject(shared('v1', ['latest', 'stable']))));
    const onDeleted = jest.fn<AnyFn>();
    render(<DeleteTagConfirm repo="app" tagRef="v1" onClose={() => {}} onDeleted={onDeleted} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    expect(await screen.findByText(/shares its image with latest, stable/)).toBeInTheDocument();
    const refusal = screen.getByTestId('delete-refusal');
    expect(refusal).toHaveTextContent('latest');
    expect(refusal).toHaveTextContent('stable');
    fireEvent.click(screen.getByRole('button', { name: 'Delete the digest (removes all 3 tags)' }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith(D));
    expect(deleteImageManifest).toHaveBeenLastCalledWith('app', D);
  });

  it('listed-by-tagged-index: says which multi-arch tag keeps the image and offers no digest delete', async () => {
    listImageTags.mockResolvedValue({ data: { tags: ['multi', 'v1'] } });
    deleteImageManifest.mockRejectedValue(new ApiError(
      `app@${D} is a per-architecture image of a multi-arch tag that is still in place; delete that tag instead.`,
      409, 'CONFLICT', { reason: 'listed-by-tagged-index', digest: D },
    ));
    render(<DeleteTagConfirm repo="app" tagRef="v1" onClose={() => {}} onDeleted={jest.fn<AnyFn>()} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    expect(await screen.findByText(/per-architecture image of a multi-arch tag/)).toBeInTheDocument();
    expect(await screen.findByText(/Kept by the multi-arch tag/)).toBeInTheDocument();
    expect(screen.getByTestId('delete-refusal')).toHaveTextContent('multi');
    expect(screen.queryByRole('button', { name: /Delete the digest/ })).not.toBeInTheDocument();
  });
});

describe('BulkDeleteConfirm — digest-shared-by-tags', () => {
  async function run(refs: string[]) {
    const onProgress = jest.fn<AnyFn>();
    const onDone = jest.fn<AnyFn>();
    render(<BulkDeleteConfirm repo="app" refs={refs} onClose={() => {}} onProgress={onProgress} onDone={onDone} />);
    await screen.findByText(/distinct digest|point at distinct digests/);
    fireEvent.click(screen.getByRole('button', { name: `Delete ${refs.length}` }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    return { onProgress, onDone };
  }

  it('deletes the digest when the selection covers every tag sharing it', async () => {
    deleteImageManifest.mockImplementation((_repo: string, ref: string) => (ref === D
      ? Promise.resolve({ data: { name: 'app', digest: D, deleted: true } })
      : Promise.reject(shared(ref, ['latest']))));
    const { onDone } = await run(['v1', 'latest']);
    expect(deleteImageManifest).toHaveBeenLastCalledWith('app', D);
    expect(onDone).toHaveBeenCalledWith({ succeeded: 2, failed: 0 });
  });

  it('never deletes the digest when an unselected tag shares it: the group fails with the server message', async () => {
    deleteImageManifest.mockImplementation((_repo: string, ref: string) => Promise.reject(shared(ref, ['latest', 'stable'])));
    const { onDone, onProgress } = await run(['v1', 'latest']);
    expect(deleteImageManifest).not.toHaveBeenCalledWith('app', D);
    expect(onDone).toHaveBeenCalledWith({ succeeded: 0, failed: 2 });
    expect(onProgress).toHaveBeenCalledWith('v1', undefined, expect.objectContaining({ message: expect.stringMatching(/shares its image/) }));
  });
});
