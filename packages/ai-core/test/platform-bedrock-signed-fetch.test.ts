// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `platformBedrockSignedFetch`: a fetch that SigV4-signs a bedrock-runtime call
 * with the AWS SDK's own signer and the deployment's credential chain (env keys,
 * SSO, profiles, IRSA / Pod Identity, container credentials, IMDS). ask-agent's
 * Bedrock proxy forwards through it.
 *
 * The signature is checked against an independent SigV4 computation (AWS's
 * documented algorithm, with the path encoded again for the canonical request as
 * for every service but S3), so the SDK's signer is not trusted to grade itself.
 */

import { createHash, createHmac } from 'node:crypto';
import { jest, describe, it, expect, beforeEach } from '@jest/globals';

const chainCredential = jest.fn(async () => ({ accessKeyId: 'ASIA' + 'C'.repeat(16), secretAccessKey: 'c'.repeat(40) }));
const fromNodeProviderChain = jest.fn((_opts?: unknown) => chainCredential);
jest.unstable_mockModule('@aws-sdk/credential-providers', () => ({ fromNodeProviderChain }));

const { platformBedrockSignedFetch } = await import('../src/platform-bedrock-signed-fetch.js');

const KEY = { accessKeyId: 'AKID' + 'EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCY' + 'EXAMPLEKEY', sessionToken: 't'.repeat(24) };
const PROFILE_ARN = 'arn:aws:bedrock:eu-west-1:123456789012:inference-profile/eu.anthropic.claude-sonnet-5-5';
const URL_OF = (id: string, op = 'converse') => `https://bedrock-runtime.eu-west-1.amazonaws.com/model/${encodeURIComponent(id)}/${op}`;

const upstream = jest.fn<(url: string, init: RequestInit) => Promise<Response>>();
beforeEach(() => {
  upstream.mockReset();
  upstream.mockResolvedValue(new Response('{}', { status: 200 }));
  fromNodeProviderChain.mockClear();
  chainCredential.mockClear();
});

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const hmac = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data).digest();

/** AWS SigV4 by the book, for a POST with no query string. */
function referenceSignature(url: string, headers: Record<string, string>, signed: string[], body: Uint8Array, region: string, secret: string): string {
  const u = new URL(url);
  const canonicalUri = u.pathname.split('/').map((s) => encodeURIComponent(s)).join('/');
  const canonicalHeaders = signed.map((h) => `${h}:${(h === 'host' ? u.host : headers[h]!).trim()}\n`).join('');
  const payloadHash = sha256(body);
  const canonical = ['POST', canonicalUri, '', canonicalHeaders, signed.join(';'), payloadHash].join('\n');
  const date = headers['x-amz-date']!;
  const scope = `${date.slice(0, 8)}/${region}/bedrock/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', date, scope, sha256(canonical)].join('\n');
  const kDate = hmac(`AWS4${secret}`, date.slice(0, 8));
  const kSigning = hmac(hmac(hmac(kDate, region), 'bedrock'), 'aws4_request');
  return createHmac('sha256', kSigning).update(toSign).digest('hex');
}

describe('platformBedrockSignedFetch', () => {
  it('signs the exact body for bedrock in its region, matching an independent SigV4', async () => {
    const body = new TextEncoder().encode('{"messages":[{"role":"user","content":[{"text":"hi"}]}]}');
    const send = platformBedrockSignedFetch('eu-west-1', { credentials: async () => KEY, fetch: upstream as unknown as typeof fetch });
    await send(URL_OF(PROFILE_ARN), { method: 'POST', headers: { 'content-type': 'application/json' }, body });

    const [url, init] = upstream.mock.calls[0]!;
    expect(url).toBe(URL_OF(PROFILE_ARN));
    expect(init.method).toBe('POST');
    expect(Buffer.from(init.body as Uint8Array)).toEqual(Buffer.from(body));
    const headers = init.headers as Record<string, string>;
    expect(headers.host).toBeUndefined();
    expect(headers['content-type']).toBe('application/json');
    expect(headers['x-amz-security-token']).toBe(KEY.sessionToken);
    const m = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/eu-west-1\/bedrock\/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=([0-9a-f]{64})$/.exec(headers.authorization!);
    expect(m).not.toBeNull();
    const [, keyId, , signedHeaders, signature] = m!;
    expect(keyId).toBe(KEY.accessKeyId);
    const signed = signedHeaders!.split(';');
    expect(signed).toEqual(expect.arrayContaining(['content-type', 'host', 'x-amz-date', 'x-amz-security-token']));
    if (headers['x-amz-content-sha256'] !== undefined) expect(headers['x-amz-content-sha256']).toBe(sha256(body));
    expect(signature).toBe(referenceSignature(url, headers, signed, body, 'eu-west-1', KEY.secretAccessKey));
  });

  it('a changed body no longer matches the signature', async () => {
    const send = platformBedrockSignedFetch('eu-west-1', { credentials: async () => KEY, fetch: upstream as unknown as typeof fetch });
    await send(URL_OF('eu.anthropic.claude-haiku-5-5'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode('{"a":1}') });
    const [url, init] = upstream.mock.calls[0]!;
    const headers = init.headers as Record<string, string>;
    const signed = /SignedHeaders=([^,]+)/.exec(headers.authorization!)![1]!.split(';');
    const signature = /Signature=([0-9a-f]{64})/.exec(headers.authorization!)![1];
    expect(referenceSignature(url, headers, signed, new TextEncoder().encode('{"a":1}'), 'eu-west-1', KEY.secretAccessKey)).toBe(signature);
    expect(referenceSignature(url, headers, signed, new TextEncoder().encode('{"a":2}'), 'eu-west-1', KEY.secretAccessKey)).not.toBe(signature);
  });

  it('never forwards the caller\'s Authorization: the request carries only its own signature', async () => {
    const send = platformBedrockSignedFetch('eu-west-1', { credentials: async () => KEY, fetch: upstream as unknown as typeof fetch });
    await send(URL_OF('eu.x'), { method: 'POST', headers: { 'content-type': 'application/json', 'Authorization': 'Bearer caller-token' }, body: new Uint8Array() });
    const headers = upstream.mock.calls[0]![1].headers as Record<string, string>;
    expect(Object.keys(headers).filter((k) => k.toLowerCase() === 'authorization')).toEqual(['authorization']);
    expect(headers.authorization).toMatch(/^AWS4-HMAC-SHA256 /);
  });

  it('passes the abort signal through', async () => {
    const send = platformBedrockSignedFetch('eu-west-1', { credentials: async () => KEY, fetch: upstream as unknown as typeof fetch });
    const abort = new AbortController();
    await send(URL_OF('eu.x', 'converse-stream'), { method: 'POST', headers: { accept: 'application/vnd.amazon.eventstream' }, body: new Uint8Array(), signal: abort.signal });
    const init = upstream.mock.calls[0]![1];
    expect(init.signal).toBe(abort.signal);
    expect((init.headers as Record<string, string>).accept).toBe('application/vnd.amazon.eventstream');
  });

  it('uses the AWS SDK\'s default credential chain when none is given, built once', async () => {
    const send = platformBedrockSignedFetch('eu-west-1', { fetch: upstream as unknown as typeof fetch });
    await send(URL_OF('eu.x'), { method: 'POST', body: new Uint8Array() });
    await send(URL_OF('eu.x'), { method: 'POST', body: new Uint8Array() });
    expect(fromNodeProviderChain).toHaveBeenCalledTimes(1);
    expect(chainCredential).toHaveBeenCalled();
    expect((upstream.mock.calls[0]![1].headers as Record<string, string>).authorization).toContain(`Credential=ASIA${'C'.repeat(16)}/`);
  });

  it('rejects, without calling Bedrock, when no credential can be loaded', async () => {
    const send = platformBedrockSignedFetch('eu-west-1', {
      credentials: async () => { throw new Error('Could not load credentials from any providers'); },
      fetch: upstream as unknown as typeof fetch,
    });
    await expect(send(URL_OF('eu.x'), { method: 'POST', body: new Uint8Array() })).rejects.toThrow(/credentials/);
    expect(upstream).not.toHaveBeenCalled();
  });
});
