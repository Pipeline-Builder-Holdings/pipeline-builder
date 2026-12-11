// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The light half of scan-step exemptions on the pipeline page: the read and
 * the "Exempt until …" badge. Kept apart from the panel (its forms and
 * dialogs) because the Overview tab, which is in the page's first load, uses
 * them too.
 */

import { Badge } from '@/components/ui/Badge';
import { useFetch } from '@/hooks/useFetch';
import api from '@/lib/api';
import { formatDate } from '@/lib/format';
import type { StepExemptionView } from '@/types/step-exemptions';

/** The pipeline's exemptions, newest first. Shared by the steps table's badges and the panel. */
export function usePipelineStepExemptions(pipelineId: string) {
  return useFetch<StepExemptionView[]>(async (signal) => {
    const res = await api.listPipelineStepExemptions(pipelineId, { signal });
    if (!res.success || !res.data) throw new Error(res.message || 'Failed to load scan-step exemptions');
    return res.data.exemptions ?? [];
  }, [pipelineId]);
}

export type PipelineStepExemptionsRead = ReturnType<typeof usePipelineStepExemptions>;

/** The badge on a step that has an active exemption ("Exempt until …") or a pending request. */
export function StepExemptionBadge({ exemption }: { exemption: StepExemptionView }) {
  return (
    <span data-testid={`step-exemption-badge-${exemption.stepKey}`}>
      {exemption.active
        ? <Badge color="yellow">Exempt until {formatDate(exemption.expiresAt)}</Badge>
        : <Badge color="blue">Exemption pending</Badge>}
    </span>
  );
}
