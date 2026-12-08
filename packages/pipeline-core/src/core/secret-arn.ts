// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { Aws } from 'aws-cdk-lib';

const SECRET_NAME = /^[A-Za-z0-9/_+=.@-]{1,512}$/;

/**
 * Refuse a name Secrets Manager would not accept ([A-Za-z0-9/_+=.@-]) before it
 * reaches an IAM Resource — above all `*` and `?`, which IAM reads as wildcards:
 * an orgId of `*` would grant every org's secret in the account instead of one.
 */
export function assertSecretName(secretName: string): void {
  if (!SECRET_NAME.test(secretName)) {
    throw new Error(`"${secretName}" is not a valid Secrets Manager secret name (allowed: A-Z a-z 0-9 / _ + = . @ -)`);
  }
}

/**
 * IAM resource ARN for ONE Secrets Manager secret, by name, in the deploying
 * stack's partition/region/account (pseudo parameters — never a hardcoded
 * `arn:aws` or a `*:*` wildcard).
 *
 * Secrets Manager appends `-` plus exactly six random characters to every
 * secret ARN, so the suffix is `-??????` (AWS's documented pattern), not `-*`:
 * `-*` would also match a sibling secret whose name merely starts with this
 * one plus a dash (e.g. `…/platform-extra`).
 */
export function secretArnForName(secretName: string): string {
  assertSecretName(secretName);
  return `arn:${Aws.PARTITION}:secretsmanager:${Aws.REGION}:${Aws.ACCOUNT_ID}:secret:${secretName}-??????`;
}
