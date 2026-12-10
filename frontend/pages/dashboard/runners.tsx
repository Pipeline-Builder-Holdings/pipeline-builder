// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Organization → Account connectors: THE place a connector (pipeline runner)
 * is viewed and managed — its status, details, settings and upgrade, the
 * install instructions and the org's signing key. `?connector=<id>` opens and
 * scrolls to one connector (the pipeline page's errors link there).
 *
 * Read gate: `org_settings:write` (what `GET /pipelines/runners` asks for),
 * declared once on the nav entry (page-access derives it). Every write is
 * step-up gated and MFA-grade; a read-only session changes nothing.
 */

import { useRouter } from 'next/router';
import { DashboardLayout } from '@/components/ui/DashboardLayout';
import { AccessDenied } from '@/components/ui/AccessDenied';
import { LoadingPage } from '@/components/ui/Loading';
import { RunnersDashboard } from '@/components/runners/RunnersDashboard';
import { useAuthGuard } from '@/hooks/useAuthGuard';
import { CONNECTOR_QUERY } from '@/lib/pipeline-runners';

export default function RunnersPage() {
  const { accessDenied, isReady, user, organizations, isReadOnly } = useAuthGuard();
  const router = useRouter();
  const focus = router.isReady ? router.query[CONNECTOR_QUERY] : undefined;
  if (accessDenied) return <AccessDenied denial={accessDenied} />;
  if (!isReady || !user) return <LoadingPage />;
  // A team's parent, for its signing key's "Inherit from …".
  const parentOrgName = organizations?.find((o) => o.id === user.organizationId)?.parentOrgName;
  return (
    <DashboardLayout title="Account connectors" subtitle="Every connector in your AWS accounts: its status, its settings and its upgrade">
      <RunnersDashboard readOnly={!!isReadOnly} parentOrgName={parentOrgName} focusId={typeof focus === 'string' ? focus : null} />
    </DashboardLayout>
  );
}
