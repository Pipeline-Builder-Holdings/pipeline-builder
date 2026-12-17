// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { AskPageContext } from '@pipeline-builder/api-core/ai-catalog';
import type { AskPageContextBody } from '@/lib/api/domains/ask';

/** What the service accepts as an entity id (zod `uuid()`): an RFC 4122/9562 UUID. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** How one console route maps to an Ask page context. */
interface AskRoute {
  readonly page: AskPageContext;
  /** The route param naming the entity the page shows, sent as `entityId` (a UUID only). */
  readonly idParam?: string;
  /** `?tab=` values that are a context of their own. */
  readonly tabs?: Readonly<Record<string, AskPageContext>>;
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
  // The Installs tab is installs, not the plugin catalog.
  '/dashboard/plugins': { page: 'plugin', tabs: { installs: 'installs' } },
  '/dashboard/templates': { page: 'template' },
  '/dashboard/compliance': { page: 'compliance' },
  '/dashboard/settings': { page: 'settings' },
  '/dashboard/settings/sso': { page: 'settings' },
  '/dashboard/settings/incident-reporting': { page: 'settings' },
  '/dashboard/usage': { page: 'billing' },
} as const satisfies Record<`/dashboard/${string}`, AskRoute>;

type Query = Readonly<Record<string, string | string[] | undefined>>;

const first = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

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
  const route: AskRoute | undefined = Object.hasOwn(ASK_ROUTES, pathname) ? ASK_ROUTES[pathname as keyof typeof ASK_ROUTES] : undefined;
  if (!route) return undefined;
  const tab = first(query.tab);
  const page = tab && route.tabs && Object.hasOwn(route.tabs, tab) ? route.tabs[tab] ?? route.page : route.page;
  const id = route.idParam ? first(query[route.idParam]) : undefined;
  return id && UUID.test(id) ? { page, entityId: id } : { page };
}
