// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** A step-up-gated service-account action, held by the section until the user re-confirms. */
export type ServiceAccountAction =
  | { kind: 'create'; name: string; description?: string; roleIds: string[]; tokenBudget: number }
  | { kind: 'details'; accountId: string; accountName: string; changes: { description?: string | null; tokenBudget?: number } }
  | { kind: 'key'; accountId: string; accountName: string; name: string; expiresIn: number; ipAllowlist: string[]; scope: string }
  | { kind: 'toggle'; accountId: string; accountName: string; disabled: boolean }
  | { kind: 'roles'; accountId: string; accountName: string; roleIds: string[]; roleNames: string[] }
  | { kind: 'delete'; accountId: string; name: string; keyCount: number };

type ActionKind = ServiceAccountAction['kind'];

/** What each action says once it is done, and when the API refuses it without a reason. */
export const ACTION_OUTCOME: {
  [K in ActionKind]: { done: (action: Extract<ServiceAccountAction, { kind: K }>) => string; failed: string }
} = {
  create: { done: () => 'Service account created', failed: 'Failed to create service account' },
  details: { done: () => 'Service account updated', failed: 'Failed to update service account' },
  key: { done: (a) => `Key created for ${a.accountName}`, failed: 'Failed to create key' },
  toggle: { done: (a) => (a.disabled ? 'Service account disabled' : 'Service account enabled'), failed: 'Failed to update service account' },
  roles: { done: () => 'Roles updated', failed: 'Failed to update roles' },
  delete: { done: (a) => `${a.name} deleted`, failed: 'Failed to delete service account' },
};

/**
 * Parse the token-budget field: empty = unlimited (-1), otherwise a whole number
 * of exchanges per period, at least 1 — the same rule as the API's schema.
 * Returns null for anything else.
 */
export function parseTokenBudget(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === '') return -1;
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

export const BUDGET_HINT = 'Token exchanges per period. Leave empty for unlimited.';
export const BUDGET_ERROR = 'Token budget must be a whole number of at least 1, or empty for unlimited';
