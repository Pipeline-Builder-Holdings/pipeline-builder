// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * What is alerting for the organization right now: `list_org_alerts`. One GET
 * on the caller's own token, ops-center `GET /observability/alerts`
 * (observability:read; read-only — it lists Alertmanager's alerts).
 *
 * Scope (R6). For a tenant the route already keeps only the org's alerts; for
 * a platform superadmin it returns EVERY org's, and the platform's own. So this
 * keeps only alerts labelled with the caller's org AND `tenancy: org` (an alert
 * that carries the org's id with `tenancy: platform` is the operators'),
 * whoever asks.
 *
 * Failure (R2): when Alertmanager cannot be reached the route still answers
 * 200, `{ alerts: [], degraded: true }` (a dashboard's empty state). That is
 * NOT "nothing is alerting": it is reported as `unavailable: unreachable`.
 *
 * Shaping (R3/R6): the alert's name, severity, state and start; its summary and
 * description (written by whoever wrote the rule) through `asUntrusted`. No
 * generator URL (an internal Prometheus address), no other label. Firing alerts
 * are listed before silenced or inhibited ones, newest first, so the cap never
 * hides a firing alert behind a muted one.
 */

import { tool } from '@pipeline-builder/ai-core';
import type { ToolSet } from '@pipeline-builder/ai-core';
import type { AskToolName } from '@pipeline-builder/api-core';
import { z } from 'zod';

import { PeerTransportError } from '../downstream-error.js';
import type { AgentToolDeps, ToolMeta } from '../tool-deps.js';
import { asArray, asRecord, asUntrusted, settleRead, unavailableOf, unwrap } from '../tool-helpers.js';
import { CAP, LINK, MAX_ROWS } from './shapes.js';

export const alertToolMeta = {
  list_org_alerts: { requires: { permission: 'observability:read' }, scope: 'own-org' },
} as const satisfies Partial<Record<AskToolName, ToolMeta>>;

/** The label an org's own alerts carry (ops-center `ORG_TENANCY`). */
const ORG_TENANCY = 'org';

/** Alertmanager's state of an alert that is firing (not silenced or inhibited). */
const ACTIVE = 'active';

/** What the route answers when Alertmanager could not be reached: an empty list is not "nothing alerting". */
const ALERTMANAGER_DOWN = unavailableOf(new PeerTransportError('alertmanager', 'unreachable'));

export function alertTools(deps: AgentToolDeps): ToolSet {
  const { opsCenter } = deps;
  const own = deps.orgId.toLowerCase();
  return {
    list_org_alerts: tool({
      description:
        'List the alerts firing (or silenced) for the organization right now: each alert\'s name, severity, state, when it '
        + 'started, and its summary. Use it for "is anything alerting for us?", "why did I get paged?". For alerts that '
        + 'never arrive, use diagnose_notifications instead. Read-only.',
      inputSchema: z.object({}),
      execute: async () => {
        const read = await settleRead(async () => unwrap<unknown>(await opsCenter.get('/observability/alerts')));
        if (!read.ok) return { unavailable: read.unavailable };
        const body = asRecord(read.value);
        if (body.degraded === true) return { unavailable: ALERTMANAGER_DOWN };
        const stateOf = (a: Record<string, unknown>) => asRecord(a.status).state;
        const startOf = (a: Record<string, unknown>) => (typeof a.startsAt === 'string' ? a.startsAt : '');
        const rows = asArray(body.alerts).map(asRecord)
          .filter((a) => {
            const labels = asRecord(a.labels);
            return typeof labels.org_id === 'string' && labels.org_id.toLowerCase() === own && labels.tenancy === ORG_TENANCY;
          })
          .sort((a, b) => Number(stateOf(b) === ACTIVE) - Number(stateOf(a) === ACTIVE) || startOf(b).localeCompare(startOf(a)));
        return {
          firing: rows.filter((a) => stateOf(a) === ACTIVE).length,
          alerts: rows.slice(0, MAX_ROWS).map((a) => {
            const labels = asRecord(a.labels);
            const annotations = asRecord(a.annotations);
            const status = asRecord(a.status);
            return {
              alertname: asUntrusted(labels.alertname ?? null, CAP.name),
              severity: asUntrusted(labels.severity ?? null, CAP.typeName),
              state: typeof status.state === 'string' ? status.state.slice(0, CAP.typeName) : null,
              silenced: asArray(status.silencedBy).length > 0,
              startsAt: a.startsAt ?? null,
              summary: asUntrusted(annotations.summary ?? null, CAP.summary),
              description: asUntrusted(annotations.description ?? null, CAP.note),
            };
          }),
          hasMore: rows.length > MAX_ROWS,
          link: LINK.alerts,
        };
      },
    }),
  } satisfies Record<keyof typeof alertToolMeta, unknown>;
}
