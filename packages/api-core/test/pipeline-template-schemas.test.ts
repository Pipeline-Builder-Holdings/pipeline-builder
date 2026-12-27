// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The template list's `scope` splits the Templates page into its two tabs:
 * `own` (My templates) and `catalog` (other orgs' public templates).
 */

import { describe, it, expect } from '@jest/globals';
import { PipelineTemplateFilterSchema } from '../src/validation/pipeline-template-schemas.js';

describe('PipelineTemplateFilterSchema scope', () => {
  it('accepts own and catalog, and no scope', () => {
    expect(PipelineTemplateFilterSchema.parse({ scope: 'own' }).scope).toBe('own');
    expect(PipelineTemplateFilterSchema.parse({ scope: 'catalog' }).scope).toBe('catalog');
    expect(PipelineTemplateFilterSchema.parse({}).scope).toBeUndefined();
  });

  it('refuses any other value', () => {
    expect(PipelineTemplateFilterSchema.safeParse({ scope: 'everyone' }).success).toBe(false);
  });
});
