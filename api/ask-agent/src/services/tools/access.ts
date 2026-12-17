// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Which of the organization's Roles hold a permission: `roles_with_permission`.
 * One GET on the caller's own token, platform `GET /organization/:id/roles`
 * (any member of the org; read-only `listRolesWithMembers`). The org id is the
 * AUTHENTICATED caller's (`deps.orgId`), never a model input.
 *
 * It answers what the built-in catalog cannot: an org's CUSTOM Roles ("Release
 * manager") are the org's own, and each row carries its RESOLVED permissions.
 *
 * Shaping (R3): a Role by name, built-in or not, the coarse role it grants, and
 * how many members hold it — NEVER who (the route's member list carries user
 * ids, usernames and emails). Role names are written by org admins: `asUntrusted`.
 */

import { tool } from '@pipeline-builder/ai-core';
import type { ToolSet } from '@pipeline-builder/ai-core';
import { ALL_PERMISSIONS, hasPermission } from '@pipeline-builder/api-core';
import type { AskToolName, Permission } from '@pipeline-builder/api-core';
import { z } from 'zod';

import type { AgentToolDeps, ToolMeta } from '../tool-deps.js';
import { asArray, asRecord, asUntrusted, pickFields, settleRead, unwrap } from '../tool-helpers.js';
import { CAP, LINK, MAX_ROWS } from './shapes.js';

export const accessToolMeta = {
  roles_with_permission: { scope: 'own-org' },
} as const satisfies Partial<Record<AskToolName, ToolMeta>>;

export function accessTools(deps: AgentToolDeps): ToolSet {
  const { platform, profile } = deps;
  return {
    roles_with_permission: tool({
      description:
        'List the organization\'s Roles that hold one permission — built-in AND custom Roles — with how many members '
        + 'hold each (never who), and whether you hold it. Use it for "who can approve installs here?" (answer with Roles), '
        + '"what can our Release manager role do?", "which role do I need for X?". Read-only.',
      inputSchema: z.object({
        permission: z.enum(ALL_PERMISSIONS as [Permission, ...Permission[]]).describe('The permission key, e.g. pipelines:write'),
      }),
      execute: async ({ permission }) => {
        const read = await settleRead(async () => unwrap<unknown>(await platform.get(`/organization/${encodeURIComponent(deps.orgId)}/roles`)));
        if (!read.ok) return { permission, unavailable: read.unavailable };
        const roles = asArray(asRecord(read.value).roles).map(asRecord);
        const holding = roles.filter((r) => hasPermission(asArray<string>(r.permissions).filter((p) => typeof p === 'string'), permission));
        return {
          permission,
          youHoldIt: hasPermission(profile.permissions, permission, profile.isSuperAdmin),
          roles: holding.slice(0, MAX_ROWS).map((r) => ({
            name: asUntrusted(r.name, CAP.name),
            builtIn: r.system === true,
            ...pickFields(r, ['grantsRole']),
            memberCount: asArray(r.members).length,
          })),
          hasMore: holding.length > MAX_ROWS,
          totalRoles: roles.length,
          link: LINK.roles,
        };
      },
    }),
  } satisfies Record<keyof typeof accessToolMeta, unknown>;
}
