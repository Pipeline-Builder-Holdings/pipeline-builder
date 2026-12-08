// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Which credential a pipeline-registry write goes out on. The stored platform
 * key reads pipelines and plugins only (the Pipeline Automation Role), so under
 * `--store-tokens` the registration must use the separate `pipeline-register`
 * key — and when that key is absent it must SKIP, loudly, never fall back.
 */

import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { PIPELINE_REGISTRATION_CAPABILITY, PIPELINE_REGISTRATION_SECRET_ENV, PIPELINE_REGISTRATION_SECRET_LEAF } from '@pipeline-builder/pipeline-core';

const getSecretJson = jest.fn<AnyFn>();
jest.unstable_mockModule('../src/utils/aws-secrets.js', () => ({
  getSecretJson,
  upsertSecret: jest.fn(),
  getSecretArn: jest.fn(),
  getSecretValue: jest.fn(),
  listSecrets: jest.fn(),
}));

const { resolveRegistrationClient, REGISTRATION_KEY_COMMAND, REGISTRATION_KEY_FIX } = await import('../src/utils/registration-client.js');
const { storeToken } = await import('../src/commands/store-token.js');
const { Command } = await import('commander');
const { scopeSecretLeaf, secretNameForOrg } = await import('../src/utils/platform-secret.js');
const { ApiClient } = await import('../src/utils/api-client.js');

const config = {
  api: { baseUrl: 'https://pb.example.com', pipelineUrl: 'https://pb.example.com/api/pipelines' },
  auth: { token: 'pb_sa_platformkey' },
} as unknown as ConstructorParameters<typeof ApiClient>[0];
const platformClient = new ApiClient(config);

let warn: ReturnType<typeof jest.spyOn>;
beforeEach(() => {
  jest.clearAllMocks();
  delete process.env[PIPELINE_REGISTRATION_SECRET_ENV];
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
});
const warned = () => [...warn.mock.calls.flat()].map(String).join(' ');

describe('resolveRegistrationClient', () => {
  it('uses the caller’s own client for a person’s credential (no --store-tokens)', async () => {
    await expect(resolveRegistrationClient({ client: platformClient, orgId: 'acme' })).resolves.toBe(platformClient);
    expect(getSecretJson).not.toHaveBeenCalled();
  });

  it('switches to the pipeline-register key under --store-tokens, from the injected secret name', async () => {
    process.env[PIPELINE_REGISTRATION_SECRET_ENV] = 'pipeline-builder/acme/pipeline-registry-write';
    getSecretJson.mockResolvedValue({ password: 'pb_sa_registerkey' });

    const client = await resolveRegistrationClient({ client: platformClient, storeTokens: true, orgId: 'acme' });

    expect(getSecretJson).toHaveBeenCalledWith('pipeline-builder/acme/pipeline-registry-write', expect.anything());
    expect(client).toBeInstanceOf(ApiClient);
    expect(client).not.toBe(platformClient);
    expect(client!.getConfig().auth.token).toBe('pb_sa_registerkey');
    // Same platform, same pipeline endpoint — only the credential changed.
    expect(client!.getConfig().api).toEqual(config.api);
  });

  it('derives the secret from the org when the variable is absent (pipeline deploy --store-tokens)', async () => {
    getSecretJson.mockResolvedValue({ password: 'pb_sa_registerkey' });
    await resolveRegistrationClient({ client: platformClient, storeTokens: true, orgId: 'acme' });
    expect(getSecretJson).toHaveBeenCalledWith(secretNameForOrg('acme', PIPELINE_REGISTRATION_SECRET_LEAF), expect.anything());
  });

  it('SKIPS with a warning naming the store-token command when the key is missing — no fallback', async () => {
    getSecretJson.mockRejectedValue(new Error('ResourceNotFoundException: Secrets Manager can’t find the specified secret.'));

    await expect(resolveRegistrationClient({ client: platformClient, storeTokens: true, orgId: 'acme' })).resolves.toBeUndefined();
    expect(warned()).toContain('SKIPPING pipeline registration');
    expect(warned()).toContain(REGISTRATION_KEY_COMMAND);
    expect(REGISTRATION_KEY_COMMAND).toContain(`--scope ${PIPELINE_REGISTRATION_CAPABILITY}`);
  });

  it('skips when the secret holds no key', async () => {
    getSecretJson.mockResolvedValue({ username: 'acme' });
    await expect(resolveRegistrationClient({ client: platformClient, storeTokens: true, orgId: 'acme' })).resolves.toBeUndefined();
    expect(warned()).toContain(REGISTRATION_KEY_COMMAND);
  });

  // `store-token --scope pipeline_registry:write` writes the secret at the leaf
  // `scopeSecretLeaf` derives; the synth reads the leaf pipeline-core names. One
  // name, two spellings — pinned so they cannot drift apart.
  it('reads the secret store-token writes', () => {
    expect(scopeSecretLeaf(PIPELINE_REGISTRATION_CAPABILITY)).toBe(PIPELINE_REGISTRATION_SECRET_LEAF);
  });

  // store-token has no --schedule option: the printed command failed with
  // "unknown option". Renewal is the account connector's (setup-account), which
  // rotates every credential store-token has stored when it runs.
  it('prints a store-token command that store-token accepts, and names setup-account for renewal', async () => {
    const infra = new Command('infra');
    storeToken(infra);
    const cmd = infra.commands.find((c) => c.name() === 'store-token')!;
    const known = new Set(cmd.options.map((o) => o.long));
    const flags = REGISTRATION_KEY_COMMAND.split(/\s+/).filter((t) => t.startsWith('--'));
    expect(flags.length).toBeGreaterThan(0);
    for (const flag of flags) expect(known).toContain(flag);
    expect(REGISTRATION_KEY_COMMAND).toBe(`pipeline-manager infra store-token --scope ${PIPELINE_REGISTRATION_CAPABILITY}`);

    getSecretJson.mockRejectedValue(new Error('ResourceNotFoundException'));
    await resolveRegistrationClient({ client: platformClient, storeTokens: true, orgId: 'acme' });
    expect(warned()).toContain(REGISTRATION_KEY_FIX);
    expect(REGISTRATION_KEY_FIX).toContain('pipeline-manager infra setup-account');
    expect(warned()).not.toContain('--schedule');
  });
});
