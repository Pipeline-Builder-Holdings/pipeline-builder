// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { ReactNode } from 'react';
import { Lock } from 'lucide-react';
import { LinkButton } from '@/components/ui/LinkButton';
import { StatCard } from '@/components/ui/StatCard';
import { FEATURE_METADATA } from '@/lib/feature-flags';
import { featureUpsellHref } from '@/lib/feature-gates';
import { SectionHeading } from './ReportHelpers';

/** Where an `advanced_reporting` upsell sends the viewer (the add-on card on the billing page). */
export const ADVANCED_REPORTING_HREF = featureUpsellHref('advanced_reporting');

interface AdvancedReportingUpsellProps {
  /** The section heading above the locked panel. */
  heading: string;
  /** What the add-on unlocks here, after "Advanced Reporting —". */
  subject: string;
  /** Blank stat-card labels for the blurred sample; ignored when `sample` is given. */
  labels?: readonly string[];
  /** A custom blurred sample (a table, cards with badges). */
  sample?: ReactNode;
  /** The sentence that says what the viewer would see. */
  children: ReactNode;
}

/**
 * The locked teaser every `advanced_reporting` report shows a viewer without the
 * entitlement: a blurred, inert sample behind a lock and a billing CTA. Nothing
 * behind it is real data, and the tab fetches nothing while it shows.
 */
export function AdvancedReportingUpsell({ heading, subject, labels = [], sample, children }: AdvancedReportingUpsellProps) {
  const meta = FEATURE_METADATA.advanced_reporting;
  return (
    <div>
      <SectionHeading>{heading}</SectionHeading>
      <div className="relative overflow-hidden rounded-lg border border-default">
        {/* Blurred, inert sample behind the overlay — decorative only. */}
        <div className="p-4 blur-[3px] opacity-60 select-none pointer-events-none" aria-hidden="true">
          {sample ?? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {labels.map((label) => <StatCard key={label} variant="detailed" label={label} value="—" />)}
            </div>
          )}
        </div>
        {/* Overlay: the real, accessible content + CTA. */}
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-surface/70 backdrop-blur-[1px] px-6 py-8 text-center">
          <span className="inline-flex items-center justify-center w-10 h-10 rounded-full bg-info-bg text-brand">
            <Lock className="w-5 h-5" aria-hidden="true" />
          </span>
          <h4 className="text-base font-semibold text-fg">{meta.label} &mdash; {subject}</h4>
          <p className="max-w-md text-sm text-fg-muted">{children} {meta.description}.</p>
          <LinkButton href={ADVANCED_REPORTING_HREF} size="sm" className="mt-1">
            Unlock Advanced Reporting
          </LinkButton>
        </div>
      </div>
    </div>
  );
}
