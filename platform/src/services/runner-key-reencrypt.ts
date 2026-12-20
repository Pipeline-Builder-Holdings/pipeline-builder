// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The pipeline half of a secret-encryption rotation: re-wrap the runner
 * signing keys the pipeline service holds in Postgres
 * (`PIPELINE_INTERNAL.reencryptRunnerSigningKeys`). Platform's own
 * `secret-reencrypt.ts` covers MongoDB only, so every rotation flow here —
 * the per-org KMS config PUT / DELETE and the `reencrypt-secrets` script after a
 * SECRET_ENCRYPTION_KEY rotation — calls this AFTER its own Mongo pass.
 *
 * Never swallowed: the result is an explicit ok / failure the caller reports
 * (HTTP response, audit details, script exit code). A row the pipeline service
 * could not re-wrap is a failure too, because that org's runners stop signing.
 * No key material crosses this call; failures carry org id, kid and a message.
 */

import { callInternal, PIPELINE_INTERNAL } from '@pipeline-builder/api-core';
import { runRemoteReencrypt, type RemoteReencryptResult } from './remote-reencrypt.js';
import { config } from '../config/index.js';

export type RunnerKeyReencryptResult = RemoteReencryptResult<{ orgId: string; kid: string; error: string }>;

/**
 * Ask the pipeline service to re-encrypt its runner signing keys.
 *
 *  - no `orgId`: every org (after a SECRET_ENCRYPTION_KEY rotation);
 *  - `orgId` + `previousKmsConfig`: one org after its per-org KMS config changed
 *    (`null` = the rows were under the shared provider).
 */
export function reencryptRunnerSigningKeys(
  input: { orgId?: string; previousKmsConfig?: { keyId: string; ciphertextBase64: string } | null } = {},
): Promise<RunnerKeyReencryptResult> {
  const body = input.orgId
    ? { orgId: input.orgId, previousKmsConfig: input.previousKmsConfig ?? null }
    : {};
  return runRemoteReencrypt({
    service: 'pipeline',
    subject: 'Runner signing key',
    unit: 'key',
    endpoint: () => ({
      host: config.pipeline.serviceHost,
      port: config.pipeline.servicePort,
      timeout: config.pipeline.runnerKeyReencryptTimeoutMs,
    }),
    call: (client, options) => callInternal(client, PIPELINE_INTERNAL.reencryptRunnerSigningKeys, { body, options }),
    rowName: (f) => `${f.orgId}/${f.kid}`,
  });
}
