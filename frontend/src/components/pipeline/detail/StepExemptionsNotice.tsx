// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Overview's word on scan-step exemptions: which security steps of this
 * pipeline are exempted right now ("Exempt until …") or waiting for approval,
 * with the way to the Plugin security tab where they are managed. Renders
 * nothing while there are none — the usual state.
 */

import { ShieldOff } from 'lucide-react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { StepExemptionBadge, usePipelineStepExemptions } from '@/components/pipeline/security/step-exemption-read';
import { exemptionsByStep } from '@/lib/step-exemptions';

export function StepExemptionsNotice({ pipelineId, onOpenSecurity }: { pipelineId: string; onOpenSecurity: () => void }) {
  const read = usePipelineStepExemptions(pipelineId);
  const byStep = [...exemptionsByStep(read.data ?? []).values()];
  if (byStep.length === 0) return null;
  const active = byStep.filter((e) => e.active).length;
  return (
    <Card className="min-w-0" data-testid="step-exemptions-notice">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldOff className="h-5 w-5 text-warning" aria-hidden="true" />
          <h3 className="text-base font-semibold text-fg">Scan-step exemptions</h3>
        </div>
        <Button size="sm" variant="secondary" onClick={onOpenSecurity}>Manage</Button>
      </div>
      {active > 0 && (
        <p className="mb-2 text-sm text-fg-muted">
          {active === 1 ? 'One security scan step runs' : `${active} security scan steps run`} without stopping the pipeline when the scan fails.
        </p>
      )}
      <ul className="space-y-1 text-sm">
        {byStep.map((e) => (
          <li key={e.id} className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs text-fg">{e.stepKey}</span>
            <StepExemptionBadge exemption={e} />
          </li>
        ))}
      </ul>
    </Card>
  );
}
