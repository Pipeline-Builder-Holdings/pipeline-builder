// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { runnerVersionSummary } from '@/lib/pipeline-runners';

/**
 * A connector's version: "6.5.24 → 6.5.25 available" when its org's target is
 * newer, "6.5.25 Up to date" when it is current, the bare version when the
 * target is unknown, "Unknown" before its first pong. Used by Account
 * connectors and the operator fleet alike.
 */
export function RunnerVersionCell(r: { version: string | null; latestVersion: string | null; updateAvailable: boolean }) {
  const v = runnerVersionSummary(r);
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-1.5 text-sm" data-testid="runner-version">
      <span className={`font-mono ${r.version ? 'text-fg' : 'text-fg-subtle'}`}>{v.current}</span>
      {v.available && ' '}
      {v.available && (
        <span className="text-warning-strong font-medium">
          → <span className="font-mono">{v.available}</span> available
        </span>
      )}
      {v.upToDate && <span className="text-xs text-fg-muted">Up to date</span>}
    </span>
  );
}
