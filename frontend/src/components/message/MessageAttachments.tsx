// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useEffect, useRef, useState } from 'react';
import { Paperclip, Download, X } from 'lucide-react';
import { TAP_TARGET } from '@/components/ui/responsive';
import api from '@/lib/api';
import { getAttachmentImageUrl } from '@/lib/attachment-image-cache';
import { triggerBlobDownload } from '@/lib/download';
import { formatBytes } from '@/lib/format';
import type { MessageAttachment } from '@/types';


/**
 * One attachment row. Images fetch their (auth-gated) bytes on mount and render
 * an inline preview via an object URL; everything else shows a download button
 * that fetches on click. The object URLs belong to the shared image cache
 * (`attachment-image-cache`), which revokes them.
 */
function AttachmentItem({ att }: { att: MessageAttachment }) {
  const isImage = att.contentType.startsWith('image/');
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  // Only fetch an image's bytes once its row is near the viewport (lazy). Where
  // IntersectionObserver is unavailable (jsdom/tests), default to visible so the
  // preview still loads.
  const [inView, setInView] = useState<boolean>(
    typeof IntersectionObserver === 'undefined',
  );

  useEffect(() => {
    if (!isImage || inView || typeof IntersectionObserver === 'undefined') return;
    const el = rowRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      // Prefetch a little before the row actually enters the viewport.
      { rootMargin: '200px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [isImage, inView]);

  useEffect(() => {
    if (!isImage || !inView) return;
    let ignore = false;
    // Shared cache: fetch the DOWNSCALED thumbnail once per attachment and reuse
    // the object URL across renders/mounts (keyed `:thumb` so it never collides
    // with a full-image entry). The server falls back to the original when no
    // thumbnail exists. The cache owns the URL's lifecycle — do NOT revoke here.
    getAttachmentImageUrl(`${att.id}:thumb`, () => api.fetchAttachmentBlob(att.id, { thumb: true }))
      .then((url) => { if (!ignore) setPreviewUrl(url); })
      .catch(() => { /* preview is best-effort; the row still shows the filename */ });
    return () => { ignore = true; };
  }, [att.id, isImage, inView]);

  const [downloadFailed, setDownloadFailed] = useState(false);

  const download = async () => {
    setDownloading(true);
    setDownloadFailed(false);
    try {
      triggerBlobDownload(await api.fetchAttachmentBlob(att.id), att.filename);
    } catch {
      setDownloadFailed(true);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div ref={rowRef} className="border border-default rounded-lg p-2 max-w-xs">
      {isImage && previewUrl && (
        <img src={previewUrl} alt={att.filename} loading="lazy" className="max-h-48 rounded mb-1 object-contain" />
      )}
      <div className="flex items-center gap-2 text-xs">
        <Paperclip className="w-3.5 h-3.5 text-fg-subtle shrink-0" />
        <span className="truncate flex-1 text-fg-muted" title={att.filename}>{att.filename}</span>
        <span className="text-fg-subtle shrink-0">{formatBytes(att.sizeBytes)}</span>
        <button
          type="button"
          onClick={download}
          disabled={downloading}
          className={`shrink-0 disabled:opacity-50 ${downloadFailed ? 'text-danger' : 'text-fg-subtle hover:text-brand'}`}
          aria-label={downloadFailed ? `Download of ${att.filename} failed — retry` : `Download ${att.filename}`}
          title={downloadFailed ? 'Download failed — click to retry' : `Download ${att.filename}`}
        >
          <Download className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}

/**
 * Renders a message's attachments. If `attachments` is supplied (e.g. embedded
 * in the thread payload) it's used directly — no fetch. Only when omitted does
 * it fetch by `messageId` (fallback). Renders nothing when there are none.
 */
export function MessageAttachments({ messageId, attachments }: { messageId: string; attachments?: MessageAttachment[] }) {
  const provided = attachments !== undefined;
  const [fetched, setFetched] = useState<MessageAttachment[]>([]);

  useEffect(() => {
    if (provided) return; // caller supplied the list — avoid an N+1 fetch
    let ignore = false;
    api.getMessageAttachments(messageId)
      .then((r) => { if (!ignore) setFetched(r.data?.attachments ?? []); })
      .catch(() => { if (!ignore) setFetched([]); });
    return () => { ignore = true; };
  }, [messageId, provided]);

  const items = provided ? attachments : fetched;
  if (items.length === 0) return null;

  return (
    <div className="mt-2 space-y-1.5">
      {items.map((a) => <AttachmentItem key={a.id} att={a} />)}
    </div>
  );
}

/** Uploaded-but-unsent attachments in a composer, each with a remove button. */
export function PendingAttachmentList({ attachments, onRemove, className = '' }: {
  attachments: readonly MessageAttachment[];
  onRemove: (id: string) => void;
  className?: string;
}) {
  if (attachments.length === 0) return null;
  return (
    <ul className={`space-y-1 ${className}`}>
      {attachments.map((a) => (
        <li key={a.id} className="flex items-center gap-2 text-xs bg-surface-muted rounded px-2 py-1">
          <Paperclip className="w-3 h-3 text-fg-subtle shrink-0" />
          <span className="truncate flex-1 text-fg-muted">{a.filename}</span>
          <span className="text-fg-subtle shrink-0">{formatBytes(a.sizeBytes)}</span>
          <button type="button" onClick={() => onRemove(a.id)} className={`text-fg-subtle hover:text-danger shrink-0 ${TAP_TARGET}`} aria-label={`Remove ${a.filename}`}>
            <X className="w-3.5 h-3.5" />
          </button>
        </li>
      ))}
    </ul>
  );
}
