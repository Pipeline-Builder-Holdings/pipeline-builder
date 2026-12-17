// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import api from '@/lib/api';
import { CONCURRENCY_CONFLICT_MESSAGE, expectedUpdatedAtOf, isConcurrencyConflict } from '@/lib/api/concurrency';
import type { ReportDefinition, ReportDefinitionPatch } from '@/lib/api/domains/stakeholder-reports';

/**
 * Save an edit to a definition AS IT WAS LOADED: the `updatedAt` of the copy on
 * screen rides as `expectedUpdatedAt`, so a report changed since (by another
 * member, or by an Ask edit) is refused with a 412 instead of overwritten, and
 * the refusal reads as the shared conflict message rather than a raw error. The
 * edit form and the Pause / Resume toggle both save through this.
 */
export async function updateDefinitionAsLoaded(
  definition: Pick<ReportDefinition, 'id' | 'updatedAt'>,
  patch: Omit<ReportDefinitionPatch, 'expectedUpdatedAt'>,
) {
  const expectedUpdatedAt = expectedUpdatedAtOf(definition);
  try {
    return await api.updateReportDefinition(definition.id, { ...patch, ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}) });
  } catch (err) {
    if (isConcurrencyConflict(err)) throw new Error(CONCURRENCY_CONFLICT_MESSAGE);
    throw err;
  }
}
