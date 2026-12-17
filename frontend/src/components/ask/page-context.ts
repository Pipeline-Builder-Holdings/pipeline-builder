// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { AskPageContext } from '@pipeline-builder/api-core/ai-catalog';
import type { AskPageContextBody } from '@/lib/api/domains/ask';

/** What the service accepts as an entity id (zod `uuid()`): an RFC 4122/9562 UUID. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** The console pages Ask can say something about, by Next.js route pattern. */
const PAGES: Readonly<Record<string, AskPageContext>> = {
  '/dashboard/pipelines': 'pipeline',
  '/dashboard/pipelines/[id]': 'pipeline',
  '/dashboard/executions': 'pipeline-run',
  '/dashboard/plugins': 'plugin',
  '/dashboard/templates': 'template',
  '/dashboard/compliance': 'compliance',
  '/dashboard/settings': 'settings',
  '/dashboard/settings/sso': 'settings',
  '/dashboard/settings/incident-reporting': 'settings',
  '/dashboard/usage': 'billing',
};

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
export function askPageContext(pathname: string, query: Readonly<Record<string, string | string[] | undefined>>): AskPageContextBody | undefined {
  const page = Object.hasOwn(PAGES, pathname) ? PAGES[pathname] : undefined;
  if (!page) return undefined;
  // The Plugins page's Installs tab is its own context: installs, not the plugin catalog.
  if (pathname === '/dashboard/plugins' && first(query.tab) === 'installs') return { page: 'installs' };
  if (pathname === '/dashboard/pipelines/[id]') {
    const id = first(query.id);
    if (id && UUID.test(id)) return { page, entityId: id };
  }
  return { page };
}
