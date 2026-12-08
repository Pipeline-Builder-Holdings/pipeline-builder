// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The plugin half of a SECRET_ENCRYPTION_KEY rotation, against a REAL Postgres
 * (PGlite + the shipped init script). The three encrypted columns the plugin
 * service writes — a security webhook's signing secret, an org's external
 * security address and an anonymous submitter's address — were missed by every
 * rotation tool, so they all became unreadable the moment the previous key was
 * dropped. Pins: each is re-wrapped under the new key, a value that does not
 * open is reported (never its value) and left as it was, and a value a
 * concurrent writer replaced is not overwritten.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import { decryptSecret, encryptSecret, EnvKeyProvider, SYSTEM_ORG_ID } from '@pipeline-builder/api-core';
import { bootTenantDb, type TenantTestDb } from '@pipeline-builder/pipeline-data/testing';

process.env.JWT_SECRET ||= 'plugin-secret-reencrypt-test-secret';

const { reencryptPluginSecrets, postgresSecretStore } = await import('../src/services/secret-reencrypt.js');

const OLD = new EnvKeyProvider('a'.repeat(64));
const NEW = new EnvKeyProvider('b'.repeat(64));
const STRANGER = new EnvKeyProvider('c'.repeat(64));
const ORG = 'org-rotated';
const SUB = '00000000-0000-4000-8000-0000000000aa';

let tdb: TenantTestDb;
const owner = <T>(fn: (q: TenantTestDb['pglite']) => Promise<T>) => tdb.asOwner(fn);
const wrap = async (plain: string, scope: string, key = OLD) => JSON.stringify(await encryptSecret(plain, scope, key));
const open = async (stored: string, scope: string, key = NEW) => decryptSecret(JSON.parse(stored), scope, key, null);

beforeAll(async () => { tdb = await bootTenantDb(); }, 120_000);
afterAll(async () => { await tdb?.close(); });
beforeEach(async () => {
  await owner((q) => q.exec('DELETE FROM plugin_security_notification_prefs; DELETE FROM plugin_submissions;'));
});

describe('reencryptPluginSecrets', () => {
  it('re-wraps the webhook secret, the external address and the submitter address under the current key', async () => {
    const webhook = await wrap('whsec-1', ORG);
    const external = await wrap('sec@acme.io', ORG);
    const submitter = await wrap('anon@sub.io', SYSTEM_ORG_ID);
    await owner((q) => q.query('INSERT INTO plugin_security_notification_prefs (org_id, webhook_secret, external_email_enc) VALUES ($1, $2, $3)', [ORG, webhook, external]));
    await owner((q) => q.query('INSERT INTO plugin_submissions (id, email_enc, name, version, spec, expires_at) VALUES ($1, $2, $3, $4, $5, $6)', [SUB, submitter, 'p', '1.0.0', '{}', new Date(Date.now() + 86_400_000)]));

    const result = await reencryptPluginSecrets(postgresSecretStore, { current: NEW, previous: OLD });

    expect(result).toEqual({ scanned: 3, reencrypted: 3, failures: [] });
    const prefs = await owner((q) => q.query<{ webhook_secret: string; external_email_enc: string }>('SELECT webhook_secret, external_email_enc FROM plugin_security_notification_prefs'));
    const subs = await owner((q) => q.query<{ email_enc: string }>('SELECT email_enc FROM plugin_submissions'));
    // Readable with the NEW key alone — the previous one can now be dropped.
    expect(await open(prefs.rows[0]!.webhook_secret, ORG)).toBe('whsec-1');
    expect(await open(prefs.rows[0]!.external_email_enc, ORG)).toBe('sec@acme.io');
    expect(await open(subs.rows[0]!.email_enc, SYSTEM_ORG_ID)).toBe('anon@sub.io');
  });

  it('reports a value that opens under neither key — by row and column, never the value — and leaves it as it was', async () => {
    const foreign = await wrap('whsec-x', ORG, STRANGER);
    await owner((q) => q.query('INSERT INTO plugin_security_notification_prefs (org_id, webhook_secret) VALUES ($1, $2)', [ORG, foreign]));

    const result = await reencryptPluginSecrets(postgresSecretStore, { current: NEW, previous: OLD });

    expect(result.reencrypted).toBe(0);
    expect(result.failures).toEqual([{ table: 'plugin_security_notification_prefs', rowId: ORG, column: 'webhook_secret', error: expect.any(String) }]);
    expect(JSON.stringify(result)).not.toContain('whsec-x');
    const left = await owner((q) => q.query<{ webhook_secret: string }>('SELECT webhook_secret FROM plugin_security_notification_prefs'));
    expect(left.rows[0]!.webhook_secret).toBe(foreign);
  });

  it('never overwrites a value a concurrent writer replaced after it was read', async () => {
    const stale = await wrap('whsec-old', ORG);
    await owner((q) => q.query('INSERT INTO plugin_security_notification_prefs (org_id, webhook_secret) VALUES ($1, $2)', [ORG, stale]));
    const replaced = await wrap('whsec-new', ORG, NEW);
    const racingStore = {
      list: () => postgresSecretStore.list(),
      writeIfUnchanged: async (s: Parameters<typeof postgresSecretStore.writeIfUnchanged>[0], next: string) => {
        await owner((q) => q.query('UPDATE plugin_security_notification_prefs SET webhook_secret = $1', [replaced]));
        return postgresSecretStore.writeIfUnchanged(s, next);
      },
    };

    const result = await reencryptPluginSecrets(racingStore, { current: NEW, previous: OLD });

    expect(result).toEqual({ scanned: 1, reencrypted: 0, failures: [] });
    const left = await owner((q) => q.query<{ webhook_secret: string }>('SELECT webhook_secret FROM plugin_security_notification_prefs'));
    expect(left.rows[0]!.webhook_secret).toBe(replaced);
  });
});
