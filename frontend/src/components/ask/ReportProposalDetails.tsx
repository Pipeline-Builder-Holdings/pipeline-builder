// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  REPORT_CADENCE_LABELS, REPORT_SCOPE_KIND_LABELS, REPORT_SECTIONS, REPORT_TEMPLATES, WEEK_START_LABELS,
  type ReportSectionId,
} from '@pipeline-builder/api-core/report-catalog';
import { Lock } from 'lucide-react';
import { DescriptionList, type DescriptionItem } from '@/components/ui/DescriptionList';
import type { Proposal } from './proposal';
import { reportDraft, reportRecipientNames } from './proposal';

/** Where the server's own policy fills in a field the draft left out. */
const ORG_DEFAULT = 'Your organization’s default';

/**
 * The review body of a `report` proposal: the definition it creates, read
 * through the shared report catalog, and what it deliberately never turns on.
 *
 * Every label comes from the catalog, and the values shown are the re-read
 * draft's — the same object the commit builds its request from — so nothing on
 * screen differs from what Create sends.
 */
export function ReportProposalDetails({ p }: { p: Proposal }) {
  const draft = reportDraft(p);
  if (!draft) {
    return (
      <p className="text-2xs text-danger" data-testid="ask-report-invalid">
        This draft doesn&apos;t match what a report can be made of, so it can&apos;t be created. Ask again, or create
        the report on the Reports page.
      </p>
    );
  }

  const template = REPORT_TEMPLATES[draft.template];
  // Empty means the template's own sections — exactly what the request will carry.
  const sections: readonly ReportSectionId[] = draft.sections.length > 0 ? draft.sections : template.sections;
  const locked = new Set((p.lockedSections ?? []).filter((s) => sections.includes(s as ReportSectionId)));
  const names = reportRecipientNames(p, draft.recipientIds);
  const projects = draft.scope.kind === 'projects' ? [...new Set(draft.scope.projects ?? [])] : [];

  const items: DescriptionItem[] = [
    { label: 'Name', value: draft.name },
    { label: 'Template', value: template.label },
    { label: 'Cadence', value: REPORT_CADENCE_LABELS[draft.cadence] },
    { label: 'Timezone', value: draft.timezone ?? ORG_DEFAULT },
    { label: 'Week starts', value: draft.weekStart ? WEEK_START_LABELS[draft.weekStart] : ORG_DEFAULT },
    {
      label: 'Covers',
      value: projects.length > 0
        ? `${REPORT_SCOPE_KIND_LABELS[draft.scope.kind]}: ${projects.join(', ')}`
        : REPORT_SCOPE_KIND_LABELS[draft.scope.kind],
    },
    { label: 'Recipients', value: names.length > 0 ? names.join(', ') : 'None yet — add them on the Reports page' },
  ];

  const count = draft.recipientIds.length;
  return (
    <div className="space-y-2" data-testid="ask-report-draft">
      <DescriptionList items={items} variant="rows" />
      <div>
        <p className="text-2xs font-medium text-fg-muted">Sections</p>
        <ul className="mt-0.5 list-disc pl-5 text-2xs text-fg">
          {sections.map((id) => {
            const meta = REPORT_SECTIONS[id];
            const isLocked = locked.has(id) && meta.requiresFeature;
            return (
              <li key={id} data-testid={`ask-report-section-${id}`}>
                {meta.label}
                {isLocked && (
                  <span className="ml-1 inline-flex items-center gap-0.5 text-warning-strong">
                    <Lock className="h-3 w-3" aria-hidden="true" />
                    {" locked on your plan"}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
        {locked.size > 0 && (
          <p className="mt-0.5 text-2xs text-fg-muted">
            A locked section shows as locked in the report, and the rest of the report is still delivered.
          </p>
        )}
      </div>
      <ul className="space-y-0.5 text-2xs text-fg-muted">
        <li><strong className="text-fg">Auto-send off</strong> — the report lead reviews each run before it is sent.</li>
        <li>
          <strong className="text-fg">AI summary off</strong> — it can be turned on later on the Reports page, where it
          uses your organization&apos;s own saved key.
        </li>
        <li data-testid="ask-report-delivery">
          {`When published: emailed to ${count} ${count === 1 ? 'recipient' : 'recipients'}, shown in-app to report readers, and posted to your organization’s enabled Slack/Teams alert destinations.`}
        </li>
      </ul>
    </div>
  );
}
