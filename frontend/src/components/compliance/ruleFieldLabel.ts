// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { ComplianceRule } from '@/types/compliance';

/**
 * A rule list's "Field" cell: what the engine actually evaluates. A non-empty
 * `conditions` list overrides the single field (a rule switched to
 * multi-condition mode keeps its old `field` in storage), so it is checked
 * first — showing the leftover field named a predicate that is never run.
 */
export function ruleFieldLabel(rule: Pick<ComplianceRule, 'field' | 'conditions'>): string {
  const n = rule.conditions?.length ?? 0;
  if (n > 0) return `${n} condition${n === 1 ? '' : 's'}`;
  return rule.field || '-';
}
