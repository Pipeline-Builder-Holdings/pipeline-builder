// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { AskPageContext, AskPageContextBody } from '@pipeline-builder/api-core/ai-catalog';

/** What the service accepts as an entity id (zod `uuid()`): an RFC 4122/9562 UUID. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** How one console route maps to an Ask page context. */
interface AskRoute {
  readonly page: AskPageContext;
  /** The route param naming the entity the page shows, sent as `entityId` (a UUID only). */
  readonly idParam?: string;
  /** `?tab=` values that are a context of their own. */
  readonly tabs?: Readonly<Record<string, AskPageContext>>;
  /**
   * `?section=` values that are a context of their own, keyed by the `?tab=`
   * that owns them (they win over `tabs`). The page honours a section only under
   * its own tab, so neither does this.
   */
  readonly sections?: Readonly<Record<string, Readonly<Record<string, AskPageContext>>>>;
  /**
   * A query param naming the ONE entity the page shows (a UUID only), and the
   * context that entity is: the publisher page's `?pluginId=` shows one plugin.
   */
  readonly entity?: { readonly query: string; readonly page: AskPageContext };
}

/**
 * The console pages Ask can say something about, keyed by Next.js route
 * pattern (`router.pathname`). Its test holds every key to a real page under
 * `pages/` and every page the service accepts to some route here.
 */
export const ASK_ROUTES = {
  '/dashboard/pipelines': { page: 'pipeline' },
  '/dashboard/pipelines/[id]': { page: 'pipeline', idParam: 'id' },
  '/dashboard/executions': { page: 'pipeline-run' },
  // The Installs tab and Security's install-approvals section are installs, not
  // the plugin catalog; the Builds tab is the org's plugin builds.
  '/dashboard/plugins': {
    page: 'plugin',
    tabs: { installs: 'installs', builds: 'plugin-build' },
    sections: { security: { approvals: 'installs' } },
  },
  '/dashboard/templates': { page: 'template' },
  '/dashboard/compliance': { page: 'compliance' },
  '/dashboard/settings': { page: 'settings' },
  '/dashboard/settings/sso': { page: 'settings' },
  '/dashboard/settings/incident-reporting': { page: 'settings' },
  '/dashboard/usage': { page: 'billing' },
  '/dashboard/toolchain': { page: 'toolchain' },
  '/dashboard/audit': { page: 'audit' },
  '/dashboard/observability/audit-activity': { page: 'audit' },
  '/dashboard/reports': { page: 'reports' },
  '/dashboard/build-queue': { page: 'plugin-build' },
  '/dashboard/triage': { page: 'plugin-build' },
  '/dashboard/notifications': { page: 'notifications' },
  '/dashboard/observability/alerts': { page: 'notifications' },
  '/dashboard/observability/alert-destinations': { page: 'notifications' },
  // `?pluginId=` opens the publish form of one plugin.
  '/dashboard/publisher': { page: 'publisher', entity: { query: 'pluginId', page: 'plugin' } },
  '/dashboard/deployments': { page: 'deployments' },
  '/dashboard/runners': { page: 'deployments' },
} as const satisfies Record<`/dashboard/${string}`, AskRoute>;

type Query = Readonly<Record<string, string | string[] | undefined>>;

const first = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

/** `table[key]`, own keys only (a `?tab=constructor` names nothing). */
const own = <T>(table: Readonly<Record<string, T>> | undefined, key: string | undefined): T | undefined =>
  (table && key && Object.hasOwn(table, key) ? table[key] : undefined);

/**
 * The page context for the current route, or undefined on a page Ask has
 * nothing to say about. It only tells the assistant what "this pipeline"
 * means: the service never trusts it for access, so it carries an id only
 * when the route itself shows that entity, and only a well-formed one.
 *
 * @param pathname - the route PATTERN (`router.pathname`, e.g. `/dashboard/pipelines/[id]`)
 * @param query - the route's query (`router.query`)
 */
export function askPageContext(pathname: string, query: Query): AskPageContextBody | undefined {
  const route: AskRoute | undefined = own<AskRoute>(ASK_ROUTES, pathname);
  if (!route) return undefined;
  const tab = first(query.tab);
  const page = own(own(route.sections, tab), first(query.section)) ?? own(route.tabs, tab) ?? route.page;
  const id = route.idParam ? first(query[route.idParam]) : undefined;
  if (id && UUID.test(id)) return { page, entityId: id };
  const entityId = route.entity ? first(query[route.entity.query]) : undefined;
  if (route.entity && entityId && UUID.test(entityId)) return { page: route.entity.page, entityId };
  return { page };
}
