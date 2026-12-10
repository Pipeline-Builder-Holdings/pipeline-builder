// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import Link from 'next/link';
import { Server } from 'lucide-react';
import { RetryError } from '@/components/ui/RetryError';
import { SectionCard } from '@/components/ui/SectionCard';
import { useFetch } from '@/hooks/useFetch';
import api from '@/lib/api';
import type { PipelineRunnersDto } from '@/lib/api/domains/pipelines';
import { ApiError } from '@/lib/api/errors';
import { formatError } from '@/lib/constants';
import { ACCOUNT_CONNECTORS_HREF, connectorStatus, isLiveRunner } from '@/lib/pipeline-runners';

/**
 * Settings → Organization → Pipelines: the org's connectors in one line —
 * "2 connectors · default QA · 1 needs attention · Manage connectors →".
 * Everything about a connector lives on Account connectors. Renders nothing
 * while connectors are unavailable on the deployment.
 */
export function ConnectorsSummary({ orgId }: { orgId: string }) {
  const read = useFetch(
    async (signal): Promise<PipelineRunnersDto | null> => (await api.getPipelineRunners({ signal })).data ?? null,
    [orgId],
  );
  const dto = read.data;
  if (read.error && !dto) {
    if (read.error instanceof ApiError && read.error.code === 'RUNNERS_UNAVAILABLE') return null;
    return (
      <SectionCard icon={Server} title="Account connectors">
        <RetryError message={formatError(read.error, 'Could not load the account connectors')} onRetry={read.refetch} />
      </SectionCard>
    );
  }
  if (!dto || !dto.available) return null;

  const live = [...dto.own, ...dto.inherited].filter(isLiveRunner);
  const fallback = live.find((r) => r.isDefault);
  const attention = live.filter((r) => connectorStatus(r).needsAttention).length;
  const parts = [
    `${live.length} ${live.length === 1 ? 'connector' : 'connectors'}`,
    ...(fallback ? [`default ${fallback.label}`] : []),
    ...(attention > 0 ? [`${attention} ${attention === 1 ? 'needs' : 'need'} attention`] : []),
  ];
  return (
    <SectionCard icon={Server} title="Account connectors" description="Every pipeline run goes through a connector in the pipeline's AWS account.">
      <p className="text-sm" data-testid="connectors-summary">
        {parts.join(' · ')} · <Link href={ACCOUNT_CONNECTORS_HREF} className="action-link">Manage connectors →</Link>
      </p>
    </SectionCard>
  );
}
