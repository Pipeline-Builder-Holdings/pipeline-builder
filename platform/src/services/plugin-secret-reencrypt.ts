// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The plugin half of a SECRET_ENCRYPTION_KEY rotation: re-wrap the secrets the
 * plugin service stores in Postgres (`PLUGIN_INTERNAL.reencryptSecrets`) —
 * `plugin_security_notification_prefs.webhook_secret` / `.external_email_enc`
 * and `plugin_submissions.email_enc`. The `reencrypt-secrets` script calls it
 * after its own Mongo pass. A per-org KMS change has nothing to move there (the
 * plugin service always encrypts under the shared master).
 *
 * Never swallowed: the result is an explicit ok / failure the script reports
 * (exit code, audit details). A value the plugin service could not re-wrap is a
 * failure too, because it stops opening once the previous key is dropped. No
 * secret crosses this call; failures carry table, row id, column and a reason.
 */

import {
  PLUGIN_INTERNAL,
  SYSTEM_ORG_ID,
  callInternal,
  createSafeClient,
  errorMessage,
  getServiceAuthHeader,
} from '@pipeline-builder/api-core';
import { config } from '../config/index.js';

const REENCRYPT = PLUGIN_INTERNAL.reencryptSecrets;

export interface PluginSecretReencryptCounts {
  scanned: number;
  reencrypted: number;
  failures: Array<{ table: string; rowId: string; column: string; error: string }>;
}

/** `ok: false` = the job did not run or some values stayed unreadable; `error` says which. */
export type PluginSecretReencryptResult =
  | { ok: true; counts: PluginSecretReencryptCounts }
  | { ok: false; error: string; counts?: PluginSecretReencryptCounts };

/** Ask the plugin service to re-encrypt every secret it stores. */
export async function reencryptPluginSecrets(): Promise<PluginSecretReencryptResult> {
  try {
    const client = createSafeClient({
      host: config.plugin.serviceHost,
      port: config.plugin.servicePort,
      timeout: config.plugin.secretReencryptTimeoutMs,
    });
    const result = await callInternal(client, REENCRYPT, {
      body: {},
      options: { headers: { Authorization: getServiceAuthHeader({ serviceName: 'platform', orgId: SYSTEM_ORG_ID, role: 'owner' }) } },
    });
    if (!result.ok) {
      const why = result.reason === 'unreachable' ? 'plugin service unreachable'
        : result.reason === 'status' ? `plugin service responded HTTP ${result.status}`
          : `unreadable plugin response (${result.error})`;
      return { ok: false, error: `Plugin secret re-encryption failed: ${why}` };
    }
    const counts = result.data;
    if (counts.failures.length > 0) {
      return {
        ok: false,
        counts,
        error: `Plugin secret re-encryption left ${counts.failures.length} value(s) unreadable: `
          + counts.failures.map((f) => `${f.table}/${f.rowId}/${f.column}`).join(', '),
      };
    }
    return { ok: true, counts };
  } catch (err) {
    return { ok: false, error: `Plugin secret re-encryption failed: ${errorMessage(err)}` };
  }
}
