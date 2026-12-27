// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A pipeline made from a template says which one, and says when the template
 * has changed since (version made from → current), with the change as a diff
 * of the template body and Mark as reviewed (writers only), which moves the
 * pipeline's baseline. Nothing is applied to the pipeline from here. A template
 * that is gone is said so, quietly.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
const api = { getPipelineTemplate: jest.fn<AnyFn>(), reviewPipelineTemplateChanges: jest.fn<AnyFn>() };
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: new Proxy({}, { get: (_t, k: string) => (...a: unknown[]) => (api as Record<string, AnyFn>)[k]?.(...a) }),
}));

import { PipelineTemplateNotice, templateBodyDiff } from '../src/components/pipeline/detail/PipelineTemplateNotice';
import { duplicateProps } from '../src/lib/pipeline-duplicate';
import { pipelineReadOnlyReason } from '../src/components/pipeline/detail/PipelineDetailHeaderActions';
import { clearQueryCache } from '@/lib/query-cache';

const snapshot = { props: { project: '{{ vars.repo }}', stages: [{ name: 'test', steps: [] }] }, inputs: [{ name: 'repo', type: 'string' }] };
const pipeline = { id: 'p1', templateId: 't1', templateName: 'node-service', templateVersion: 2, templateSnapshot: snapshot } as const;
const template = (version: number, props: unknown = snapshot.props) => ({
  success: true, data: { template: { id: 't1', orgId: 'org-1', name: 'node-service', version, props, inputs: snapshot.inputs } },
});

beforeEach(() => {
  jest.clearAllMocks();
  clearQueryCache();
  api.reviewPipelineTemplateChanges.mockResolvedValue({ success: true, data: { pipeline: {} } });
});

describe('pipeline template notice', () => {
  it('up to date: one quiet line naming the template and its version', async () => {
    api.getPipelineTemplate.mockResolvedValue(template(2));
    render(<PipelineTemplateNotice pipeline={pipeline as never} viewerOrgId="org-1" canEdit onReviewed={jest.fn()} />);
    expect(await screen.findByTestId('template-notice')).toHaveTextContent('Created from the template node-service (version 2).');
    expect(screen.getByRole('link', { name: 'node-service' })).toHaveAttribute('href', '/dashboard/templates?tab=mine&name=node-service');
  });

  it('changed since: says so with both versions, shows the diff, and Mark as reviewed moves the baseline', async () => {
    api.getPipelineTemplate.mockResolvedValue(template(4, { ...snapshot.props, stages: [{ name: 'test', steps: [] }, { name: 'scan', steps: [] }] }));
    const onReviewed = jest.fn();
    render(<PipelineTemplateNotice pipeline={pipeline as never} viewerOrgId="org-1" canEdit onReviewed={onReviewed} />);
    expect(await screen.findByTestId('template-notice')).toHaveTextContent('has changed since this pipeline was made from it (version 2 → 4)');
    fireEvent.click(screen.getByRole('button', { name: 'View changes' }));
    const diff = await screen.findByTestId('template-diff-props');
    expect(diff).toHaveTextContent('+ "name": "scan"');
    expect(screen.getByText('Inputs — unchanged')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Mark as reviewed' }).at(-1)!);
    await waitFor(() => expect(api.reviewPipelineTemplateChanges).toHaveBeenCalledWith('p1'));
    await waitFor(() => expect(onReviewed).toHaveBeenCalled());
  });

  it('a viewer who cannot edit sees the change but no Mark as reviewed', async () => {
    api.getPipelineTemplate.mockResolvedValue(template(3));
    render(<PipelineTemplateNotice pipeline={pipeline as never} viewerOrgId="org-1" canEdit={false} onReviewed={jest.fn()} />);
    await screen.findByRole('button', { name: 'View changes' });
    expect(screen.queryByRole('button', { name: 'Mark as reviewed' })).not.toBeInTheDocument();
  });

  it('another org\'s template links to the Catalog', async () => {
    api.getPipelineTemplate.mockResolvedValue({ success: true, data: { template: { ...template(2).data.template, orgId: 'system' } } });
    render(<PipelineTemplateNotice pipeline={pipeline as never} viewerOrgId="org-1" canEdit onReviewed={jest.fn()} />);
    expect(await screen.findByRole('link', { name: 'node-service' })).toHaveAttribute('href', '/dashboard/templates?tab=catalog&name=node-service');
  });

  it('a template that is gone is said so', async () => {
    api.getPipelineTemplate.mockResolvedValue({ success: false, message: 'Template not found' });
    render(<PipelineTemplateNotice pipeline={pipeline as never} viewerOrgId="org-1" canEdit onReviewed={jest.fn()} />);
    expect(await screen.findByTestId('template-notice')).toHaveTextContent('Created from the template node-service, which is no longer available.');
  });

  it('a pipeline not made from a template shows nothing and asks for nothing', () => {
    const { container } = render(<PipelineTemplateNotice pipeline={{ id: 'p2', templateId: null } as never} canEdit onReviewed={jest.fn()} />);
    expect(container).toBeEmptyDOMElement();
    expect(api.getPipelineTemplate).not.toHaveBeenCalled();
  });
});

describe('templateBodyDiff', () => {
  it('ignores key order, and with no snapshot shows the whole template as added', () => {
    const same = templateBodyDiff({ props: { a: 1, b: 2 }, inputs: [] }, { props: { b: 2, a: 1 }, inputs: [] });
    expect(same.props.every((l) => l.op === 'same')).toBe(true);
    const whole = templateBodyDiff(null, { props: { a: 1 }, inputs: [] });
    expect(whole.props.every((l) => l.op === 'add')).toBe(true);
  });
});

describe('duplicateProps', () => {
  it('copies the pipeline with its project, name and source cleared; the rest kept and the original untouched', () => {
    const original = { project: 'web', organization: 'acme', pipelineName: 'acme-web', synth: { plugin: { name: 'cdk-synth' }, source: { type: 'github', options: { repo: 'acme/web' } } }, stages: [{ name: 'test', steps: [] }] };
    const copy = duplicateProps(original as never) as unknown as Record<string, unknown>;
    expect(copy).toEqual({ project: '', organization: 'acme', synth: { plugin: { name: 'cdk-synth' } }, stages: [{ name: 'test', steps: [] }] });
    expect(original.synth.source).toBeDefined();
    expect(original.project).toBe('web');
  });
});

describe('pipelineReadOnlyReason', () => {
  it('names why: another org\'s, no pipelines:write, or the rung', () => {
    expect(pipelineReadOnlyReason({ orgId: 'parent' }, { orgId: 'team', canWrite: true })).toMatch(/parent organization/);
    expect(pipelineReadOnlyReason({ orgId: 'team' }, { orgId: 'team', canWrite: false })).toBe('Requires pipelines:write');
    expect(pipelineReadOnlyReason({ orgId: 'team' }, { orgId: 'team', canWrite: true })).toMatch(/visibility/);
  });
});
