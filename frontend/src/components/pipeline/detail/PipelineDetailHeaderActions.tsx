// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** The pipeline detail page's header actions: run, edit, duplicate, save as template, delete. */

import { Copy, LayoutTemplate, Pencil, Play, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { LoadingSpinner } from '@/components/ui/Loading';
import { TAP_TARGET } from '@/components/ui/responsive';

/**
 * Why someone can't run, edit or delete a pipeline: it is another org's (a
 * parent org's public one, seen from a team), they lack `pipelines:write`, or
 * its rung is closed to them (another author's private draft, a public one
 * without `pipelines:publish`).
 */
export function pipelineReadOnlyReason(pipeline: { orgId: string }, viewer: { orgId?: string; canWrite: boolean }): string {
  if (viewer.orgId && pipeline.orgId !== viewer.orgId) return 'Read-only: shared by your parent organization. Duplicate it to make your own.';
  if (!viewer.canWrite) return 'Requires pipelines:write';
  return 'Read-only: its visibility keeps it to its author or to publishers';
}

const ACTION_CLASS = `inline-flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed max-sm:flex-[1_1_40%] ${TAP_TARGET}`;

interface PipelineDetailHeaderActionsProps {
  canEdit: boolean;
  /** Why run / edit / delete are off when `canEdit` is false (see {@link pipelineReadOnlyReason}). */
  readOnlyReason: string;
  canWriteTemplate: boolean;
  /** `pipelines:write`: a copy is a new pipeline in the viewer's own org (so a parent org's read-only one can be copied too). */
  canDuplicate: boolean;
  triggering: boolean;
  hasRuns: boolean;
  onTrigger: () => void;
  onEdit: () => void;
  onSaveTemplate: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

export function PipelineDetailHeaderActions({
  canEdit, readOnlyReason, canWriteTemplate, canDuplicate, triggering, hasRuns, onTrigger, onEdit, onSaveTemplate, onDuplicate, onDelete,
}: PipelineDetailHeaderActionsProps) {
  return (
    // On a phone the actions share the width two by two, as 44px targets.
    <div className="flex flex-wrap items-center gap-2 max-sm:w-full">
      <Button
        onClick={onTrigger}
        disabled={triggering}
        className={ACTION_CLASS}
        disabledReason={canEdit ? undefined : readOnlyReason}
      >
        {triggering ? <LoadingSpinner size="sm" /> : <Play className="w-4 h-4" />}
        {hasRuns ? 'Re-run' : 'Run pipeline'}
      </Button>
      <Button
        variant="secondary"
        onClick={onEdit}
        className={ACTION_CLASS}
        disabledReason={canEdit ? undefined : readOnlyReason}
      >
        <Pencil className="w-4 h-4" /> Edit
      </Button>
      <Button
        variant="secondary"
        onClick={onDuplicate}
        className={ACTION_CLASS}
        disabledReason={canDuplicate ? undefined : 'Requires pipelines:write'}
        title="Start a new pipeline from a copy of this one"
      >
        <Copy className="w-4 h-4" /> Duplicate
      </Button>
      <Button
        variant="secondary"
        onClick={onSaveTemplate}
        disabled={!canWriteTemplate}
        className={ACTION_CLASS}
        title={canWriteTemplate ? 'Save this pipeline as a reusable golden-path template' : 'Requires templates:write'}
      >
        <LayoutTemplate className="w-4 h-4" /> Save as template
      </Button>
      <Button
        variant="danger"
        onClick={onDelete}
        className={ACTION_CLASS}
        disabledReason={canEdit ? undefined : readOnlyReason}
      >
        <Trash2 className="w-4 h-4" /> Delete
      </Button>
    </div>
  );
}
