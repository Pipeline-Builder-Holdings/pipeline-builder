// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import Link from 'next/link';
import { Code, BookOpen, KeyRound } from 'lucide-react';
import { useAuthGuard } from '@/hooks/useAuthGuard';
import { LoadingPage } from '@/components/ui/Loading';
import { DashboardLayout } from '@/components/ui/DashboardLayout';
import { SectionCard } from '@/components/ui/SectionCard';
import { CodeBlock, EndpointChip } from '@/components/ui/CodeBlock';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { ACCESS_KEYS_HREF } from '@/lib/security-links';
import { helpTopicHref } from '@/components/help/section-anchor';

interface ServiceRow { name: string; purpose: string; prefixes: string[] }

/**
 * Services exposed through the gateway, with the browser-reachable `/api/*`
 * prefix each one serves. Sourced from the nginx gateway route table — these are
 * the paths the SPA (and any developer's tooling) can call from the app origin.
 * `test/review-pages-api-catalog-routes.test.tsx` fails when the gateway gains a
 * prefix this list does not name.
 */
const SERVICES: ServiceRow[] = [
  { name: 'Platform', purpose: 'Auth, users, organizations, invitations, RBAC, audit, config, SCIM provisioning', prefixes: ['/api/auth', '/api/user', '/api/users', '/api/organization', '/api/organizations', '/api/invitation', '/api/audit', '/api/admin', '/api/config', '/api/scim'] },
  { name: 'Pipeline', purpose: 'Pipeline CRUD, AI generation, templates, scorecard, registry', prefixes: ['/api/pipelines', '/api/pipeline-templates'] },
  { name: 'Plugin', purpose: 'Plugin CRUD, upload, build queue, AI generation', prefixes: ['/api/plugins'] },
  { name: 'Compliance', purpose: 'Rules, policies, exemptions, scans, validation', prefixes: ['/api/compliance'] },
  { name: 'Reporting', purpose: 'Execution reports, analytics, DORA metrics', prefixes: ['/api/reports'] },
  { name: 'Quota', purpose: 'Per-organization resource limits and usage', prefixes: ['/api/quota'] },
  { name: 'Billing', purpose: 'Subscriptions, discounts, promotions, marketplace', prefixes: ['/api/billing'] },
  { name: 'Message', purpose: 'Org-to-org messages and announcements', prefixes: ['/api/messages'] },
  { name: 'Ops Center', purpose: 'Observability dashboards, logs, metrics and alerting', prefixes: ['/api/observability', '/api/dashboards'] },
  { name: 'Ask agent', purpose: 'The in-app assistant', prefixes: ['/api/ask-agent'] },
  { name: 'Image Registry', purpose: 'Plugin container images and token auth', prefixes: ['/api/images', '/token', '/v2'] },
];

const SERVICE_COLUMNS: Column<ServiceRow>[] = [
  { id: 'name', header: 'Service', cellClassName: 'font-medium text-fg whitespace-nowrap align-top', render: (svc) => svc.name },
  { id: 'purpose', header: 'Purpose', cellClassName: 'text-fg-muted align-top', render: (svc) => svc.purpose },
  {
    id: 'routes',
    header: 'Gateway routes',
    cellClassName: 'align-top',
    render: (svc) => (
      <div className="flex flex-wrap gap-1">
        {svc.prefixes.map((p) => <EndpointChip key={p}>{p}</EndpointChip>)}
      </div>
    ),
  },
];

/**
 * In-app API catalog. Surfaces every service reachable through the gateway with
 * its browser-callable `/api/*` prefixes, plus how to authenticate — a single
 * discovery surface for developers integrating with the platform. The full,
 * endpoint-level reference lives in the in-app API Reference help topic and the
 * generated OpenAPI spec each service serves at `/docs/openapi.json`.
 */
export default function ApiCatalogPage() {
  const { user, isReady } = useAuthGuard();
  if (!isReady || !user) return <LoadingPage />;

  return (
    <DashboardLayout title="API catalog" subtitle="Services, their gateway routes, and how to call them">
      <div className="space-y-6">
        <SectionCard icon={KeyRound} title="Authentication">
          <p className="text-sm text-fg-muted">
            All endpoints are reached through the gateway under <EndpointChip>/api/*</EndpointChip>. Authenticate with a bearer token; the
            request acts in the organization the token was issued for:
          </p>
          <CodeBlock className="mt-3" language="http" code="Authorization: Bearer <token>" />
          <p className="mt-3 text-sm text-fg-muted">
            Create a token on the <Link href={ACCESS_KEYS_HREF} className="action-link">Security → Access keys</Link> page. Full endpoint details are in the{' '}
            <Link href={helpTopicHref('api-reference')} className="action-link">API Reference</Link>.
          </p>
        </SectionCard>

        <SectionCard icon={Code} title="Services" bodyClassName="p-0">
          <div className="overflow-x-auto p-5">
            <DataTable
              data={SERVICES}
              columns={SERVICE_COLUMNS}
              isLoading={false}
              animated={false}
              getRowKey={(svc) => svc.name}
              scrollRegionLabel="Services"
              emptyState={{ icon: Code, title: 'No services', description: 'No gateway services are configured.' }}
            />
          </div>
        </SectionCard>

        <SectionCard icon={BookOpen} title="Machine-readable spec">
          <p className="text-sm text-fg-muted">
            Each service generates an OpenAPI 3.1 spec from its request schemas, served at <EndpointChip>/docs/openapi.json</EndpointChip> on the service
            (with an interactive Swagger UI at <EndpointChip>/docs</EndpointChip> in non-production deployments). Point your client generator at those specs, or
            browse the hand-written reference in <Link href={helpTopicHref('api-reference')} className="action-link">Help → API Reference</Link>.
          </p>
        </SectionCard>
      </div>
    </DashboardLayout>
  );
}
