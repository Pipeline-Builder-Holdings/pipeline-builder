// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { Aws } from 'aws-cdk-lib';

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
  return `arn:${Aws.PARTITION}:secretsmanager:${Aws.REGION}:${Aws.ACCOUNT_ID}:secret:${secretName}-??????`;
}
