// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { CopyButton } from '@/components/ui/CopyButton';
import { Button } from '@/components/ui/Button';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { useMutation } from '@/hooks/useMutation';
import api from '@/lib/api';
import { ApiError } from '@/lib/api/errors';
import { INDEX_MEDIA_TYPES, PARALLEL_MANIFEST_READS, mapInWaves, scanTagsForDigest } from '@/lib/registry-scan';

interface DeleteTagConfirmProps {
  repo: string;
  tagRef: string;
  onClose: () => void;
  onDeleted: (digest?: string) => void;
}

/**
 * The registry's 409 for a tag delete that would take more than the tag:
 * other tags share its image (`digest-shared-by-tags`), or a tagged multi-arch
 * index still lists it (`listed-by-tagged-index`).
 */
type DeleteRefusal =
  | { reason: 'digest-shared-by-tags'; digest: string; otherTags: string[] }
  | { reason: 'listed-by-tagged-index'; digest: string };

export function deleteRefusalOf(err: unknown): DeleteRefusal | null {
  if (!(err instanceof ApiError) || err.statusCode !== 409) return null;
  const d = err.details ?? {};
  if (typeof d.digest !== 'string') return null;
  if (d.reason === 'digest-shared-by-tags' && Array.isArray(d.otherTags)) {
    return { reason: d.reason, digest: d.digest, otherTags: d.otherTags.filter((t): t is string => typeof t === 'string') };
  }
  if (d.reason === 'listed-by-tagged-index') return { reason: d.reason, digest: d.digest };
  return null;
}

/** The tags in `repo` whose manifest is a multi-arch index listing `digest`. */
async function indexTagsListing(repo: string, digest: string, isCancelled: () => boolean): Promise<string[]> {
  const res = await api.listImageTags(repo);
  const found: string[] = [];
  await mapInWaves(res.data?.tags ?? [], PARALLEL_MANIFEST_READS, async (tag) => {
    try {
      const m = (await api.getImageManifest(repo, tag)).data;
      if (!m || !INDEX_MEDIA_TYPES.has(m.mediaType)) return;
      const children = (m.body as { manifests?: { digest?: string }[] } | null)?.manifests ?? [];
      if (children.some((c) => c.digest === digest)) found.push(tag);
    } catch {
      // An unreadable tag tells us nothing.
    }
  }, isCancelled);
  return found.sort();
}

/**
 * Destructive confirm for tag deletion. On open, resolves the tag → digest then
 * scans the repo's other tags for the ones that share it — those tags all stop
 * working, because distribution deletes manifests by digest. Renders
 * incremental progress so a slow registry doesn't show a blank modal for
 * seconds at a time.
 */
export function DeleteTagConfirm({ repo, tagRef, onClose, onDeleted }: DeleteTagConfirmProps) {
  const [digest, setDigest] = useState<string | null>(null);
  const [sharedTags, setSharedTags] = useState<string[]>([]);
  const [scanned, setScanned] = useState(0);
  const [totalToScan, setTotalToScan] = useState(0);
  const [extraTagCount, setExtraTagCount] = useState(0);
  const [scanning, setScanning] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let aborted = false;
    void (async () => {
      try {
        const manifest = await api.getImageManifest(repo, tagRef);
        if (aborted) return;
        const d = manifest.data?.digest ?? '';
        setDigest(d);

        const found = await scanTagsForDigest(repo, d, {
          isCancelled: () => aborted,
          onScope: (toScan, skipped) => { setTotalToScan(toScan); setExtraTagCount(skipped); },
          onProgress: setScanned,
        });
        if (found) {
          setSharedTags(found);
          setScanning(false);
        }
      } catch (err) {
        if (!aborted) {
          setError((err as Error).message);
          setScanning(false);
        }
      }
    })();
    return () => { aborted = true; };
  }, [repo, tagRef]);

  // A 409 refusal, and (for an index-held image) the tags of the index keeping it.
  const [refusal, setRefusal] = useState<DeleteRefusal | null>(null);
  const [keptBy, setKeptBy] = useState<string[] | null>(null);
  useEffect(() => {
    if (refusal?.reason !== 'listed-by-tagged-index') return;
    let cancelled = false;
    indexTagsListing(repo, refusal.digest, () => cancelled)
      .then((tags) => { if (!cancelled) setKeptBy(tags); })
      .catch(() => { if (!cancelled) setKeptBy([]); });
    return () => { cancelled = true; };
  }, [repo, refusal]);

  type DeleteResult = Awaited<ReturnType<typeof api.deleteImageManifest>>;
  // `ref` is the tag, or — once the registry refused it for shared tags and the
  // operator chose to — the digest, which removes every tag on it.
  const del = useMutation({
    fn: (ref: string) => { setError(null); setRefusal(null); setKeptBy(null); return api.deleteImageManifest(repo, ref); },
    scopeKey: `${repo}:${tagRef}`,
    onError: (err) => setRefusal(deleteRefusalOf(err)),
    onSuccess: (res) => onDeleted(res.data?.digest ?? digest ?? undefined),
    // Refused for step-up and confirmed in the global dialog: the replay deleted it.
    onStepUpResumed: (replay) => onDeleted((replay as DeleteResult | undefined)?.data?.digest ?? digest ?? undefined),
  });
  const submitting = del.pending;
  const submit = () => { void del.run(tagRef); };

  return (
    <Modal title="Delete tag" onClose={onClose} maxWidth="max-w-lg" busy={submitting}>
      <div className="space-y-3">
        <div className="text-sm text-fg-muted">
          You are about to delete the manifest pointed to by:
        </div>
        <div className="font-mono text-sm text-fg break-all">
          {repo}:{tagRef}
        </div>

        {scanning && (
          <div className="text-sm text-fg-muted">
            Scanning tags that share the digest… {scanned}/{totalToScan}
          </div>
        )}

        {digest && (
          <div className="text-xs text-fg-muted font-mono break-all flex items-center gap-2">
            <span className="flex-1">digest: {digest}</span>
            <CopyButton text={digest} />
          </div>
        )}

        {!scanning && (() => {
          // `sharedTags` includes the active tag — strip it so the count + list
          // reflects the *other* tags on this image.
          const others = sharedTags.filter((t) => t !== tagRef);
          if (others.length === 0) return null;
          return (
            <div className="p-3 text-sm border border-warning-border bg-warning-bg text-warning-strong rounded">
              <div className="font-medium mb-1">
                The following {others.length} other tag{others.length === 1 ? '' : 's'} share this digest, so the registry will refuse deleting this tag alone:
              </div>
              <ul className="font-mono text-xs space-y-0.5">
                {others.map((t) => <li key={t}>{t}</li>)}
              </ul>
              {extraTagCount > 0 && (
                <div className="text-xs mt-2 italic">…and {extraTagCount} more tag(s) not scanned.</div>
              )}
            </div>
          );
        })()}

        {!scanning && sharedTags.filter((t) => t !== tagRef).length === 0 && extraTagCount > 0 && (
          <div className="text-xs italic text-fg-muted">
            {extraTagCount} additional tag(s) were not scanned — they may also share this digest.
          </div>
        )}

        <div className="text-xs text-fg-muted">
          Note: distribution deletes the manifest by digest, so the registry refuses this delete while other tags share the image, and offers deleting the digest (all of those tags) instead. Blob layers stay on disk as orphans until the registry&apos;s garbage collector runs (a separate maintenance pass — deletion does not reclaim disk on its own). This action is audit-logged.
        </div>

        <ErrorAlert message={del.error ?? error} />

        {refusal?.reason === 'digest-shared-by-tags' && (
          <div className="p-3 text-sm border border-warning-border bg-warning-bg text-warning-strong rounded space-y-2" data-testid="delete-refusal">
            <div className="font-medium">Deleting {tagRef} alone is refused: these tags share its image.</div>
            <ul className="font-mono text-xs space-y-0.5">
              {refusal.otherTags.map((t) => <li key={t}>{t}</li>)}
            </ul>
            <Button variant="danger" size="sm" onClick={() => { void del.run(refusal.digest); }} disabled={submitting}>
              {`Delete the digest (removes all ${refusal.otherTags.length + 1} tags)`}
            </Button>
          </div>
        )}

        {refusal?.reason === 'listed-by-tagged-index' && (
          <div className="p-3 text-sm border border-default rounded text-fg-muted" data-testid="delete-refusal">
            {keptBy === null ? (
              'Looking for the multi-arch tag that lists this image…'
            ) : keptBy.length > 0 ? (
              <>Kept by the multi-arch tag{keptBy.length === 1 ? '' : 's'}{' '}
                <span className="font-mono text-fg">{keptBy.join(', ')}</span>: this image is one of its platforms. Delete that tag to remove it.</>
            ) : (
              'A multi-arch tag in this repository still lists this image as one of its platforms. Delete that tag to remove it.'
            )}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" size="sm" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button variant="danger" size="sm" onClick={submit} disabled={submitting || scanning}>
            {submitting ? 'Deleting…' : 'Delete'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
