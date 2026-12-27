// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A pipeline made from a template says so, and says when that template has
 * changed since: "updated since" with the version it was made from (or last
 * reviewed against) and the current one, a View changes diff of the template
 * body between the two, and Mark as reviewed, which moves the pipeline's
 * baseline to the current version. Nothing from the template is ever applied
 * to the pipeline from here: what to take over is the pipeline owner's call,
 * made in Edit.
 */

import { useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { InfoAlert } from '@/components/ui/InfoAlert';
import { Modal } from '@/components/ui/Modal';
import { WarningAlert } from '@/components/ui/WarningAlert';
import { useFetch } from '@/hooks/useFetch';
import { useMutation } from '@/hooks/useMutation';
import api from '@/lib/api';
import { diffLines, type DiffLine } from '@/lib/line-diff';
import type { Pipeline, PipelineTemplate } from '@/types';

/** JSON with object keys sorted, pretty-printed, so key order never reads as a change. */
function stableJson(value: unknown): string {
  return JSON.stringify(value ?? null, (_key, v: unknown) => (
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : v
  ), 2);
}

/** The template body's change between two versions, as a unified line diff per half. */
export function templateBodyDiff(
  before: { props: unknown; inputs: unknown } | null | undefined,
  after: { props: unknown; inputs: unknown },
): { props: DiffLine[]; inputs: DiffLine[] } {
  return {
    props: diffLines(before ? stableJson(before.props) : null, stableJson(after.props)),
    inputs: diffLines(before ? stableJson(before.inputs) : null, stableJson(after.inputs)),
  };
}

function DiffBlock({ label, lines }: { label: string; lines: DiffLine[] }) {
  const changed = lines.some((l) => l.op !== 'same');
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium text-fg">{label}{changed ? '' : ' — unchanged'}</p>
      {changed && (
        <pre className="max-h-80 overflow-auto rounded-md border border-default bg-surface-muted p-2 text-2xs leading-5" data-testid={`template-diff-${label.toLowerCase()}`}>
          {lines.map((l, i) => (
            <div key={i} className={l.op === 'add' ? 'bg-success-bg text-success-strong' : l.op === 'del' ? 'bg-danger-bg text-danger-strong' : 'text-fg-muted'}>
              {l.op === 'add' ? '+ ' : l.op === 'del' ? '- ' : '  '}{l.text}
            </div>
          ))}
        </pre>
      )}
    </div>
  );
}

export function PipelineTemplateNotice({ pipeline, viewerOrgId, canEdit, onReviewed, className = '' }: {
  pipeline: Pick<Pipeline, 'id' | 'templateId' | 'templateName' | 'templateVersion' | 'templateSnapshot'>;
  /** The viewer's org: its own template links to My templates, another org's to the Catalog. */
  viewerOrgId?: string;
  /** Mark as reviewed writes the pipeline: the same gate as Edit. */
  canEdit: boolean;
  onReviewed: () => void;
  className?: string;
}) {
  const [showDiff, setShowDiff] = useState(false);
  const templateId = pipeline.templateId ?? null;
  // `missing` when the template is gone or no longer visible (deleted, unshared).
  const { data } = useFetch(async (): Promise<{ template: PipelineTemplate } | { missing: true } | null> => {
    if (!templateId) return null;
    try {
      const res = await api.getPipelineTemplate(templateId);
      return res.data?.template ? { template: res.data.template } : { missing: true };
    } catch {
      return { missing: true };
    }
  }, [templateId]);

  const review = useMutation({
    fn: () => api.reviewPipelineTemplateChanges(pipeline.id),
    errorFallback: 'Could not mark the template changes as reviewed',
    toast: { success: 'Marked as reviewed', error: true },
    onSuccess: () => { setShowDiff(false); onReviewed(); },
  });

  if (!templateId || !data) return null;
  const name = pipeline.templateName ?? 'a template';

  if ('missing' in data) {
    return (
      <InfoAlert
        className={className}
        message={<span data-testid="template-notice">Created from the template <strong>{name}</strong>, which is no longer available.</span>}
      />
    );
  }

  const { template } = data;
  const from = pipeline.templateVersion ?? 1;
  const tab = viewerOrgId && template.orgId !== viewerOrgId ? 'catalog' : 'mine';
  const link = <Link href={`/dashboard/templates?tab=${tab}&name=${encodeURIComponent(template.name)}`} className="action-link">{template.name}</Link>;

  if (template.version <= from) {
    return (
      <p className={`text-xs text-fg-subtle ${className}`} data-testid="template-notice">
        Created from the template {link} (version {from}).
      </p>
    );
  }

  const diff = templateBodyDiff(pipeline.templateSnapshot, template);
  return (
    <>
      <WarningAlert
        className={className}
        message={(
          <span data-testid="template-notice" className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>
              The template {link} has changed since this pipeline was {pipeline.templateVersion ? 'made from it' : 'created'} (version {from} → {template.version}).
              {' '}Nothing changes here unless you edit the pipeline.
            </span>
            <span className="flex items-center gap-2">
              <Button variant="secondary" size="xs" onClick={() => setShowDiff(true)}>View changes</Button>
              {canEdit && (
                <Button variant="ghost" size="xs" onClick={() => void review.run()} loading={review.pending}>Mark as reviewed</Button>
              )}
            </span>
          </span>
        )}
      />
      {showDiff && (
        <Modal
          title={`What changed in “${template.name}”`}
          onClose={() => setShowDiff(false)}
          maxWidth="max-w-3xl"
          footer={(
            <div className="flex justify-end gap-3">
              <Button variant="secondary" onClick={() => setShowDiff(false)}>Close</Button>
              {canEdit && <Button onClick={() => void review.run()} loading={review.pending}>Mark as reviewed</Button>}
            </div>
          )}
        >
          <div className="space-y-4">
            <p className="text-sm text-fg-muted">
              Version {from} → {template.version} of the template.
              {pipeline.templateSnapshot ? '' : ' The version this pipeline was made from was not kept, so this shows the whole current template.'}
              {' '}To take any of it over, edit the pipeline.
            </p>
            <DiffBlock label="Props" lines={diff.props} />
            <DiffBlock label="Inputs" lines={diff.inputs} />
          </div>
        </Modal>
      )}
    </>
  );
}
