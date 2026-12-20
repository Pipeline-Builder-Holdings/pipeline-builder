// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Plugin contract enforcement: the pure checks the pipeline service
 * runs at create/update, and the synth-time guard in StageBuilder.
 */

import { jest, describe, it, expect } from '@jest/globals';
import { App, Stack } from 'aws-cdk-lib';
import { apiCoreMock } from './helpers/mock-api-core.js';

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock());

const createCodeBuildStepMock = jest.fn((opts: Record<string, unknown>) => ({ __step: true, id: opts.id }));
jest.unstable_mockModule('../src/core/pipeline-helpers.js', () => ({
  createCodeBuildStep: createCodeBuildStepMock,
  getComputeType: () => 'BUILD_GENERAL1_SMALL',
}));

const {
  assertPluginContract,
  checkPluginContract,
  collectPluginSteps,
  contractScopeFromTemplateScope,
  isContractValueOfType,
  pipelineContractScope,
  pluginLookupFilter,
  pluginStepLabel,
  stepEnvAssignments,
} = await import('../src/core/plugin-contract.js');
const { StageBuilder } = await import('../src/pipeline/stage-builder.js');
const { PipelineConfiguration } = await import('../src/pipeline/pipeline-configuration.js');
const { UniqueId } = await import('../src/core/id-generator.js');

describe('isContractValueOfType (mirrors the template evaluator)', () => {
  it.each([
    ['string', 'x', true],
    ['string', 3, true],
    ['string', { a: 1 }, false],
    ['number', 3, true],
    ['number', '3.5', true],
    ['number', 'three', false],
    ['number', Infinity, false],
    ['number', '  ', false],
    ['bool', true, true],
    ['bool', ' Yes ', true],
    ['bool', 0, true],
    ['bool', 'maybe', false],
    ['json', '{"a":1}', true],
    ['json', 42, true],
    ['json', '{bad', false],
    ['json', { a: 1 }, false],
    ['json', ['a'], false],
  ] as const)('%s accepts %j → %s', (type, value, ok) => {
    expect(isContractValueOfType(value, type)).toBe(ok);
  });
});

describe('checkPluginContract', () => {
  const contract = {
    requiredMetadata: ['env', 'count'],
    requiredVars: ['branch'],
    metadataTypes: { count: 'number' as const, enabled: 'bool' as const },
    varsTypes: { branch: 'string' as const, config: 'json' as const },
  };

  it('is empty when every required key is supplied with its declared type', () => {
    expect(checkPluginContract(contract, {
      metadata: { env: 'prod', count: '3', enabled: 'true' },
      vars: { branch: 'main', config: '{"x":1}' },
    })).toEqual([]);
  });

  it('reports missing keys (absent, null, empty string) and ill-typed values', () => {
    const issues = checkPluginContract(contract, {
      metadata: { env: '', count: 'many', enabled: 'perhaps' },
      vars: { branch: null, config: { x: 1 } },
    });
    expect(issues.map((i) => [i.kind, i.key, i.problem, i.expected])).toEqual([
      ['metadata', 'env', 'missing', undefined],
      ['metadata', 'count', 'type', 'number'],
      ['metadata', 'enabled', 'type', 'bool'],
      ['vars', 'branch', 'missing', undefined],
      ['vars', 'config', 'type', 'json'],
    ]);
    expect(issues[1]!.message).toBe('pipeline metadata.count must be a number, got "many"');
    expect(issues[4]!.message).toBe('pipeline vars.config must be a json, got an object');
  });

  it('does not type-check a value that is still a template (resolved later)', () => {
    expect(checkPluginContract(contract, {
      metadata: { env: 'prod', count: '{{ vars.n }}' },
      vars: { branch: 'main' },
    })).toEqual([]);
  });

  it('tolerates a plugin with no contract (null / absent fields)', () => {
    expect(checkPluginContract({ requiredMetadata: null, metadataTypes: null }, { metadata: {}, vars: {} })).toEqual([]);
    expect(checkPluginContract({}, { metadata: {}, vars: {} })).toEqual([]);
  });
});

describe('pipelineContractScope', () => {
  it('merges global ← defaults.metadata ← synth.metadata exactly as PipelineConfiguration does', () => {
    const props = {
      project: 'p',
      organization: 'o',
      global: { a: 'global', b: 'global' },
      defaults: { metadata: { b: 'defaults', c: 'defaults' } },
      synth: { source: { type: 'github', options: { repo: 'o/r' } }, plugin: { name: 'cdk-synth' }, metadata: { c: 'synth' } },
      vars: { branch: 'main' },
    };
    const scope = pipelineContractScope(props);
    expect(scope).toEqual({ metadata: { a: 'global', b: 'defaults', c: 'synth' }, vars: { branch: 'main' } });
    const config = new PipelineConfiguration(props as never);
    expect(contractScopeFromTemplateScope(config.getPipelineScope())).toEqual(scope);
  });

  it('treats absent / malformed sections as empty', () => {
    expect(pipelineContractScope({ global: ['x'], defaults: null, synth: 'x', vars: 3 })).toEqual({ metadata: {}, vars: {} });
    expect(contractScopeFromTemplateScope({})).toEqual({ metadata: {}, vars: {} });
  });
});

describe('collectPluginSteps / pluginLookupFilter', () => {
  it('lists synth then every stage step, with a path and a label per step', () => {
    const steps = collectPluginSteps({
      synth: { plugin: { name: 'cdk-synth' } },
      stages: [
        { stageName: 'test', steps: [{ plugin: { name: 'jest', alias: 'unit' } }, { plugin: { name: 'jest' } }] },
        { steps: [{ plugin: { name: 'trivy', filter: { version: '^1.0.0' } } }, { plugin: {} }, 'junk'] },
      ],
    });
    expect(steps).toEqual([
      { path: 'synth', label: 'synth', name: 'cdk-synth' },
      { path: 'stages[0].steps[0]', label: 'test/unit', name: 'jest', alias: 'unit' },
      { path: 'stages[0].steps[1]', label: 'test/jest', name: 'jest' },
      { path: 'stages[1].steps[0]', label: 'stage 2/trivy', name: 'trivy', filter: { version: '^1.0.0' } },
    ]);
    expect(collectPluginSteps(null)).toEqual([]);
  });

  it('carries a step\'s publisher and labels it publisher/name', () => {
    expect(collectPluginSteps({ stages: [{ stageName: 'scan', steps: [{ plugin: { publisher: 'acme', name: 'lint' } }, { plugin: { publisher: '', name: 'lint' } }] }] })).toEqual([
      { path: 'stages[0].steps[0]', label: 'scan/acme/lint', name: 'lint', publisher: 'acme' },
      { path: 'stages[0].steps[1]', label: 'scan/lint', name: 'lint' },
    ]);
  });

  it('carries a stage step\'s own failureBehavior (the save-time rule reads it)', () => {
    const props = {
      stages: [{
        stageName: 'Security',
        steps: [
          { plugin: { name: 'npm-audit' }, failureBehavior: 'warn' },
          { plugin: { name: 'trivy' } },
        ],
      }],
    };
    expect(collectPluginSteps(props)).toEqual([
      { path: 'stages[0].steps[0]', label: 'Security/npm-audit', name: 'npm-audit', failureBehavior: 'warn' },
      { path: 'stages[0].steps[1]', label: 'Security/trivy', name: 'trivy' },
    ]);
  });

  it('labels a step the one way every per-step record keys on', () => {
    expect(pluginStepLabel(null, { name: 'cdk-synth', alias: 'x' })).toBe('synth');
    expect(pluginStepLabel('Build', { name: 'trivy', alias: 'scan' })).toBe('Build/scan');
    expect(pluginStepLabel('Build', { name: 'lint', publisher: 'acme' })).toBe('Build/acme/lint');
    expect(pluginStepLabel('Build', { name: 'lint' })).toBe('Build/lint');
  });

  it('builds the same lookup filter synth sends', () => {
    expect(pluginLookupFilter({ name: 'jest' })).toEqual({ name: 'jest', isActive: true, isDefault: true });
    expect(pluginLookupFilter({ name: 'jest', filter: { version: '1.2.0' } })).toEqual({ name: 'jest', version: '1.2.0' });
    expect(pluginLookupFilter({ name: 'jest', filter: { name: 'other' } })).toEqual({ name: 'other' });
    expect(pluginLookupFilter({ name: 'lint', publisher: 'acme' })).toEqual({ name: 'lint', publisher: 'acme', isActive: true, isDefault: true });
    expect(pluginLookupFilter({ name: 'lint', publisher: 'acme', filter: { version: '^1.0.0' } })).toEqual({ name: 'lint', publisher: 'acme', version: '^1.0.0' });
  });
});

// Every door a pipeline can set a step's env var through: the scan threshold
// floors check each one (a weaker value in any of them is refused).
describe('stepEnvAssignments', () => {
  const props = {
    global: { 'AUDIT_LEVEL': 'low', 'aws:cdk:pipelines:codebuildstep:env': { AUDIT_LEVEL: 'g-action' } },
    defaults: { metadata: { 'aws:cdk:codebuild:buildenvironment:environmentvariables': JSON.stringify({ AUDIT_LEVEL: { value: 'd-project' } }) } },
    synth: { plugin: { name: 'cdk-synth' }, env: { AUDIT_LEVEL: 'synth-only' } },
    stages: [{
      stageName: 'Security',
      steps: [{
        plugin: { name: 'npm-audit', metadata: { AUDIT_LEVEL: 'ref' } },
        metadata: { 'aws:cdk:pipelines:codebuildstep:buildenvironment': { environmentVariables: { AUDIT_LEVEL: { value: 'step-be' } } } },
        env: { AUDIT_LEVEL: 'critical', OTHER: 'x' },
      }],
    }],
  };

  it('lists every value a stage step sets for the key, and where', () => {
    expect(stepEnvAssignments(props, 'stages[0].steps[0]', 'AUDIT_LEVEL')).toEqual([
      { where: 'global', value: 'low' },
      { where: 'global["aws:cdk:pipelines:codebuildstep:env"]', value: 'g-action' },
      { where: 'defaults.metadata["aws:cdk:codebuild:buildenvironment:environmentvariables"]', value: 'd-project' },
      { where: 'stages[0].steps[0].plugin.metadata', value: 'ref' },
      { where: 'stages[0].steps[0].metadata["aws:cdk:pipelines:codebuildstep:buildenvironment"].environmentVariables', value: 'step-be' },
      { where: 'stages[0].steps[0].env', value: 'critical' },
    ]);
  });

  it('lists a ShellStep\'s metadata env door', () => {
    const shell = { stages: [{ steps: [{ plugin: { name: 'lint' }, metadata: { 'aws:cdk:pipelines:shellstep:env': { AUDIT_LEVEL: 'none' } } }] }] };
    expect(stepEnvAssignments(shell, 'stages[0].steps[0]', 'AUDIT_LEVEL')).toEqual([
      { where: 'stages[0].steps[0].metadata["aws:cdk:pipelines:shellstep:env"]', value: 'none' },
    ]);
  });

  it('reads the synth step\'s own doors, and nothing for an unknown path or key', () => {
    expect(stepEnvAssignments(props, 'synth', 'AUDIT_LEVEL').map((a) => a.where)).toContain('synth.env');
    expect(stepEnvAssignments(props, 'stages[3].steps[0]', 'AUDIT_LEVEL')).toEqual([
      { where: 'global', value: 'low' },
      { where: 'global["aws:cdk:pipelines:codebuildstep:env"]', value: 'g-action' },
      { where: 'defaults.metadata["aws:cdk:codebuild:buildenvironment:environmentvariables"]', value: 'd-project' },
    ]);
    expect(stepEnvAssignments(props, 'stages[0].steps[0]', 'NOPE')).toEqual([]);
    // A door that isn't an object (an unparseable JSON string) sets nothing here; synth refuses it.
    expect(stepEnvAssignments({ global: { 'aws:cdk:pipelines:codebuildstep:env': '{bad' } }, 'synth', 'X')).toEqual([]);
  });
});

describe('synth-time guard', () => {
  it('assertPluginContract throws listing every unmet key', () => {
    expect(() => assertPluginContract(
      { name: 'helm-deploy', version: '1.0.0', requiredMetadata: ['namespace'], requiredVars: ['cluster'] },
      { metadata: {}, vars: {} },
      'deploy/helm',
    )).toThrow(/Step "deploy\/helm" uses plugin "helm-deploy@1.0.0" whose contract is not met:\n {2}• .*'namespace'\n {2}• .*'cluster'/);
    expect(() => assertPluginContract({ name: 'x', requiredVars: ['a'] }, { metadata: {}, vars: { a: 1 } }, 's')).not.toThrow();
  });

  function builder(pipelineScope: Record<string, unknown>, plugin: Record<string, unknown>) {
    return new StageBuilder({
      scope: new Stack(new App(), 'ContractStack'),
      pluginLookup: { plugin: () => ({ name: 'helm-deploy', version: '2.0.0', metadata: {}, ...plugin }) } as never,
      uniqueId: new UniqueId({ organization: 'acme', project: 'checkout' }),
      globalMetadata: {},
      orgId: 'org-1',
      pipelineScope,
    });
  }

  it('StageBuilder refuses a step whose plugin contract the pipeline does not meet', () => {
    const b = builder({ pipeline: { metadata: {}, vars: {} } }, { requiredMetadata: ['namespace'] });
    expect(() => b.addStage({ addWave: jest.fn() } as never, { stageName: 'deploy', steps: [{ plugin: { name: 'helm-deploy' } }] }))
      .toThrow(/Step "deploy\/helm-deploy" uses plugin "helm-deploy@2.0.0"/);
    expect(createCodeBuildStepMock).not.toHaveBeenCalled();
  });

  it('StageBuilder builds the step when the contract is met', () => {
    const b = builder({ pipeline: { metadata: { namespace: 'prod' }, vars: {} } }, { requiredMetadata: ['namespace'] });
    const pipeline = { addWave: jest.fn() };
    b.addStage(pipeline as never, { stageName: 'deploy', steps: [{ plugin: { name: 'helm-deploy' } }] });
    expect(pipeline.addWave).toHaveBeenCalledTimes(1);
  });
});
