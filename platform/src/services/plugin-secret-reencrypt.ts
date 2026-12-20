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

import { callInternal, PLUGIN_INTERNAL } from '@pipeline-builder/api-core';
import { runRemoteReencrypt, type RemoteReencryptResult } from './remote-reencrypt.js';
import { config } from '../config/index.js';

export type PluginSecretReencryptResult = RemoteReencryptResult<{ table: string; rowId: string; column: string; error: string }>;

/** Ask the plugin service to re-encrypt every secret it stores. */
export function reencryptPluginSecrets(): Promise<PluginSecretReencryptResult> {
  return runRemoteReencrypt({
    service: 'plugin',
    subject: 'Plugin secret',
    unit: 'value',
    endpoint: () => ({
      host: config.plugin.serviceHost,
      port: config.plugin.servicePort,
      timeout: config.plugin.secretReencryptTimeoutMs,
    }),
    call: (client, options) => callInternal(client, PLUGIN_INTERNAL.reencryptSecrets, { body: {}, options }),
    rowName: (f) => `${f.table}/${f.rowId}/${f.column}`,
  });
}
