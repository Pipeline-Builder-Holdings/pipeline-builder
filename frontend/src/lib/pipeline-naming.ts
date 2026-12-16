// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The create forms' live checks of a pipeline's names, on the shared limits in
 * `@pipeline-builder/api-core/pipeline-naming` — the same rules the pipeline
 * service enforces at create (400 PIPELINE_NAME_INVALID), so a name the field
 * accepts is one the server accepts.
 */

import {
  organizationNameSegment,
  PIPELINE_DESCRIPTION_MAX,
  PIPELINE_KEYWORD_MAX_LENGTH,
  PIPELINE_KEYWORDS_MAX,
  pipelineIdentityIsLossy,
  pipelineNameError,
  pipelineNameSegment,
  projectNameError,
} from '@pipeline-builder/api-core/pipeline-naming';

export { PIPELINE_DESCRIPTION_MAX };

/** A `{{ … }}` template: the server checks the value it resolves to, not the template. */
const isTemplated = (value: string) => value.includes('{{');

/**
 * Why `project` cannot name a pipeline of `organization` (the org's pipeline
 * identity), or null. `organization` null (not loaded yet) checks the
 * characters only and the length against an empty organization — the server
 * still has the last word.
 */
export function projectFieldError(project: string, organization: string | null): string | null {
  if (isTemplated(project)) return null;
  return projectNameError(project, organization ?? '');
}

/** Why the description field's value would be refused by the pipeline service, or null. */
export function descriptionFieldError(description: string): string | null {
  const value = description.trim();
  return value.length > PIPELINE_DESCRIPTION_MAX
    ? `Description must be at most ${PIPELINE_DESCRIPTION_MAX} characters (it is ${value.length}).`
    : null;
}

/** Why the comma-separated keywords field would be refused by the pipeline service, or null. */
export function keywordsFieldError(keywords: string): string | null {
  const list = keywords.split(',').map((k) => k.trim()).filter(Boolean);
  if (list.length > PIPELINE_KEYWORDS_MAX) return `At most ${PIPELINE_KEYWORDS_MAX} keywords (there are ${list.length}).`;
  const long = list.find((k) => k.length > PIPELINE_KEYWORD_MAX_LENGTH);
  return long !== undefined ? `Each keyword must be at most ${PIPELINE_KEYWORD_MAX_LENGTH} characters ("${long.slice(0, 20)}…" is ${long.length}).` : null;
}

/** Why a typed pipeline name cannot be used, or null (empty = derived by the server). */
export function pipelineNameFieldError(name: string): string | null {
  const value = name.trim();
  if (!value || isTemplated(value)) return null;
  return pipelineNameError(value);
}

/**
 * What the server will name the CodePipeline when no name is typed, for the
 * field's placeholder — `defaultPipelineName`'s segments, from the shared
 * module: `<organization>-<project>-pipeline`, the organization keeping its
 * hyphens (`acme-frontend`), the project's non-alphanumerics (`-` included)
 * becoming `_`. A pair outside letters, digits and `-` also gets a
 * disambiguating hash the browser does not compute, shown as `-…`.
 */
export function derivedPipelineNamePreview(organization: string, project: string): string {
  const org = organization.trim();
  const proj = project.trim();
  if (!org || !proj) return 'Derived from organization + project';
  const hash = pipelineIdentityIsLossy(proj, org) ? '-…' : '';
  return `${organizationNameSegment(org)}-${pipelineNameSegment(proj)}-pipeline${hash}`;
}
