// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A fetch that SigV4-signs a bedrock-runtime call with the deployment's own AWS
 * identity, for a service that relays Bedrock calls it did not build (ask-agent's
 * Bedrock proxy, which serves message on every target and plugin on aws/ec2).
 *
 * Signing is the AWS SDK's (`@smithy/signature-v4` with the SDK's Node SHA-256)
 * and the credential is the SDK's default chain (`fromNodeProviderChain`: env
 * keys, SSO, shared profiles, web identity / IRSA, EKS Pod Identity and ECS
 * container credentials, IMDSv2), which caches and refreshes the credential
 * itself, so nothing here hand-rolls either.
 */

import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import { Sha256 } from '@smithy/core/checksum';
import { SignatureV4 } from '@smithy/signature-v4';

/** An AWS credential, as the SDK's providers return it. */
export interface PlatformBedrockCredential {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string;
}

export interface PlatformBedrockSignedFetchOptions {
  /** Where the credential comes from (default: the AWS SDK's `fromNodeProviderChain()`). */
  readonly credentials?: () => Promise<PlatformBedrockCredential>;
  /** The fetch that sends the signed request (default: `globalThis.fetch`). */
  readonly fetch?: typeof fetch;
}

/** The request {@link platformBedrockSignedFetch} signs: the body is sent byte for byte. */
export interface PlatformBedrockRequest {
  readonly method?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: Uint8Array;
  readonly signal?: AbortSignal;
}

export type PlatformBedrockSignedFetch = (url: string, init: PlatformBedrockRequest) => Promise<Response>;

/**
 * A fetch for `https://bedrock-runtime.<region>.amazonaws.com/...` that signs each
 * call for service `bedrock` in `region`. Any `Authorization` the caller passes is
 * dropped: the request carries only its own signature. Rejects without sending
 * when no credential can be loaded.
 */
export function platformBedrockSignedFetch(region: string, options: PlatformBedrockSignedFetchOptions = {}): PlatformBedrockSignedFetch {
  const signer = new SignatureV4({
    service: 'bedrock',
    region,
    credentials: options.credentials ?? fromNodeProviderChain(),
    sha256: Sha256,
  });
  const send = options.fetch ?? globalThis.fetch;

  return async (url, init) => {
    const target = new URL(url);
    const headers: Record<string, string> = { host: target.host };
    for (const [name, value] of Object.entries(init.headers ?? {})) {
      const lower = name.toLowerCase();
      if (lower !== 'authorization' && lower !== 'host') headers[lower] = value;
    }
    const body = init.body ?? new Uint8Array();
    const method = init.method ?? 'POST';
    const signed = await signer.sign({
      method,
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port ? Number(target.port) : undefined,
      // As sent (each segment percent-encoded once); the signer encodes it again
      // for the canonical request, as bedrock-runtime does.
      path: target.pathname,
      query: Object.fromEntries(target.searchParams),
      headers,
      body,
    });
    // `host` is signed; fetch sends the same value from the URL itself.
    const { host: _host, ...sent } = signed.headers;
    return send(url, { method, headers: sent, body, signal: init.signal });
  };
}
