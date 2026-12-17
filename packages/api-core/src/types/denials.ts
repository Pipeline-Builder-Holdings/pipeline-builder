// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * THE wording and structured `details` of a 403 that names what the caller
 * lacks. A leaf module (no express, no audit sink) so the gates, every
 * hand-built refusal and the shared test mock all import the one shape.
 */

import { PERMISSION_ID_SHAPE, type Permission } from './permissions.js';

/** What a 403 names the caller as lacking: a permission, or a plan feature. */
export type DenialKind = 'permission' | 'feature';

/** A permission id as {@link PERMISSION_ID_SHAPE} defines it, unanchored, so the two can't disagree. */
const PERMISSION_ID = PERMISSION_ID_SHAPE.source.replace(/^\^|\$$/g, '');
const PERMISSION_DENIAL_RE = new RegExp(`Missing required permission:\\s*(${PERMISSION_ID}(?:\\s+(?:or|and)\\s+${PERMISSION_ID})*)`);
const FEATURE_DENIAL_RE = /requires a higher plan \(([a-z][a-z0-9_]*)\)/;

const permissionMessage = (missing: readonly Permission[], mode: 'or' | 'and' = 'or'): string =>
  `Missing required permission: ${missing.join(` ${mode} `)}`;

/**
 * One entry per {@link DenialKind}, shared by the gates and every hand-built
 * refusal (a dynamic gate, an ecosystem permission check), so a caller acting
 * for the user (the Ask agent) reads the same shape everywhere:
 *
 *  - `permission`: `{ permission, permissions }` — the first missing one (for
 *    an any-of refusal, one that would grant) and all of them.
 *  - `feature`: `{ feature }` — the plan feature the org lacks.
 *
 * `fromMessage` reads the names back out of the standard sentence (a message a
 * user pasted, with no `details`). `because` prefixes a refusal's own reason to
 * that sentence, so a hand-built refusal keeps its wording AND stays parseable.
 */
export const DENIALS = {
  permission: {
    message: permissionMessage,
    because: (why: string, missing: readonly Permission[], mode: 'or' | 'and' = 'or'): string => {
      const reason = why.trim();
      return `${reason}${/[.!?]$/.test(reason) ? '' : '.'} ${permissionMessage(missing, mode)}.`;
    },
    details: (missing: readonly Permission[]): { permission: Permission | undefined; permissions: Permission[] } =>
      ({ permission: missing[0], permissions: [...missing] }),
    fromMessage: (message: string): string[] =>
      PERMISSION_DENIAL_RE.exec(message)?.[1]?.split(/\s+(?:or|and)\s+/) ?? [],
  },
  feature: {
    message: (feature: string): string => `This feature requires a higher plan (${feature})`,
    details: (feature: string): { feature: string } => ({ feature }),
    fromMessage: (message: string): string | undefined => FEATURE_DENIAL_RE.exec(message)?.[1],
  },
} as const satisfies Record<DenialKind, { message: unknown; because?: unknown; details: unknown; fromMessage: (message: string) => unknown }>;
