// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { ReactNode } from 'react';

/**
 * One titled block of a moderation review — the heading style shared by
 * `ReviewDiffView` and `SubmissionReviewSection`, which render side by side.
 */
/** A scan count, or a dash when there is none. */
export const count = (n: number | null | undefined) => (n == null ? '—' : String(n));

export function Section({ title, children, testId }: { title: string; children: ReactNode; testId?: string }) {
  return (
    <section className="space-y-2" data-testid={testId}>
      <h4 className="text-sm font-semibold text-fg">{title}</h4>
      {children}
    </section>
  );
}
