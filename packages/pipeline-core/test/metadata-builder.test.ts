// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from '@jest/globals';
import {
  metadataForCodePipeline,
  metadataForCodeBuildStep,
  metadataForShellStep,
  metadataForBuildEnvironment,
} from '../src/core/metadata-builder.js';
import {
  asInt,
  networkConfigFromMetadata,
  parsePipelineVariables,
  roleConfigFromMetadata,
  securityGroupConfigFromMetadata,
} from '../src/core/metadata-config.js';
import { MetadataKeys } from '../src/core/pipeline-types.js';

describe('metadataForCodePipeline', () => {
  it('should extract boolean keys from metadata', () => {
    const metadata = {
      'aws:cdk:pipelines:codepipeline:selfmutation': true,
      'aws:cdk:pipelines:codepipeline:crossaccountkeys': 'true',
      'aws:cdk:pipelines:codepipeline:dockerenabledforsynth': false,
    };
    const config = metadataForCodePipeline(metadata);
    expect(config).toEqual({
      selfMutation: true,
      crossAccountKeys: true,
      dockerEnabledForSynth: false,
    });
  });

  it('should extract passthrough keys from metadata', () => {
    const metadata = {
      'aws:cdk:pipelines:codepipeline:pipelinename': 'my-pipeline',
    };
    const config = metadataForCodePipeline(metadata);
    expect(config).toEqual({ pipelineName: 'my-pipeline' });
  });

  it('should return empty object for no matching metadata', () => {
    const config = metadataForCodePipeline({});
    expect(config).toEqual({});
  });

  it('should skip metadata keys not in namespace', () => {
    const metadata = {
      'unknown:key': 'value',
      'aws:cdk:custom:key': 'value2',
    };
    const config = metadataForCodePipeline(metadata);
    expect(config).toEqual({});
  });
});

/**
 * Keys whose CDK prop is a CONSTRUCT (an IRole, an IBucket, a FileSet, …) or a
 * platform-resolved default. Metadata is tenant JSON, so a value there can never
 * be the construct: passed through, `role: "arn:…"` crashed the synth with a
 * TypeError, and a JSON `codeBuildDefaults` silently replaced the platform's own
 * (the bootstrap image, PLATFORM_BASE_URL, PIPELINE_ID). Refused with the key named.
 */
describe('construct-typed metadata keys', () => {
  it.each([
    ['aws:cdk:pipelines:codebuildstep:role', 'arn:aws:iam::111111111111:role/x'],
    ['aws:cdk:pipelines:codebuildstep:actionrole', 'arn:aws:iam::111111111111:role/x'],
    ['aws:cdk:pipelines:codebuildstep:filesystemlocations', [{ identifier: 'efs' }]],
  ])('refuses a JSON %s on a step', (key, value) => {
    expect(() => metadataForCodeBuildStep({ [key]: value } as never)).toThrow(new RegExp(key));
  });

  it.each([
    ['aws:cdk:pipelines:codepipeline:role', 'arn:aws:iam::111111111111:role/x'],
    ['aws:cdk:pipelines:codepipeline:artifactbucket', 'my-bucket'],
    ['aws:cdk:pipelines:codepipeline:dockercredentials', '[]'],
    ['aws:cdk:pipelines:codepipeline:codebuilddefaults', { buildEnvironment: { privileged: true } }],
    ['aws:cdk:pipelines:codepipeline:synthcodebuilddefaults', '{}'],
    ['aws:cdk:pipelines:codepipeline:synth', 'x'],
    ['aws:cdk:pipelines:codepipeline:codepipeline', 'x'],
    ['aws:cdk:pipelines:codepipeline:crossregionreplicationbuckets', { 'us-east-1': 'b' }],
  ])('refuses a JSON %s on the pipeline', (key, value) => {
    expect(() => metadataForCodePipeline({ [key]: value } as never)).toThrow(new RegExp(key));
  });

  it('passes a real construct through (a programmatic caller)', () => {
    class FakeRole { roleArn = 'arn'; }
    const role = new FakeRole();
    expect(metadataForCodeBuildStep({ 'aws:cdk:pipelines:codebuildstep:role': role as never })).toEqual({ role });
  });
});

describe('metadataForCodeBuildStep', () => {
  it('should extract CodeBuildStep passthrough keys', () => {
    const metadata = {
      'aws:cdk:pipelines:codebuildstep:projectname': 'MyProject',
      'aws:cdk:pipelines:codebuildstep:timeout': 30,
    };
    const config = metadataForCodeBuildStep(metadata);
    expect(config).toEqual({ projectName: 'MyProject', timeout: 30 });
  });

  describe('rolePolicyStatements (tenant JSON — a second door to IAM)', () => {
    const KEY = 'aws:cdk:pipelines:codebuildstep:rolepolicystatements';

    it('normalises plain JSON statements into PolicyStatements', () => {
      const config = metadataForCodeBuildStep({
        [KEY]: [{ Effect: 'Allow', Action: ['s3:GetObject'], Resource: ['arn:aws:s3:::bucket/*'] }],
      } as never);
      expect(config.rolePolicyStatements).toHaveLength(1);
      expect(config.rolePolicyStatements![0].toStatementJson()).toMatchObject({ Action: 's3:GetObject', Effect: 'Allow' });
    });

    it.each([
      [{ Effect: 'Allow', Action: '*', Resource: '*' }],
      [{ Effect: 'Allow', Action: ['iam:*'], Resource: ['*'] }],
      // NotAction / NotResource invert the grant: "everything except X".
      [{ Effect: 'Allow', NotAction: ['iam:DeleteUser'], Resource: '*' }],
      [{ Effect: 'Allow', Action: 'iam:*', NotResource: 'arn:aws:iam::123456789012:role/x' }],
    ])('refuses an admin-equivalent statement %j', (stmt) => {
      expect(() => metadataForCodeBuildStep({ [KEY]: [stmt] } as never)).toThrow(/admin-equivalent/);
    });

    it('allows a broad statement only with the explicit opt-out', () => {
      const config = metadataForCodeBuildStep({
        [KEY]: [{ Effect: 'Allow', Action: '*', Resource: '*' }],
        'aws:cdk:pipelines:codebuildstep:allowbroadpermissions': 'true',
      } as never);
      expect(config.rolePolicyStatements).toHaveLength(1);
    });

    it('never counts a Deny as broad', () => {
      expect(() => metadataForCodeBuildStep({ [KEY]: [{ Effect: 'Deny', Action: '*', Resource: '*' }] } as never)).not.toThrow();
    });

    it('rejects a non-object entry', () => {
      expect(() => metadataForCodeBuildStep({ [KEY]: ['s3:*'] } as never)).toThrow(/must be an IAM statement object/);
    });
  });
});

describe('metadataForShellStep', () => {
  it('should extract ShellStep passthrough keys', () => {
    const metadata = {
      'aws:cdk:pipelines:shellstep:primaryoutputdirectory': 'dist',
    };
    const config = metadataForShellStep(metadata);
    expect(config).toEqual({ primaryOutputDirectory: 'dist' });
  });
});

describe('metadataForBuildEnvironment', () => {
  it('should extract BuildEnvironment boolean and passthrough keys', () => {
    const metadata = {
      'aws:cdk:codebuild:buildenvironment:privileged': true,
      'aws:cdk:codebuild:buildenvironment:computetype': 'LARGE',
    };
    const config = metadataForBuildEnvironment(metadata);
    expect(config).toEqual({ privileged: true, computeType: 'LARGE' });
  });

  it('should coerce string "true" to boolean for privileged', () => {
    const metadata = {
      'aws:cdk:codebuild:buildenvironment:privileged': 'true',
    };
    const config = metadataForBuildEnvironment(metadata);
    expect(config).toEqual({ privileged: true });
  });

  it('should coerce string "false" to boolean for privileged', () => {
    const metadata = {
      'aws:cdk:codebuild:buildenvironment:privileged': 'false',
    };
    const config = metadataForBuildEnvironment(metadata);
    expect(config).toEqual({ privileged: false });
  });
});

describe('networkConfigFromMetadata', () => {
  it('builds a subnetIds config (inferred variant)', () => {
    const config = networkConfigFromMetadata({
      [MetadataKeys.NETWORK_VPC_ID]: 'vpc-123',
      [MetadataKeys.NETWORK_SUBNET_IDS]: 'subnet-a,subnet-b',
    });
    expect(config).toEqual({
      type: 'subnetIds',
      options: { vpcId: 'vpc-123', subnetIds: ['subnet-a', 'subnet-b'] },
    });
  });

  it('builds a vpcLookup config from tags', () => {
    const config = networkConfigFromMetadata({
      [MetadataKeys.NETWORK_TAGS]: '{"Environment":"prod"}',
      [MetadataKeys.NETWORK_SUBNET_TYPE]: 'PRIVATE_WITH_EGRESS',
    });
    expect(config).toEqual({
      type: 'vpcLookup',
      options: { tags: { Environment: 'prod' }, subnetType: 'PRIVATE_WITH_EGRESS' },
    });
  });

  it('returns undefined with no network metadata', () => {
    expect(networkConfigFromMetadata({})).toBeUndefined();
  });
});

describe('roleConfigFromMetadata', () => {
  it('builds a roleArn config (inferred variant)', () => {
    const config = roleConfigFromMetadata({
      [MetadataKeys.ROLE_ARN]: 'arn:aws:iam::111:role/r',
      [MetadataKeys.ROLE_MUTABLE]: 'false',
    });
    expect(config).toEqual({
      type: 'roleArn',
      options: { roleArn: 'arn:aws:iam::111:role/r', mutable: false },
    });
  });

  it('returns undefined with no role metadata', () => {
    expect(roleConfigFromMetadata({})).toBeUndefined();
  });

  // The pipeline role is assumed by CodePipeline; a role trusting only
  // codebuild.amazonaws.com (the removed `codeBuildDefault` type) failed
  // CreatePipeline at deploy. It is not a role type at all any more.
  it('does not build a codeBuildDefault role', () => {
    expect(roleConfigFromMetadata({ [MetadataKeys.ROLE_TYPE]: 'codeBuildDefault', [MetadataKeys.ROLE_NAME]: 'Build' })).toBeUndefined();
  });
});

describe('securityGroupConfigFromMetadata', () => {
  it('builds a securityGroupIds config (inferred variant)', () => {
    const config = securityGroupConfigFromMetadata({
      [MetadataKeys.SECURITY_GROUP_IDS]: 'sg-1,sg-2',
    });
    expect(config).toEqual({
      type: 'securityGroupIds',
      options: { securityGroupIds: ['sg-1', 'sg-2'] },
    });
  });

  it('builds a securityGroupLookup config', () => {
    const config = securityGroupConfigFromMetadata({
      [MetadataKeys.SECURITY_GROUP_NAME]: 'build-sg',
      [MetadataKeys.SECURITY_GROUP_VPC_ID]: 'vpc-9',
    });
    expect(config).toEqual({
      type: 'securityGroupLookup',
      options: { securityGroupName: 'build-sg', vpcId: 'vpc-9' },
    });
  });

  it('returns undefined with no security-group metadata', () => {
    expect(securityGroupConfigFromMetadata({})).toBeUndefined();
  });
});

describe('asInt', () => {
  it('coerces positive integers from string or number', () => {
    expect(asInt('30')).toBe(30);
    expect(asInt(7)).toBe(7);
  });

  it('rejects non-positive, fractional, and invalid values', () => {
    expect(asInt('0')).toBeUndefined();
    expect(asInt('-5')).toBeUndefined();
    expect(asInt('1.5')).toBeUndefined();
    expect(asInt('abc')).toBeUndefined();
    expect(asInt(undefined)).toBeUndefined();
    expect(asInt('')).toBeUndefined();
  });
});

describe('parsePipelineVariables', () => {
  it('parses a JSON array of variable specs', () => {
    const specs = parsePipelineVariables(
      '[{"name":"ENV","default":"prod","description":"target env"},{"name":"REGION"}]',
    );
    expect(specs).toEqual([
      { name: 'ENV', defaultValue: 'prod', description: 'target env' },
      { name: 'REGION' },
    ]);
  });

  it('accepts an already-parsed array (defaultValue alias)', () => {
    const specs = parsePipelineVariables([{ name: 'ENV', defaultValue: 'prod' }]);
    expect(specs).toEqual([{ name: 'ENV', defaultValue: 'prod' }]);
  });

  it('parses a compact name=default comma list', () => {
    const specs = parsePipelineVariables('ENV=prod,REGION=us-east-1,FLAG');
    expect(specs).toEqual([
      { name: 'ENV', defaultValue: 'prod' },
      { name: 'REGION', defaultValue: 'us-east-1' },
      { name: 'FLAG' },
    ]);
  });

  it('skips entries without a name and handles empty/malformed input', () => {
    expect(parsePipelineVariables(undefined)).toEqual([]);
    expect(parsePipelineVariables('')).toEqual([]);
    expect(parsePipelineVariables('[{"default":"x"}]')).toEqual([]);
    expect(parsePipelineVariables('[not json')).toEqual([{ name: '[not json' }]);
  });
});
