// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The `quota.threshold` webhook's HMAC signing secret. Random, stored encrypted
 * under the account root's key (api-core `encryptSecret`), shown to the billing
 * contact once — when the webhook is first set, and on rotate — and passed to
 * api-core's webhook channel as `target.secret`, which signs every delivery
 * (`X-PB-Timestamp` + `X-PB-Signature`, the timestamp inside the HMAC).
 */

import { randomBytes } from 'node:crypto';
import { decryptSecret, encryptSecret, isEncryptedBlob } from '@pipeline-builder/api-core';

/** A fresh secret (shown once) and its encrypted form for the settings row. */
export async function mintWebhookSecret(rootOrgId: string): Promise<{ secret: string; stored: string }> {
  const secret = `whsec_${randomBytes(32).toString('base64url')}`;
  return { secret, stored: JSON.stringify(await encryptSecret(secret, rootOrgId)) };
}

/** Decrypt a stored secret. Throws when it cannot be read. */
export async function readWebhookSecret(stored: string, rootOrgId: string): Promise<string> {
  const blob: unknown = JSON.parse(stored);
  if (!isEncryptedBlob(blob)) throw new Error('webhook secret is not an encrypted blob');
  return decryptSecret(blob, rootOrgId);
}
