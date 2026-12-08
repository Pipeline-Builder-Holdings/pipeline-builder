// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Re-encrypt the secrets the plugin service stores in Postgres after a
 * `SECRET_ENCRYPTION_KEY` (or KMS-wrapped master) rotation —
 * `PLUGIN_INTERNAL.reencryptSecrets`, called by platform's `reencrypt-secrets`
 * script after its own Mongo pass:
 *
 *  - `plugin_security_notification_prefs.webhook_secret` and `.external_email_enc`
 *    (salted by the row's org);
 *  - `plugin_submissions.email_enc` (salted by the system org).
 *
 * Each value is decrypted with the current key, falling back to
 * `SECRET_ENCRYPTION_KEY_PREVIOUS` exactly as `decryptSecret` does, re-wrapped
 * under the current key, and written ONLY where the column still holds the
 * value read — an admin's concurrent edit (or a submission's purge) is kept,
 * never overwritten or resurrected. A value that does not open is left as it
 * is and reported by table, row and column; never the value or the plaintext.
 * The plugin service holds no per-org KMS provider (its secrets are always
 * under the shared master), so a per-org KMS change has nothing to move here.
 */

import { decryptSecret, encryptSecret, errorMessage, isEncryptedBlob, SYSTEM_ORG_ID, type KeyProvider } from '@pipeline-builder/api-core';
import { schema } from '@pipeline-builder/pipeline-data';
import { and, eq, isNotNull, or } from 'drizzle-orm';
import { elevated } from './ecosystem/store.js';

/** One encrypted column value. */
export interface StoredSecret {
  table: 'plugin_security_notification_prefs' | 'plugin_submissions';
  rowId: string;
  column: 'webhook_secret' | 'external_email_enc' | 'email_enc';
  /** The encryption scope (salt): the row's org, or the system org. */
  scope: string;
  value: string;
}

/** Where the secrets are read from and written back to (Postgres, unless a test injects one). */
export interface PluginSecretStore {
  list(): Promise<StoredSecret[]>;
  /** Write `next` only where the column still holds `secret.value`; true when it did. */
  writeIfUnchanged(secret: StoredSecret, next: string): Promise<boolean>;
}

export interface PluginSecretReencryptResult {
  scanned: number;
  reencrypted: number;
  failures: Array<{ table: string; rowId: string; column: string; error: string }>;
}

/** Keys for one run: the process's defaults unless a test injects them. */
export interface PluginSecretKeys {
  current?: KeyProvider;
  previous?: KeyProvider | null;
}

const P = () => schema.pluginSecurityNotificationPref;
const S = () => schema.pluginSubmission;

const PREF_COLUMNS = {
  webhook_secret: () => P().webhookSecret,
  external_email_enc: () => P().externalEmailEnc,
} as const;

export const postgresSecretStore: PluginSecretStore = {
  async list() {
    const out: StoredSecret[] = [];
    const prefs = await elevated((tx) => tx.select({ orgId: P().orgId, webhookSecret: P().webhookSecret, externalEmailEnc: P().externalEmailEnc })
      .from(P()).where(or(isNotNull(P().webhookSecret), isNotNull(P().externalEmailEnc))));
    for (const r of prefs) {
      if (r.webhookSecret) out.push({ table: 'plugin_security_notification_prefs', rowId: r.orgId, column: 'webhook_secret', scope: r.orgId, value: r.webhookSecret });
      if (r.externalEmailEnc) out.push({ table: 'plugin_security_notification_prefs', rowId: r.orgId, column: 'external_email_enc', scope: r.orgId, value: r.externalEmailEnc });
    }
    const subs = await elevated((tx) => tx.select({ id: S().id, emailEnc: S().emailEnc }).from(S()).where(isNotNull(S().emailEnc)));
    for (const r of subs) {
      if (r.emailEnc) out.push({ table: 'plugin_submissions', rowId: r.id, column: 'email_enc', scope: SYSTEM_ORG_ID, value: r.emailEnc });
    }
    return out;
  },
  async writeIfUnchanged(secret, next) {
    if (secret.table === 'plugin_submissions') {
      const rows = await elevated((tx) => tx.update(S()).set({ emailEnc: next })
        .where(and(eq(S().id, secret.rowId), eq(S().emailEnc, secret.value))).returning({ id: S().id }));
      return rows.length > 0;
    }
    const column = PREF_COLUMNS[secret.column as keyof typeof PREF_COLUMNS];
    const set = secret.column === 'webhook_secret' ? { webhookSecret: next } : { externalEmailEnc: next };
    const rows = await elevated((tx) => tx.update(P()).set(set)
      .where(and(eq(P().orgId, secret.rowId), eq(column(), secret.value))).returning({ orgId: P().orgId }));
    return rows.length > 0;
  },
};

/** A short, material-free reason for a value that did not re-wrap. */
function reasonOf(err: unknown): string {
  const m = errorMessage(err);
  if (/mismatch/i.test(m)) return 'kms key id mismatch';
  if (/authenticate|auth tag|unable to/i.test(m)) return 'decrypt failed';
  return m.slice(0, 120);
}

/** Re-wrap every stored plugin secret under the current key (see the module comment). */
export async function reencryptPluginSecrets(
  store: PluginSecretStore = postgresSecretStore,
  keys: PluginSecretKeys = {},
): Promise<PluginSecretReencryptResult> {
  const secrets = await store.list();
  const result: PluginSecretReencryptResult = { scanned: secrets.length, reencrypted: 0, failures: [] };
  for (const secret of secrets) {
    try {
      let blob: unknown;
      try {
        blob = JSON.parse(secret.value);
      } catch {
        throw new Error('stored value is not an encrypted blob');
      }
      if (!isEncryptedBlob(blob)) throw new Error('stored value is not an encrypted blob');
      const plaintext = keys.current
        ? await decryptSecret(blob, secret.scope, keys.current, keys.previous ?? null)
        : await decryptSecret(blob, secret.scope);
      const next = JSON.stringify(keys.current
        ? await encryptSecret(plaintext, secret.scope, keys.current)
        : await encryptSecret(plaintext, secret.scope));
      // A miss: the value changed since it was read — its writer used the
      // current key, so it is kept and simply not counted.
      if (await store.writeIfUnchanged(secret, next)) result.reencrypted++;
    } catch (err) {
      result.failures.push({ table: secret.table, rowId: secret.rowId, column: secret.column, error: reasonOf(err) });
    }
  }
  return result;
}
