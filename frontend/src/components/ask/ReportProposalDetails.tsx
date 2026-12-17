// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  REPORT_CADENCE_LABELS, REPORT_SCOPE_KIND_LABELS, REPORT_SECTIONS, REPORT_TEMPLATES, WEEK_START_LABELS,
  buildReportDefinitionRequest,
} from '@pipeline-builder/api-core/report-catalog';
import { Lock } from 'lucide-react';
import { useId } from 'react';
import { DescriptionList, type DescriptionItem } from '@/components/ui/DescriptionList';
import type { Proposal } from './proposal';
import { reportDraft, reportRecipientNames } from './proposal';

/** Where the server's own policy fills in a field the draft left out. */
const ORG_DEFAULT = 'Your organization’s default';

/**
 * The review body of a `report` proposal: the definition it creates, read
 * through the shared report catalog, and what it deliberately never turns on.
 *
 * Every label comes from the catalog, and the values shown are read off
 * `buildReportDefinitionRequest` of the re-read draft — the very body Create
 * sends — so nothing on screen differs from it.
 */
export function ReportProposalDetails({ p }: { p: Proposal }) {
  const sectionsLabel = useId();
  const draft = reportDraft(p);
  if (!draft) {
    return (
      <p className="text-2xs text-danger" data-testid="ask-report-invalid">
        This draft doesn&apos;t match what a report can be made of, so it can&apos;t be created. Ask again, or create
        the report on the Reports page.
      </p>
    );
  }

  const req = buildReportDefinitionRequest(draft);
  const template = REPORT_TEMPLATES[req.template];
  const locked = new Set((p.lockedSections ?? []).filter((s) => (req.sections as string[]).includes(s)));
  const names = reportRecipientNames(p, req.recipients);
  const projects = req.scope.projects ?? [];

  const items: DescriptionItem[] = [
    { label: 'Name', value: req.name },
    { label: 'Template', value: template.label },
    { label: 'Cadence', value: REPORT_CADENCE_LABELS[req.cadence] },
    { label: 'Timezone', value: req.timezone ?? ORG_DEFAULT },
    { label: 'Week starts', value: req.weekStart ? WEEK_START_LABELS[req.weekStart] : ORG_DEFAULT },
    {
      label: 'Covers',
      value: projects.length > 0
        ? `${REPORT_SCOPE_KIND_LABELS[req.scope.kind]}: ${projects.join(', ')}`
        : REPORT_SCOPE_KIND_LABELS[req.scope.kind],
    },
    { label: 'Recipients', value: names.length > 0 ? names.join(', ') : 'None yet — add them on the Reports page' },
  ];

  const count = req.recipients.length;
  return (
    <div className="space-y-2" data-testid="ask-report-draft">
      <DescriptionList items={items} variant="rows" />
      <div>
        <p id={sectionsLabel} className="text-2xs font-medium text-fg-muted">Sections</p>
        <ul aria-labelledby={sectionsLabel} className="mt-0.5 list-disc pl-5 text-2xs text-fg">
          {req.sections.map((id) => {
            const meta = REPORT_SECTIONS[id];
            const isLocked = locked.has(id) && meta.requiresFeature;
            return (
              <li key={id} data-testid={`ask-report-section-${id}`}>
                {meta.label}
                {isLocked && (
                  <span className="ml-1 inline-flex items-center gap-0.5 text-warning-strong">
                    <Lock className="h-3 w-3" aria-hidden="true" />
                    {' locked on your plan'}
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
