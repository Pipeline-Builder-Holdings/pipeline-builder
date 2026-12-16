// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { InlineLoading } from '@/components/ui/Loading';
import type { BuildEvent } from '@/hooks/useBuildStatus';

/** Text colour of a build event line, by its type. */
const EVENT_CLASS: Record<BuildEvent['type'], string> = {
  INFO: 'text-fg-muted',
  ROLLBACK: 'text-fg-muted',
  ERROR: 'text-danger',
  COMPLETED: 'text-success',
};

/**
 * The build progress log every create path (Upload, Wizard, AI Builder) shows
 * once its build is queued: each streamed event as a line, and a spinner while
 * the build still runs. Renders nothing before the first event.
 */
export function BuildLog({ events, building, buildingLabel, className = 'max-h-48' }: {
  events: readonly Pick<BuildEvent, 'type' | 'message'>[];
  building: boolean;
  buildingLabel: string;
  /** Height cap of the scrolling log. */
  className?: string;
}) {
  if (events.length === 0) return null;
  return (
    <div className={`rounded-lg border border-default bg-canvas p-3 overflow-y-auto ${className}`}>
      <p className="text-xs font-medium text-fg-muted mb-2">Build log</p>
      {/* Append-only stream: an event's position is its identity. */}
      {events.map((event, i) => (
        <div key={i} className={`text-xs font-mono py-0.5 ${EVENT_CLASS[event.type] ?? 'text-fg-muted'}`}>{event.message}</div>
      ))}
      {building && <InlineLoading className="mt-1 text-xs text-brand">{buildingLabel}</InlineLoading>}
    </div>
  );
}
