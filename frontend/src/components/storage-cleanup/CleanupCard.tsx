// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { createContext, useContext, useEffect, useId, type ReactNode } from 'react';
import Link from 'next/link';
import type { LucideIcon } from 'lucide-react';
import { Card } from '@/components/ui/Card';
import { RetryError } from '@/components/ui/RetryError';
import { READ_ONLY_REASON } from '@/components/ui/ReadOnlyNotice';
import { ApiError } from '@/lib/api/errors';
import { formatError } from '@/lib/constants';
import type { CleanupCardId } from '@/lib/storage-cleanup';

/**
 * Where a card stands, for the page's "Nothing to clean up" state: `work` —
 * it shows something reclaimable; `empty` — it loaded and there is nothing;
 * `hidden` — the viewer may not use its tool (a 403) or it has nothing to say.
 */
export type CleanupCardStatus = 'loading' | 'work' | 'empty' | 'hidden' | 'error';

/** The page's collector of card statuses. */
export const CleanupStatusContext = createContext<(id: CleanupCardId, status: CleanupCardStatus) => void>(() => {});

/** Report this card's status to the page (re-reported whenever it changes). */
export function useReportStatus(id: CleanupCardId, status: CleanupCardStatus): void {
  const report = useContext(CleanupStatusContext);
  useEffect(() => { report(id, status); }, [report, id, status]);
}

/** A refusal is "this viewer may not use the tool": hide the card, don't call it an error. */
export function isForbidden(error: Error | null): boolean {
  return error instanceof ApiError && error.statusCode === 403;
}

/**
 * A link to the tool that acts. When the action WRITES and the session is
 * read-only (impersonation), the backend would refuse it, so it is shown as
 * text that says why instead of a link that dead-ends on a 403.
 */
export function ActionLink({ href, label, write = false, readOnly = false }: {
  href: string;
  label: string;
  /** Following it leads to a change (retire, restore, run, edit). */
  write?: boolean;
  readOnly?: boolean;
}) {
  if (write && readOnly) {
    return (
      <span className="text-sm text-fg-subtle" title={READ_ONLY_REASON}>
        {label}: Needs a writable session
      </span>
    );
  }
  return (
    <Link href={href} className="text-sm font-medium text-brand underline-offset-2 hover:underline">
      {label}
    </Link>
  );
}

/**
 * One overview card: its own loading, error (with Retry) and body, so a slow
 * or failing summary never holds up the rest of the page. A 403 renders
 * nothing — the viewer cannot use that tool, which is not an error to fix.
 */
export function CleanupCard({ title, icon: Icon, loading, error, onRetry, children, footer, testId }: {
  title: string;
  icon: LucideIcon;
  loading: boolean;
  error: Error | null;
  onRetry: () => void;
  children?: ReactNode;
  footer?: ReactNode;
  testId: string;
}) {
  const headingId = useId();
  if (isForbidden(error)) return null;
  return (
    <Card as="section" aria-labelledby={headingId} data-testid={testId} className="flex flex-col">
      <h3 id={headingId} className="h3 mb-2 flex items-center gap-2">
        <Icon className="h-4 w-4 text-fg-muted" aria-hidden />
        {title}
      </h3>
      <div className="flex-1 text-sm text-fg">
        {error ? (
          <RetryError message={formatError(error)} onRetry={onRetry} />
        ) : loading ? (
          <p className="text-fg-subtle" role="status">Loading…</p>
        ) : children}
      </div>
      {footer && !error && !loading && (
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-default pt-3">{footer}</div>
      )}
    </Card>
  );
}
