// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Organization → Account connectors: the org's connectors (pipeline runners)
 * with their version against the org's target and the upgrade of each — one
 * click for a connector set up with `--self-upgrade` (step-up gated and
 * MFA-grade, followed stage by stage), or the setup-account command to run by
 * hand. Configuration stays in Settings → Organization → Pipelines.
 *
 * Read gate: `org_settings:write` (what `GET /pipelines/runners` asks for),
 * declared once on the nav entry (page-access derives it).
 */

import { DashboardLayout } from '@/components/ui/DashboardLayout';
import { AccessDenied } from '@/components/ui/AccessDenied';
import { LinkButton } from '@/components/ui/LinkButton';
import { LoadingPage } from '@/components/ui/Loading';
import { RunnersDashboard } from '@/components/runners/RunnersDashboard';
import { useAuthGuard } from '@/hooks/useAuthGuard';
import { PIPELINE_RUNNERS_HREF } from '@/lib/pipeline-runners';

export default function RunnersPage() {
  const { accessDenied, isReady, user, isReadOnly } = useAuthGuard();
  if (accessDenied) return <AccessDenied denial={accessDenied} />;
  if (!isReady || !user) return <LoadingPage />;
  return (
    <DashboardLayout
      title="Account connectors"
      subtitle="Each connector's version, and its upgrade"
      actions={<LinkButton href={PIPELINE_RUNNERS_HREF} variant="secondary" size="sm">Connector settings</LinkButton>}
    >
      <RunnersDashboard readOnly={!!isReadOnly} />
    </DashboardLayout>
  );
}
