// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from '@jest/globals';
import { Stack } from 'aws-cdk-lib';
import { secretArnForName } from '../src/core/secret-arn.js';

describe('secretArnForName', () => {
  it('scopes to one secret by name in the stack partition/region/account', () => {
    const stack = new Stack();
    expect(stack.resolve(secretArnForName('pipeline-builder/org-1/platform'))).toEqual({
      'Fn::Join': ['', [
        'arn:', { Ref: 'AWS::Partition' },
        ':secretsmanager:', { Ref: 'AWS::Region' },
        ':', { Ref: 'AWS::AccountId' },
        ':secret:pipeline-builder/org-1/platform-??????',
      ]],
    });
  });

  it.each([
    ['an org id of *', 'pipeline-builder/*/platform'],
    ['a ? in the name', 'pipeline-builder/org-?/platform'],
    ['a space', 'pipeline-builder/org 1/platform'],
    ['an empty name', ''],
  ])('REGRESSION: refuses %s (IAM reads * and ? as wildcards over other secrets)', (_why, name) => {
    // `*` / `?` are IAM wildcards in a Resource: an orgId of `*` turned the
    // synth's grant into every org's platform secret in the account.
    expect(() => secretArnForName(name)).toThrow(/not a valid Secrets Manager secret name/);
  });
});
