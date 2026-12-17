// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The stakeholder-report definition body, built from the report catalog.
 *
 * The reporting service's `POST /reports/stakeholder/definitions` parses with
 * `reportDefinitionBody`, and its `PUT /definitions/:id` with
 * `reportDefinitionUpdateRequest` (`reportDefinitionPatch` plus the concurrency token),
 * so a drafting tool (Ask's `propose_report`) and the route agree on one schema: the
 * request a draft becomes (`buildReportDefinitionRequest`) is held to this by
 * api-core's tests.
 */

import { z } from 'zod';
import {
  REPORT_CADENCES,
  REPORT_DEFINITION_LIMITS,
  REPORT_SCOPE_KINDS,
  REPORT_SECTION_IDS,
  REPORT_TEMPLATE_IDS,
  WEEK_STARTS,
  isValidTimezone,
} from '../types/report-catalog.js';

const L = REPORT_DEFINITION_LIMITS;

/** Which pipelines a definition covers. A `projects` scope names at least one. */
const reportScopeSchema = z.object({
  kind: z.enum(REPORT_SCOPE_KINDS),
  projects: z.array(z.string().trim().min(1).max(L.projectName)).max(L.projects).optional(),
}).strict().superRefine((scope, ctx) => {
  if (scope.kind === 'projects' && (!scope.projects || scope.projects.length === 0)) {
    ctx.addIssue({ code: 'custom', message: 'scope.kind "projects" needs at least one project' });
  }
});

/** A definition as created. `ownerId` is absent on purpose: the creator owns it. */
export const reportDefinitionBody = z.object({
  name: z.string().trim().min(1).max(L.name),
  template: z.enum(REPORT_TEMPLATE_IDS),
  /** Omitted ⇒ the template's own section list. */
  sections: z.array(z.enum(REPORT_SECTION_IDS)).min(1).max(L.sections).optional(),
  cadence: z.enum(REPORT_CADENCES),
  /** Omitted ⇒ the organization's default, then UTC. */
  timezone: z.string().min(1).max(L.timezone)
    .refine(isValidTimezone, { message: 'timezone must be a valid IANA timezone name (e.g. America/Chicago)' })
    .optional(),
  /** Omitted ⇒ the organization's default, then Monday. */
  weekStart: z.enum(WEEK_STARTS).optional(),
  scope: reportScopeSchema,
  /** Recipient ids from the org's distribution list, not raw addresses. */
  recipients: z.array(z.string().trim().min(1).max(L.recipientId)).max(L.recipients).optional(),
  autoSend: z.boolean().optional(),
  /**
   * The saved org-key provider a scheduled run's AI draft uses; null or omitted →
   * no scheduled draft. The route checks it against the org's saved keys.
   */
  aiProvider: z.string().trim().min(1).max(64).nullable().optional(),
}).strict();

/**
 * An update: any part of a definition, plus pausing and resuming. Strict like the
 * create body, so an `ownerId` is refused here too (ownership moves only through
 * the transfer route). Built with `.partial()`, which zod refuses on an object
 * with object-level refinements: keep cross-field rules on the fields themselves
 * (as the scope's is), or this throws when the module loads.
 */
export const reportDefinitionPatch = reportDefinitionBody.partial().extend({
  isActive: z.boolean().optional(),
}).strict();

/**
 * The update route's body: the patch plus the optimistic-concurrency token.
 * `expectedUpdatedAt` is the `updatedAt` the editor loaded. Present → the write
 * lands only if the definition is unchanged since (else 412 PRECONDITION_FAILED);
 * absent → last write wins. Kept off {@link reportDefinitionPatch} so the patch
 * stays exactly the data a draft's `buildReportDefinitionPatch` is held to.
 */
export const reportDefinitionUpdateRequest = reportDefinitionPatch.extend({
  expectedUpdatedAt: z.iso.datetime({ offset: true }).optional(),
}).strict();
