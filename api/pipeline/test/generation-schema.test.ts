// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The AI generation schema speaks the same closed vocabularies as the pipeline
 * schema it feeds: a value the service accepts on a saved pipeline must be one
 * the model is allowed to produce, and nothing else.
 */

import { describe, it, expect } from '@jest/globals';
import { PIPELINE_SOURCE_TRIGGERS, PLUGIN_FAILURE_BEHAVIORS, VISIBILITIES } from '@pipeline-builder/api-core';
import { PipelineGenerationSchema } from '../src/services/generation-schema.js';

function props(over: { trigger?: string; visibility?: string; failureBehavior?: string }) {
  const plugin = { name: 'cdk-synth', filter: over.visibility ? { visibility: over.visibility } : undefined };
  return {
    project: 'p',
    organization: 'o',
    synth: { source: { type: 'github', options: { repo: 'a/b', trigger: over.trigger } }, plugin },
    stages: [{ stageName: 'Test', steps: [{ plugin, failureBehavior: over.failureBehavior }] }],
  };
}

describe('PipelineGenerationSchema vocabularies', () => {
  it.each(PIPELINE_SOURCE_TRIGGERS)('accepts source trigger %s', (trigger) => {
    expect(PipelineGenerationSchema.safeParse(props({ trigger })).success).toBe(true);
  });

  it.each(PLUGIN_FAILURE_BEHAVIORS)('accepts failure behavior %s', (failureBehavior) => {
    expect(PipelineGenerationSchema.safeParse(props({ failureBehavior })).success).toBe(true);
  });

  // Every visibility the plugin filter itself accepts — an org-shared plugin
  // included — so a generated pipeline can pin what a hand-written one can.
  it.each(VISIBILITIES)('accepts plugin filter visibility %s', (visibility) => {
    expect(PipelineGenerationSchema.safeParse(props({ visibility })).success).toBe(true);
  });

  it('refuses values outside the vocabularies', () => {
    expect(PipelineGenerationSchema.safeParse(props({ trigger: 'WEBHOOK' })).success).toBe(false);
    expect(PipelineGenerationSchema.safeParse(props({ failureBehavior: 'retry' })).success).toBe(false);
    expect(PipelineGenerationSchema.safeParse(props({ visibility: 'everyone' })).success).toBe(false);
  });
});

/**
 * Every field the model may write must reach the pipeline in the shape the
 * pipeline reads — a shape only the generation schema accepts fails the draft's
 * Check or its synth.
 */
describe('PipelineGenerationSchema shapes match the pipeline', () => {
  const base = props({});

  it('writes defaults.network as the typed NetworkConfig the synth and the console read', () => {
    const subnets = { type: 'subnetIds', options: { vpcId: 'vpc-1', subnetIds: ['subnet-a', 'subnet-b'] } };
    const parsed = PipelineGenerationSchema.safeParse({ ...base, defaults: { network: subnets } });
    expect(parsed.success && parsed.data.defaults?.network).toEqual(subnets);
    const vpc = { type: 'vpcId', options: { vpcId: 'vpc-1' } };
    const byVpc = PipelineGenerationSchema.safeParse({ ...base, defaults: { network: vpc } });
    expect(byVpc.success && byVpc.data.defaults?.network).toEqual(vpc);
    // The untyped shape the synth refuses ("Unknown network config type").
    expect(PipelineGenerationSchema.safeParse({ ...base, defaults: { network: { vpcId: 'vpc-1', subnetIds: ['subnet-a'] } } }).success).toBe(false);
  });

  it('never carries a step inputArtifact (the pipeline reads an artifact key the model cannot know, not a step name)', () => {
    const step = { plugin: { name: 'build' }, inputArtifact: 'Build' };
    const parsed = PipelineGenerationSchema.safeParse({ ...base, stages: [{ stageName: 'Test', steps: [step] }] });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.stages?.[0]?.steps[0]).not.toHaveProperty('inputArtifact');
  });
});
