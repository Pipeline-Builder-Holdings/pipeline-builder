// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Internal-only routes that do NOT carry an `internal` path segment.
 *
 * internal-gateway-contract.test.ts pins the gateway's one general rule: an
 * `internal` segment is refused with a 404. A handful of service-to-service
 * routes predate that convention and live beside user routes under the same
 * prefix — quota's `/:orgId/increment`, `/:orgId/decrement`,
 * `/:orgId/own-usage` and `/entitlement-sync/:orgId`, and platform's
 * `POST /audit/events`. The general rule cannot see them, and nginx forwarded
 * every one (`/api/quota/:orgId/increment` even had a location of its own). The
 * services' `requireInternalCaller` / `requireInternalService` gates are the
 * enforcement; this is the defence in depth the `internal` rule gives every
 * other internal contract — a forged or leaked service token presented through
 * the public gateway gets a 404, not a quota counter.
 *
 * Pinned for all four targets:
 *  - the refusal exists, answers 404, and is the regex location right after the
 *    `internal` refusal, ahead of every per-service quota/audit location;
 *  - EVERY route the route tables gate to named internal callers is refused at
 *    the gateway — by the `internal` rule or by this one — unless it is on the
 *    short, justified list of routes called THROUGH the gateway;
 *  - no user-facing route, and no path the frontend's API client builds, is.
 */

import { readdirSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from '@jest/globals';
import { ALL_TARGETS, read, REPO_ROOT } from '../src/index.js';

const INTERNAL_REFUSAL = 'location ~* ^/api/(?:[^/]+/)?internal(?:/|$) { return 404; }';
const LEGACY_REFUSAL = 'location ~* ^/api/(?:quota/(?:[^/]+/(?:increment|decrement|own-usage)|entitlement-sync)|audit/events)(?:/|$) { return 404; }';

/** Service mount -> the gateway prefix nginx rewrites onto it. */
const GATEWAY_PREFIX: Record<string, string> = {
  '/quotas': '/api/quota',
  '/audit': '/api/audit',
  '/plugins': '/api/plugins',
};

/**
 * Internal-only routes that are legitimately called THROUGH the gateway, each
 * with the caller that needs it. Adding to this list is a decision, not a
 * convenience: it puts a service-token route on the public surface.
 */
const GATEWAY_CALLABLE: Record<string, string> = {
  // deploy/bin/init-platform.sh runs from the operator's machine, outside the
  // cluster network, and POSTs ${PLATFORM_BASE_URL}/api/plugins/toolchain/initial-default
  // as the deploy-bootstrap identity. Refusing it would break every install.
  'POST /plugins/toolchain/initial-default': 'deploy-bootstrap (init-platform.sh)',
};

interface RouteRow { method: string; path: string; internalCallers: string[] }

function routeTable(): RouteRow[] {
  const dir = 'frontend/src/generated/route-table';
  return readdirSync(join(REPO_ROOT, dir)).filter((f) => f.endsWith('.json'))
    .flatMap((f) => JSON.parse(read(`${dir}/${f}`)) as RouteRow[]);
}

function locations(conf: string): string[] {
  return conf.split('\n')
    .map((l) => l.replace(/#.*$/, '').trim())
    .filter((l) => l.startsWith('location '));
}

/** The pattern of a `location ~* <re> { return 404; }` line, as nginx (case-insensitive PCRE) evaluates it. */
function refusalRegex(line: string): RegExp {
  const m = /^location ~\* (\S+) \{ return 404; \}$/.exec(line);
  if (!m) throw new Error(`not a refusal: ${line}`);
  return new RegExp(m[1]!, 'i');
}

/** `/quotas/:orgId/increment` -> `/api/quota/org-1/increment`, or undefined when no gateway prefix maps it. */
function gatewayPath(path: string): string | undefined {
  const mount = Object.keys(GATEWAY_PREFIX).find((p) => path === p || path.startsWith(`${p}/`));
  if (!mount) return undefined;
  return GATEWAY_PREFIX[mount] + path.slice(mount.length)
    .replace(/:quotaType\b/g, 'plugins')
    .replace(/:[A-Za-z]+/g, 'org-1');
}

/** What THIS target's config refuses: every `location ~* … { return 404; }` it actually declares. */
const refusedBy = (target: string) => {
  const res = locations(read(`${target}/nginx/nginx.conf`))
    .filter((l) => /^location ~\* \S+ \{ return 404; \}$/.test(l))
    .map(refusalRegex);
  return { refuses: (p: string) => res.some((re) => re.test(p)) };
};

describe('internal-only routes without an `internal` segment are refused at the gateway', () => {
  it.each(ALL_TARGETS)('%s: the refusal follows the `internal` rule, ahead of every quota/audit location', (target) => {
    const locs = locations(read(`${target}/nginx/nginx.conf`));
    const regex = locs.filter((l) => /^location ~\*? /.test(l));
    expect(regex.slice(0, 2)).toEqual([INTERNAL_REFUSAL, LEGACY_REFUSAL]);
  });

  it.each(ALL_TARGETS)('%s: no location proxies quota increment any more', (target) => {
    const proxied = locations(read(`${target}/nginx/nginx.conf`))
      .filter((l) => l !== LEGACY_REFUSAL && /increment|decrement|own-usage|entitlement-sync/i.test(l));
    expect(proxied).toEqual([]);
  });

  it.each(ALL_TARGETS)('%s: refuses every route gated to named internal callers', (target) => {
    const { refuses } = refusedBy(target);
    const internalOnly = routeTable().filter((r) => r.internalCallers.length > 0);
    expect(internalOnly.length).toBeGreaterThan(20);
    const exposed: string[] = [];
    for (const r of internalOnly) {
      const key = `${r.method} ${r.path}`;
      if (key in GATEWAY_CALLABLE) continue;
      // The `internal` rule covers anything carrying the segment, whatever its
      // gateway prefix; everything else must map through a known prefix.
      if (refuses(`/api${r.path}`)) continue;
      const gw = gatewayPath(r.path);
      if (!gw || !refuses(gw)) exposed.push(`${key} -> ${gw ?? '(no gateway mapping: decide whether nginx forwards it)'}`);
    }
    expect(exposed).toEqual([]);
  });

  it.each(ALL_TARGETS)('%s: refuses the case and trailing-slash variants Express would still route', (target) => {
    const { refuses } = refusedBy(target);
    for (const p of ['/api/quota/org-1/INCREMENT', '/api/quota/org-1/decrement/', '/api/Quota/org-1/own-usage',
      '/api/quota/entitlement-sync/org-1', '/api/quota/Entitlement-Sync/org-1/', '/api/audit/events', '/api/AUDIT/Events/']) {
      expect({ p, refused: refuses(p) }).toEqual({ p, refused: true });
    }
  });

  it.each(ALL_TARGETS)('%s: refuses no user-facing route', (target) => {
    const { refuses } = refusedBy(target);
    const blocked = routeTable()
      .filter((r) => r.internalCallers.length === 0)
      .map((r) => ({ key: `${r.method} ${r.path}`, gw: gatewayPath(r.path) }))
      .filter((r) => r.gw !== undefined && refuses(r.gw))
      .map((r) => `${r.key} -> ${r.gw}`);
    expect(blocked).toEqual([]);
  });

  it.each(ALL_TARGETS)('%s: refuses no quota or audit path the frontend API client calls', (target) => {
    const { refuses } = refusedBy(target);
    const dir = 'frontend/src/lib/api';
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(join(REPO_ROOT, d), { withFileTypes: true })) {
        if (e.isDirectory()) walk(`${d}/${e.name}`);
        else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) files.push(`${d}/${e.name}`);
      }
    };
    walk(dir);
    const called = new Set<string>();
    for (const f of files) {
      for (const m of read(f).matchAll(/[`'](\/api\/(?:quota|audit)[^`'?]*)/g)) {
        // A `${…}` filling a whole segment is a path parameter; one glued to
        // the end of a segment is a query string (`${buildQuery(…)}`, `${qs}`).
        called.add(m[1]!.replace(/\/\$\{[^}]*\}/g, '/org-1').replace(/\$\{[^}]*\}/g, ''));
      }
    }
    expect(called.size).toBeGreaterThanOrEqual(8);
    expect([...called].filter((p) => refuses(p))).toEqual([]);
  });
});
