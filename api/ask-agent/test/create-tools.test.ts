// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The template tools' failure wording and shaping, driven through `createTools`
 * directly: a template that refuses the values it was given says what to fix
 * (never "the read failed"), any other failure is our structured wording, and a
 * template's name is masked like its description (rule R6).
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';

jest.unstable_mockModule('@pipeline-builder/ai-core', () => stubModule('@pipeline-builder/ai-core', {
  tool: (def: unknown) => def,
}));

const { createTools } = await import('../src/services/tools/create.js');
const { DownstreamError } = await import('../src/services/downstream-error.js');

const SECRET = 'x'.repeat(24);

type Client = { get: jest.Mock<AnyFn>; post: jest.Mock<AnyFn> };
const client = (): Client => ({ get: jest.fn<AnyFn>(), post: jest.fn<AnyFn>() });

let pipeline: Client;

beforeEach(() => {
  pipeline = client();
});

type Exec = (input: Record<string, unknown>) => Promise<Record<string, unknown>>;
function run(name: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const deps = { orgId: 'org-own', pipeline, plugin: client(), compliance: client(), profile: { parentOrgId: null } } as never;
  return (createTools(deps) as unknown as Record<string, { execute: Exec }>)[name]!.execute(input);
}

describe('propose_pipeline_from_template', () => {
  it('a 400 from the template says the values were refused and what to check — not "the read failed"', async () => {
    pipeline.post.mockRejectedValue(new DownstreamError('POST /pipeline-templates/t1/instantiate -> 400', 400, 'VALIDATION_ERROR'));
    const out = await run('propose_pipeline_from_template', { templateId: 't1', project: 'p' });
    expect(out).toMatchObject({ kind: 'pipeline', error: expect.stringContaining('the template refused these values') });
    expect(String(out.error)).toContain('list_templates');
    expect(String(out.error)).not.toContain('/pipeline-templates');
  });

  it('any other failure is our structured wording, never the peer\'s method and path', async () => {
    pipeline.post.mockRejectedValue(new DownstreamError('POST /pipeline-templates/t1/instantiate -> 404', 404, 'NOT_FOUND'));
    const out = await run('propose_pipeline_from_template', { templateId: 't1', project: 'p' });
    expect(out).toMatchObject({ kind: 'pipeline', error: expect.stringContaining('No draft was generated') });
    expect(String(out.error)).not.toContain('/pipeline-templates');
    expect(String(out.error)).not.toContain('refused these values');
  });
});

describe('list_templates', () => {
  it('masks and caps a template\'s name as it does its description', async () => {
    pipeline.get.mockResolvedValue({ data: { templates: [{ id: 't1', orgId: 'org-own', name: `ci token=${SECRET} ` + 'n'.repeat(500), inputs: [] }], pagination: { hasMore: false } } });
    const out = await run('list_templates', {});
    const [t] = out.templates as Array<Record<string, string>>;
    expect(t!.name).toMatch(/\[CUT: \d+ more characters\]$/);
    expect(JSON.stringify(out)).not.toContain(SECRET);
  });
});
