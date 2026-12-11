// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A security plugin's step always stops the pipeline (FAILURE_BEHAVIOR_NOT_ALLOWED),
 * so the step editor offers no Warn / Ignore on one, and shows a save refusal
 * (failure behavior, or a scan threshold below the plugin's floor) on the step.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { render, screen } from '@testing-library/react';
import { createEmptyStep, type FormStep } from '@/types/form-types';
import type { Plugin } from '@/types';
import type { CatalogEntry } from '@/types/plugin-installs';

const category = { current: null as string | null };
jest.mock('@/hooks/useStepPluginCategory', () => ({
  __esModule: true,
  ...(jest.requireActual('@/hooks/useStepPluginCategory') as object),
  useStepPluginCategory: () => category.current,
}));
jest.mock('@/lib/api', () => require('./helpers/apiMock').apiMockModule());

import StepEditor from '@/components/pipeline/sections/StepEditor';
import { stepPluginCategory } from '@/hooks/useStepPluginCategory';

const step = (over: Partial<FormStep> = {}): FormStep => ({ ...createEmptyStep(), plugin: { ...createEmptyStep().plugin, name: 'npm-audit' }, ...over });
const behaviorSelect = () => screen.getByLabelText('Failure behavior') as HTMLSelectElement;
const option = (value: string) => Array.from(behaviorSelect().options).find((o) => o.value === value)!;

beforeEach(() => { category.current = null; });

describe('StepEditor failure behavior', () => {
  it('disables Warn and Ignore on a security plugin, and says why', () => {
    category.current = 'security';
    render(<StepEditor step={step()} onChange={jest.fn()} errorPrefix="stages.0.steps.0" />);
    expect(option('warn').disabled).toBe(true);
    expect(option('ignore').disabled).toBe(true);
    expect(option('fail').disabled).toBe(false);
    expect(option('').disabled).toBe(false);
    expect(screen.getByText(/security step always stops the pipeline/)).toBeInTheDocument();
  });

  it('offers every choice, the plugin default included, on any other plugin', () => {
    category.current = 'quality';
    render(<StepEditor step={step()} onChange={jest.fn()} errorPrefix="stages.0.steps.0" />);
    for (const v of ['', 'fail', 'warn', 'ignore']) expect(option(v).disabled).toBe(false);
    expect(behaviorSelect().value).toBe('');
  });

  it('shows a save refusal on the step: failure behavior and env', () => {
    render(
      <StepEditor
        step={step({ failureBehavior: 'warn' })} onChange={jest.fn()} errorPrefix="stages.0.steps.0"
        errors={{
          'stages.0.steps.0.failureBehavior': 'failureBehavior "warn" is not allowed on a security plugin',
          'stages.0.steps.0.env': 'AUDIT_LEVEL="critical" is weaker than this plugin\'s scan threshold floor',
        }}
      />,
    );
    expect(behaviorSelect()).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/is not allowed on a security plugin/)).toBeInTheDocument();
    expect(screen.getByText(/AUDIT_LEVEL="critical" is weaker/)).toBeInTheDocument();
  });
});

describe('stepPluginCategory', () => {
  const plugins = [{ name: 'npm-audit', category: 'security' }, { name: 'lint', category: 'quality' }] as unknown as Plugin[];
  const entries = [
    { listing: { name: 'trivy', publisherHandle: 'official', category: 'security' } },
    { listing: { name: 'lint', publisherHandle: 'acme', category: 'security' } },
  ] as unknown as CatalogEntry[];

  it('resolves an own plugin first for an unqualified name, else the listing', () => {
    expect(stepPluginCategory(plugins, entries, { name: 'npm-audit' })).toBe('security');
    expect(stepPluginCategory(plugins, entries, { name: 'lint' })).toBe('quality');
    expect(stepPluginCategory(plugins, entries, { name: 'trivy' })).toBe('security');
  });

  it('resolves a qualified name against that publisher\'s listing only', () => {
    expect(stepPluginCategory(plugins, entries, { name: 'lint', publisher: 'acme' })).toBe('security');
    expect(stepPluginCategory(plugins, entries, { name: 'npm-audit', publisher: 'acme' })).toBeNull();
    expect(stepPluginCategory(plugins, entries, { name: '' })).toBeNull();
  });
});
