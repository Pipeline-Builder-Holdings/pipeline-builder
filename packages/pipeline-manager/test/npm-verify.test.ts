// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The npm registry checks shared by `--upgrade` (src/commands/upgrade.ts) and
 * the connector's self-upgrade job (src/upgrade/job.ts): the registry's ECDSA
 * signature over `<name>@<version>:<integrity>`, its signing-key list, and the
 * `dist.integrity` form of a tarball's hash.
 */

import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from '@jest/globals';
import * as upgrade from '../src/commands/upgrade.js';
import { integrityOf, integrityOfBuffer, NPM_KEYS_URL, parseRegistryKeys, signatureValid } from '../src/utils/npm-verify.js';

const PACKAGE_NAME = '@pipeline-builder/pipeline-manager';
const LATEST = '4.4.23';
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const KEYID = 'SHA256:test-key';
const KEY_B64 = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
const KEYS_JSON = JSON.stringify({ keys: [{ keyid: KEYID, key: KEY_B64 }] });
const integrityFor = (v: string) => `sha512-${createHash('sha512').update(`tarball ${v}`).digest('base64')}`;
const sigFor = (v: string, name = PACKAGE_NAME) => sign('sha256', Buffer.from(`${name}@${v}:${integrityFor(v)}`), privateKey).toString('base64');

describe('signatureValid', () => {
  const release = (sig: string, keyid = KEYID) => ({ version: LATEST, integrity: integrityFor(LATEST), signatures: [{ keyid, sig }] });
  const keys = parseRegistryKeys(KEYS_JSON)!;

  it('accepts the registry signature over name@version:integrity', () => {
    expect(signatureValid(release(sigFor(LATEST)), keys)).toBe(true);
  });

  it('rejects a signature over a different version, an unknown keyid, garbage, or a missing integrity', () => {
    expect(signatureValid(release(sigFor('4.4.1')), keys)).toBe(false);
    expect(signatureValid(release(sigFor(LATEST), 'SHA256:other'), keys)).toBe(false);
    expect(signatureValid(release('not-base64-der'), keys)).toBe(false);
    expect(signatureValid({ ...release(sigFor(LATEST)), integrity: undefined }, keys)).toBe(false);
  });

  it('binds the package name: a signature over another package does not verify', () => {
    expect(signatureValid(release(sigFor(LATEST, '@evil/pipeline-manager')), keys)).toBe(false);
  });
});

describe('parseRegistryKeys', () => {
  it('maps keyid → key, dropping malformed entries; null for an unparseable body', () => {
    const keys = parseRegistryKeys(JSON.stringify({ keys: [{ keyid: KEYID, key: KEY_B64 }, { keyid: 7, key: 'x' }, { key: 'y' }] }));
    expect([...keys!.entries()]).toEqual([[KEYID, KEY_B64]]);
    expect(parseRegistryKeys('not json')).toBeNull();
    expect(parseRegistryKeys('{}')!.size).toBe(0);
  });

  it('with a signing time, drops keys that had expired by then (and keeps those without an expiry)', () => {
    const body = JSON.stringify({
      keys: [
        { keyid: 'old', key: 'a', expires: '2025-01-29T00:00:00.000Z' },
        { keyid: 'new', key: 'b', expires: null },
        { keyid: 'later', key: 'c', expires: '2030-01-01T00:00:00.000Z' },
      ],
    });
    expect([...parseRegistryKeys(body)!.keys()]).toEqual(['old', 'new', 'later']);
    expect([...parseRegistryKeys(body, new Date('2026-06-01T00:00:00Z'))!.keys()]).toEqual(['new', 'later']);
    expect([...parseRegistryKeys(body, new Date('2024-06-01T00:00:00Z'))!.keys()]).toEqual(['old', 'new', 'later']);
  });
});

describe('integrity', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pm-npm-verify-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('is sha512-<base64>, the registry dist.integrity form, of a buffer or a file', () => {
    const want = `sha512-${createHash('sha512').update('abc').digest('base64')}`;
    expect(integrityOfBuffer(Buffer.from('abc'))).toBe(want);
    writeFileSync(join(dir, 'blob'), 'abc');
    expect(integrityOf(join(dir, 'blob'))).toBe(want);
  });
});

describe('upgrade.ts re-exports the shared checks unchanged', () => {
  it('is the same key URL and signature check', () => {
    expect(upgrade.NPM_KEYS_URL).toBe(NPM_KEYS_URL);
    expect(NPM_KEYS_URL).toBe('https://registry.npmjs.org/-/npm/v1/keys');
    expect(upgrade.signatureValid).toBe(signatureValid);
  });
});
